import { ensureSchema, HttpError } from '../_lib/db.js';
import { makeToken, sessionCookie, verifyPassword, DUMMY_HASH } from '../_lib/auth.js';
import { publicUser, normLogin, userKey, LEGACY_LOGIN, NO_PASSWORD, FAIL_WINDOW_MS, MAX_FAILS_IP, MAX_FAILS_USER } from '../_lib/users.js';

const BAD = 'მომხმარებლის სახელი ან პაროლი არასწორია.';

// POST /api/login — body: JSON {username, password} or form username=...&password=...
// Username rules (see README): "owner" is the owner's login. While the owner is the ONLY account, the username is optional
// (an empty one maps to the owner), and the legacy hidden username "florist" always maps to the owner, so saved passwords keep working.
export async function onRequestPost({ request, env }) {
  const isForm = !(request.headers.get('content-type') || '').includes('application/json');
  const reply = (ok, status, error, headers = {}, user = null) => isForm
    ? new Response(null, { status: 303, headers: { Location: ok ? '/' : `/login?e=${status === 429 ? 'many' : status === 403 ? 'off' : 'bad'}`, ...headers } })
    : new Response(JSON.stringify(ok ? { ok: true, user } : { error }), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers } });

  let username = '', password = '';
  try {
    if (isForm) { const f = await request.formData(); username = String(f.get('username') || ''); password = String(f.get('password') || ''); }
    else { const j = await request.json(); username = String(j?.username || ''); password = String(j?.password || ''); }
  } catch { return reply(false, 400, 'არასწორი მოთხოვნა.'); }
  if (password.length > 1000 || username.length > 200) return reply(false, 400, 'არასწორი მოთხოვნა.');

  const ip = request.headers.get('cf-connecting-ip') || 'local';
  const now = Date.now();
  let db;
  try { await ensureSchema(env); db = env.DB; }
  catch (e) { return reply(false, e instanceof HttpError ? e.status : 503, e instanceof HttpError ? e.message : 'სერვისი დროებით მიუწვდომელია. სცადეთ თავიდან.'); }

  let login = normLogin(username);
  const ukey = userKey(login || '-');
  const [ipRow, uRow, cnt] = await db.batch([
    db.prepare('SELECT COUNT(*) AS n FROM login_failures WHERE ip = ? AND ts > ?').bind(ip, now - FAIL_WINDOW_MS),
    db.prepare('SELECT COUNT(*) AS n FROM login_failures WHERE ip = ? AND ts > ?').bind(ukey, now - FAIL_WINDOW_MS),
    db.prepare('SELECT COUNT(*) AS n FROM users'),
  ]);
  const ipFails = ipRow.results[0].n, userFails = uRow.results[0].n;
  if (ipFails >= MAX_FAILS_IP || userFails >= MAX_FAILS_USER) return reply(false, 429, 'ძალიან ბევრი მცდელობა. სცადეთ 15 წუთში.');

  // ვის ვცდილობთ: ლოგინით; ცარიელი ლოგინი მხოლოდ მაშინ, როცა ერთადერთი ანგარიში მფლობელისაა; „florist“ — ძველი ფარული სახელი
  let user = null;
  const alone = cnt.results[0].n === 1;
  if (login === LEGACY_LOGIN || (!login && alone)) user = await db.prepare(`SELECT * FROM users WHERE role = 'owner' ORDER BY id LIMIT 1`).first();
  else if (login) user = await db.prepare('SELECT * FROM users WHERE login = ?').bind(login).first();

  // უცნობი (ან ჯერ უპაროლო) ლოგინისთვისაც იგივე დროის ხარჯვა (არსებობა დროით არ გამოჩნდეს)
  const noPw = !user || user.pw_hash === NO_PASSWORD;
  const ok = await verifyPassword(password, noPw ? DUMMY_HASH : user.pw_hash) && !noPw;
  if (!user || !ok) {
    await db.batch([
      db.prepare('INSERT INTO login_failures (ip, ts) VALUES (?, ?)').bind(ip, now),
      db.prepare('INSERT INTO login_failures (ip, ts) VALUES (?, ?)').bind(ukey, now),
      db.prepare('DELETE FROM login_failures WHERE ts < ?').bind(now - 24 * 3600 * 1000),
    ]);
    return reply(false, 401, BAD);
  }
  if (!user.active) return reply(false, 403, 'ეს ანგარიში გათიშულია. მიმართეთ მფლობელს.');

  if (ipFails || userFails) await db.batch([db.prepare('DELETE FROM login_failures WHERE ip = ?').bind(ip), db.prepare('DELETE FROM login_failures WHERE ip = ?').bind(ukey)]);
  return reply(true, 200, null, { 'Set-Cookie': sessionCookie(await makeToken(env.SESSION_SECRET, user.id, user.session_ver)) }, publicUser(user));
}
