import { handler, json, readJson, HttpError } from '../../_lib/db.js';
import { makeToken, sessionCookie, verifyPassword, hashPassword } from '../../_lib/auth.js';
import { cleanPassword, FAIL_WINDOW_MS, MAX_FAILS_USER, userKey } from '../../_lib/users.js';

// POST /api/me/password {current, next} — საკუთარი პაროლის შეცვლა.
// session_ver იზრდება: ყველა სხვა მოწყობილობაზე სესია წყდება, ამ მოწყობილობაზე კი ახალი ქუქი გაიცემა.
export const onRequestPost = handler(async ({ request, env, data }) => {
  const b = await readJson(request), db = env.DB, me = data.user, now = Date.now();
  const key = userKey(me.login);
  // მიმდინარე პაროლის გამოცნობა მოპარული სესიიდანაც არ უნდა შეიძლებოდეს — იგივე შეზღუდვა, რაც შესვლისას
  const fails = await db.prepare('SELECT COUNT(*) AS n FROM login_failures WHERE ip = ? AND ts > ?').bind(key, now - FAIL_WINDOW_MS).first('n');
  if (fails >= MAX_FAILS_USER) throw new HttpError(429, 'ძალიან ბევრი მცდელობა. სცადეთ 15 წუთში.');
  const row = await db.prepare('SELECT pw_hash FROM users WHERE id = ?').bind(me.id).first();
  if (!row || !(await verifyPassword(String(b.current ?? ''), row.pw_hash))) {
    await db.prepare('INSERT INTO login_failures (ip, ts) VALUES (?, ?)').bind(key, now).run();
    throw new HttpError(400, 'მიმდინარე პაროლი არასწორია.');
  }
  const next = cleanPassword(b.next);
  if (next === String(b.current)) throw new HttpError(400, 'ახალი პაროლი მიმდინარესგან განსხვავებული უნდა იყოს.');
  const upd = await db.prepare(`UPDATE users SET pw_hash = ?, session_ver = session_ver + 1, updated_at = datetime('now') WHERE id = ? RETURNING session_ver`).bind(await hashPassword(next), me.id).first();
  await db.prepare('DELETE FROM login_failures WHERE ip = ?').bind(key).run();
  return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie(await makeToken(env.SESSION_SECRET, me.id, upd.session_ver)) });
});
