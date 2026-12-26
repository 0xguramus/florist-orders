import { COOKIE, getCookie, verifyToken, isConfigured } from './_lib/auth.js';
import { ensureSchema, schemaKnown, schemaVersionStmt, noteSchema, HttpError } from './_lib/db.js';
import { authorize } from './_lib/perm.js';
import { USER_COLS } from './_lib/users.js';
import { maybeDailyBackup } from './_lib/backup.js';
import { preload } from './_lib/preload.js';

// Reachable without a session: the login page, its fonts, the login/logout endpoints, and the
// static app code (contains no data; lets the login page prefetch it). All data stays behind /api auth.
const PUBLIC_PATHS = new Set(['/login', '/login.html', '/api/login', '/api/logout', '/app.js', '/style.css',
  '/manifest.webmanifest', '/sw.js', '/icon-192.png', '/icon-512.png', '/apple-touch-icon.png', '/install.js', '/push.js']);
// Fonts never change; app.js/style.css are immutable only when requested with ?v=N (bumped on each change).
const immutable = url => url.pathname.startsWith('/fonts/') || (/^\/(app\.js|style\.css|install\.js|push\.js)$/.test(url.pathname) && url.searchParams.has('v'));
const IMMUTABLE = 'public, max-age=31536000, immutable';
const PUBLIC_PREFIXES = ['/fonts/'];
const isPublic = p => PUBLIC_PATHS.has(p) || PUBLIC_PREFIXES.some(x => p.startsWith(x));

const SECURITY_HEADERS = {
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'X-Robots-Tag': 'noindex, nofollow',
  'Strict-Transport-Security': 'max-age=31536000',
};

function withHeaders(res, extra = {}) {
  const r = new Response(res.body, res);
  for (const [k, v] of Object.entries({ ...SECURITY_HEADERS, ...extra })) r.headers.set(k, v);
  return r;
}

const jsonErr = (status, error) => new Response(JSON.stringify({ error }), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });

export async function onRequest(ctx) {
  const { request, env, next } = ctx;
  const url = new URL(request.url);
  const path = url.pathname;
  const isApi = path.startsWith('/api/');

  // Fail closed if the secrets are missing.
  if (!isConfigured(env)) {
    const msg = 'საიტი ჯერ არ არის კონფიგურირებული (SESSION_SECRET).';
    return withHeaders(isApi ? jsonErr(503, msg) : new Response(msg, { status: 503, headers: { 'content-type': 'text/plain; charset=utf-8' } }));
  }

  // Basic CSRF guard for state-changing API calls (SameSite=Lax already blocks most).
  if (isApi && !['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
    const origin = request.headers.get('origin');
    if (origin && origin !== url.origin) return withHeaders(jsonErr(403, 'მოთხოვნა უარყოფილია.'));
  }

  // The cookie proves who the user is (HMAC); the DB decides whether that is still allowed: the user must exist, be active,
  // and carry the current session_ver (deactivation / password change bumps it, which kills all of that user's sessions).
  // → user row | null. A database failure throws (the request fails closed).
  const checkAuth = async () => {
    const t = await verifyToken(env.SESSION_SECRET, getCookie(request, COOKIE));
    if (!t) return null;
    const db = env.DB, userStmt = () => db.prepare(`SELECT ${USER_COLS} FROM users WHERE id = ?`).bind(t.uid);
    let u;
    // ერთი გზა ბაზამდე: სქემის ვერსია (ახალ isolate-ზე), მომხმარებელი და ხშირი მოთხოვნის SELECT-ები (იხ. _lib/preload.js)
    const pre = db && isApi ? preload(env, request.method, url, t.uid, ctx.data) : [], fresh = !schemaKnown();
    if (db && (pre.length || fresh)) {
      try {
        const res = await db.batch([...(fresh ? [schemaVersionStmt(db)] : []), userStmt(), ...pre]);
        if (!fresh || noteSchema(res.shift().results[0]?.value)) { u = res.shift().results[0] ?? null; if (pre.length) ctx.data.pre = res; }
      } catch (e) { console.error('preload', e); }   // მაგ. სქემა ჯერ ძველია — ქვემოთ ჩვეულებრივი გზით
    }
    if (u === undefined) { await ensureSchema(env, ctx.waitUntil && (p => ctx.waitUntil(p))); u = await userStmt().first(); }
    return u && u.active && u.session_ver === t.ver ? u : null;
  };
  const unavailable = e => {
    console.error(e);
    const msg = e instanceof HttpError ? e.message : 'სერვისი დროებით მიუწვდომელია. სცადეთ თავიდან.';
    return withHeaders(isApi ? jsonErr(503, msg) : new Response(msg, { status: 503, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } }));
  };

  if (isPublic(path)) {
    const isLoginPage = path === '/login' || path === '/login.html';
    if (isLoginPage && request.method === 'GET') {
      let signedIn = null;
      try { signedIn = await checkAuth(); } catch { /* show the login page */ }
      if (signedIn) return withHeaders(Response.redirect(new URL('/', url), 302));
    }
    const res = await next();
    if (path === '/sw.js') return withHeaders(res, { 'Cache-Control': 'no-cache', 'Service-Worker-Allowed': '/' });
    if (path.startsWith('/login')) return withHeaders(res, { 'Cache-Control': 'no-store' });
    return withHeaders(res, res.ok && immutable(url) ? { 'Cache-Control': IMMUTABLE } : {});
  }

  // გვერდის ჩარჩო (HTML) ყველასთვის ერთნაირია და მონაცემებს არ შეიცავს: აქ ქუქის ხელმოწერა საკმარისია და ბაზას არ ველოდებით.
  // გათიშული ან გაუქმებული სესია პირველივე /api მოთხოვნაზე 401-ს იღებს და აპი შესვლის გვერდზე გადადის.
  if (!isApi) {
    if (!await verifyToken(env.SESSION_SECRET, getCookie(request, COOKIE))) return withHeaders(new Response(null, { status: 302, headers: { Location: '/login', 'Cache-Control': 'no-store' } }));
    const res = await next(), html = (res.headers.get('content-type') || '').includes('text/html');
    return withHeaders(res, { 'Cache-Control': html ? 'private, no-store' : res.headers.get('Cache-Control') || 'private, max-age=0, must-revalidate' });
  }

  let user;
  try { user = await checkAuth(); } catch (e) { return unavailable(e); }
  if (!user) return withHeaders(jsonErr(401, 'სესია ამოიწურა. შედით თავიდან.'));
  ctx.data.user = user;

  // ყოველდღიური სარეზერვო ასლი: თბილისის დღის პირველ შესვლაზე, ფონზე — პასუხს არ აყოვნებს (იხ. _lib/backup.js)
  if (ctx.waitUntil) ctx.waitUntil(maybeDailyBackup(env).catch(e => console.error('backup', e)));

  // Server-side permissions for every API call (deny by default); handlers add the "own records only" check for florists.
  const scope = authorize(request.method, path, user.role);
  if (!scope) return withHeaders(jsonErr(403, 'ამ მოქმედების უფლება არ გაქვთ.'));
  ctx.data.scope = scope;

  const res = await next();
  return withHeaders(res, { 'Cache-Control': res.headers.get('Cache-Control') || 'private, max-age=0, must-revalidate' });
}
