// შეტყობინებები ტელეფონზე (Web Push), გარე ბიბლიოთეკის გარეშე: VAPID (RFC 8292) + aes128gcm დაშიფვრა (RFC 8291) WebCrypto-თი.
// საიდუმლო VAPID_KEY (Cloudflare Pages) — P-256 პირადი გასაღები JWK ფორმატში {kty,crv,d,x,y}. თუ არ არის, push გამორთულია და ზარი ჩვეულებრივ მუშაობს.
const enc = new TextEncoder();
export const b64url = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const unb64 = s => {
  s = String(s).replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, ''); s += '='.repeat((4 - s.length % 4) % 4);
  return Uint8Array.from(atob(s), c => c.charCodeAt(0));
};
const cat = (...a) => { const out = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { out.set(x, i); i += x.length; } return out; };
const EC = { name: 'ECDH', namedCurve: 'P-256' };
export const TTL = 24 * 3600;      // თუ ტელეფონი გამორთულია, შეტყობინება ერთ დღეს ელოდება
export const MAX_DEVICES = 10;     // ერთ ადამიანზე

export function vapidKey(env) {
  if (!env.VAPID_KEY) return null;
  try {
    const { d, x, y } = JSON.parse(env.VAPID_KEY);
    if (unb64(d).length !== 32 || unb64(x).length !== 32 || unb64(y).length !== 32) throw new Error('length');
    return { jwk: { kty: 'EC', crv: 'P-256', d, x, y }, pub: b64url(cat(new Uint8Array([4]), unb64(x), unb64(y))) };
  } catch { console.error('VAPID_KEY is not a valid P-256 JWK'); return null; }
}

// სერვერი მხოლოდ ბრაუზერების push სერვისებს მიმართავს: სხვა მისამართს გამოწერად არ ვიღებთ
const HOSTS = [/(^|\.)push\.apple\.com$/, /^fcm\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)notify\.windows\.com$/];
export function parseSub(b) {
  try {
    const u = new URL(b.endpoint);
    if (u.protocol !== 'https:' || u.port || u.username || u.password || u.href.length > 1000 || !HOSTS.some(h => h.test(u.hostname))) return null;
    const p = unb64(b.keys.p256dh), a = unb64(b.keys.auth);
    if (p.length !== 65 || p[0] !== 4 || a.length !== 16) return null;
    return { endpoint: u.href, p256dh: b64url(p), auth: b64url(a) };
  } catch { return null; }
}

async function hkdf(salt, ikm, info, len) {
  const k = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, k, len * 8));
}
// test: { keys, salt } — მხოლოდ ტესტისთვის (RFC-ის მაგალითი); ჩვეულებრივ ყოველ გაგზავნაზე ახალია
export async function encrypt(text, sub, test = {}) {
  const ua = unb64(sub.p256dh), salt = test.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const as = test.keys ?? await crypto.subtle.generateKey(EC, true, ['deriveBits']);
  const asPub = new Uint8Array(await crypto.subtle.exportKey('raw', as.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', ua, EC, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, as.privateKey, 256));
  const ikm = await hkdf(unb64(sub.auth), shared, cat(enc.encode('WebPush: info\0'), ua, asPub), 32);
  const key = await crypto.subtle.importKey('raw', await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16), 'AES-GCM', false, ['encrypt']);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const body = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, cat(enc.encode(text), new Uint8Array([2]))));
  return cat(salt, new Uint8Array([0, 0, 16, 0, asPub.length]), asPub, body);   // rs = 4096
}

// ხელმოწერა ერთ push სერვისზე 12 საათი გამოდგება; Apple ხშირ განახლებას არ გვირჩევს, ამიტომ მეხსიერებაში ვინახავთ
const tokens = new Map();
async function authHeader(vk, aud, sub) {
  const id = `${vk.pub}|${aud}|${sub}`, hit = tokens.get(id), now = Math.floor(Date.now() / 1000);
  if (hit && hit.exp - now > 3600) return hit.h;
  const exp = now + 12 * 3600, part = o => b64url(enc.encode(JSON.stringify(o)));
  const data = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud, exp, sub })}`;
  const key = await crypto.subtle.importKey('jwk', vk.jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(data));
  const h = `vapid t=${data}.${b64url(sig)}, k=${vk.pub}`;
  tokens.set(id, { exp, h });
  return h;
}

// msgs: [{ userId, title, body, link, id?, unread? }]. იგზავნება ამ ადამიანების იმ მოწყობილობებზე, სადაც სესია ჯერ ძალაშია
// (გათიშვა და პაროლის შეცვლა session_ver-ს ზრდის, ასე რომ ტელეფონზეც წყდება). endpoint — მხოლოდ ეს ერთი მოწყობილობა.
export async function sendPush(env, origin, msgs, endpoint = null) {
  const vk = vapidKey(env);
  if (!vk || !msgs.length) return;
  const db = env.DB, users = [...new Set(msgs.map(m => m.userId))];
  const { results } = await db.prepare(`SELECT p.id, p.user_id, p.endpoint, p.p256dh, p.auth FROM push_subs p JOIN users u ON u.id = p.user_id AND u.active = 1 AND u.session_ver = p.session_ver
    WHERE p.user_id IN (${users.map(() => '?').join(',')}) AND (? IS NULL OR p.endpoint = ?)`).bind(...users, endpoint, endpoint).all();
  const dead = [];
  await Promise.all(results.flatMap(s => msgs.filter(m => m.userId === s.user_id).map(async m => {
    try {
      const res = await fetch(s.endpoint, {
        method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(10000),
        headers: { TTL: String(TTL), Urgency: 'high', 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', Authorization: await authHeader(vk, new URL(s.endpoint).origin, origin) },
        body: await encrypt(JSON.stringify(payload(origin, m)), s),
      });
      if (res.status === 404 || res.status === 410) dead.push(s.id);        // გამოწერა აღარ არსებობს
      else if (!res.ok) console.error('push', new URL(s.endpoint).hostname, res.status, (await res.text()).slice(0, 200));
    } catch (e) { console.error('push', String(e?.message || e)); }
  })));
  if (dead.length) await db.prepare(`DELETE FROM push_subs WHERE id IN (${dead.map(() => '?').join(',')})`).bind(...dead).run();
}

// „Declarative Web Push“ ფორმატი: iOS 18.4-დან ტელეფონი ამ ტექსტს თვითონ აჩვენებს, თუ service worker-მა ვერ მოასწრო; დანარჩენებზე sw.js კითხულობს
export function payload(origin, m) {
  const q = new URLSearchParams({ n: m.link }); if (m.id) q.set('nid', m.id);
  return { web_push: 8030, mutable: true, notification: { title: m.title, body: m.body, lang: 'ka', navigate: `${origin}/?${q}`, tag: m.id ? `n${m.id}` : 'ft', ...(m.unread != null ? { app_badge: String(m.unread) } : {}), data: { link: m.link, id: m.id ?? null } } };
}
