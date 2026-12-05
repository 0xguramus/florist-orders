// Signed per-user session cookie (see makeToken) + password hashing (PBKDF2 via WebCrypto).
export const COOKIE = '__Host-fo_session';
export const MAX_AGE = 30 * 24 * 3600; // 30 days, seconds

const enc = new TextEncoder();
const b64url = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64url = s => {
  s = s.replace(/-/g, '+').replace(/_/g, '/'); s += '='.repeat((4 - s.length % 4) % 4);
  return Uint8Array.from(atob(s), c => c.charCodeAt(0));
};
const hmacKey = secret => crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);

// v2 token: "v2.<userId>.<sessionVer>.<expiryMs>.<base64url HMAC-SHA256(SESSION_SECRET, 'session.v2.<userId>.<sessionVer>.<expiryMs>')>"
// sessionVer is users.session_ver: bumping it in the DB (deactivation, password change/reset) kills every session of that user.
// The old v1 token ("<expiryMs>.<sig>", one shared password, no user) is no longer accepted.
export async function makeToken(secret, uid, ver, now = Date.now()) {
  const exp = now + MAX_AGE * 1000;
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(secret), enc.encode(`session.v2.${uid}.${ver}.${exp}`));
  return `v2.${uid}.${ver}.${exp}.${b64url(sig)}`;
}

// → { uid, ver } when the signature and expiry are valid (the DB still has to confirm the user is active and ver matches), else null
export async function verifyToken(secret, token, now = Date.now()) {
  const m = /^v2\.(\d{1,12})\.(\d{1,9})\.(\d{10,16})\.([A-Za-z0-9_-]{43})$/.exec(token || '');
  if (!m || Number(m[3]) <= now) return null;
  try {
    const ok = await crypto.subtle.verify('HMAC', await hmacKey(secret), fromB64url(m[4]), enc.encode(`session.v2.${m[1]}.${m[2]}.${m[3]}`)); // constant-time
    return ok ? { uid: Number(m[1]), ver: Number(m[2]) } : null;
  } catch { return null; }
}

export function getCookie(request, name) {
  for (const part of (request.headers.get('cookie') || '').split(/;\s*/)) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i) === name) return part.slice(i + 1);
  }
  return null;
}

export const sessionCookie = token => `${COOKIE}=${token}; Path=/; Max-Age=${MAX_AGE}; HttpOnly; Secure; SameSite=Lax`;
export const clearCookie = () => `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;

// Constant-time string comparison (hash both sides to equal length first).
export async function safeEqual(a, b) {
  const [ha, hb] = await Promise.all([a, b].map(s => crypto.subtle.digest('SHA-256', enc.encode(String(s)))));
  const x = new Uint8Array(ha), y = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

export const isConfigured = env => !!env.SESSION_SECRET; // APP_PASSWORD is only the initial owner password (read once, by the v6 migration)

/* ---------- passwords: PBKDF2-HMAC-SHA256, random 16-byte salt ----------
   Stored as "pbkdf2-sha256$<iterations>$<salt b64url>$<hash b64url>". The iteration count lives in the string,
   so it can be raised later without invalidating old hashes. 100 000 is the most Workers' WebCrypto accepts. */
export const PBKDF2_ITER = 100000;
async function derive(password, salt, iter) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, key, 256));
}
export async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2-sha256$${PBKDF2_ITER}$${b64url(salt)}$${b64url(await derive(password, salt, PBKDF2_ITER))}`;
}
export async function verifyPassword(password, stored) {
  const m = /^pbkdf2-sha256\$(\d{4,7})\$([A-Za-z0-9_-]+)\$([A-Za-z0-9_-]+)$/.exec(stored || '');
  if (!m) return false;
  try {
    const want = fromB64url(m[3]), got = await derive(String(password), fromB64url(m[2]), Number(m[1]));
    let diff = want.length ^ got.length;
    for (let i = 0; i < got.length; i++) diff |= got[i] ^ (want[i] ?? 0);
    return diff === 0;
  } catch { return false; }
}
// A well-formed hash nobody knows the password of: verified when the login does not exist, so unknown and known logins cost the same.
export const DUMMY_HASH = 'pbkdf2-sha256$100000$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
