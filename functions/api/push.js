import { handler, json, readJson, HttpError } from '../_lib/db.js';
import { vapidKey, parseSub, sendPush, MAX_DEVICES } from '../_lib/push.js';

// GET /api/push — ბრაუზერის გამოსაწერი საჯარო გასაღები (null = ტელეფონის შეტყობინებები სერვერზე ჯერ არ არის ჩართული)
export const onRequestGet = handler(async ({ env }) => json({ key: vapidKey(env)?.pub ?? null }));

// POST /api/push {endpoint, keys: {p256dh, auth}} — ეს მოწყობილობა ამ ანგარიშს ეკუთვნის. ყოველ გახსნაზე მეორდება (განმეორება უსაფრთხოა).
// ახალ მოწყობილობაზე მაშინვე ერთი დამადასტურებელი შეტყობინება მიდის, მხოლოდ მასზე.
export const onRequestPost = handler(async ctx => {
  const { request, env, data } = ctx, db = env.DB, me = data.user;
  if (!vapidKey(env)) throw new HttpError(503, 'ტელეფონის შეტყობინებები ჯერ არ არის ჩართული.');
  const s = parseSub(await readJson(request));
  if (!s) throw new HttpError(400, 'ამ ბრაუზერის შეტყობინებები ვერ ჩაირთო.');
  const had = await db.prepare('SELECT user_id FROM push_subs WHERE endpoint = ?').bind(s.endpoint).first('user_id');
  await db.batch([
    db.prepare(`INSERT INTO push_subs (user_id, endpoint, p256dh, auth, session_ver) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, session_ver = excluded.session_ver, seen_at = datetime('now')`)
      .bind(me.id, s.endpoint, s.p256dh, s.auth, me.session_ver),
    db.prepare(`DELETE FROM push_subs WHERE user_id = ?1 AND id NOT IN (SELECT id FROM push_subs WHERE user_id = ?1 ORDER BY seen_at DESC, id DESC LIMIT ${MAX_DEVICES})`).bind(me.id),
  ]);
  if (had !== me.id) {
    const job = sendPush(env, new URL(request.url).origin, [{ userId: me.id, title: 'შეტყობინებები ჩართულია', body: 'სიახლეებს ამ მოწყობილობაზე მიიღებთ.', link: 'view:orders' }], s.endpoint).catch(e => console.error('push', e));
    if (ctx.waitUntil) ctx.waitUntil(job); else await job;
  }
  return json({ ok: true, added: had !== me.id }, had === me.id ? 200 : 201);
});

// DELETE /api/push {endpoint} — გამორთვა ამ მოწყობილობაზე (გასვლისასაც)
export const onRequestDelete = handler(async ({ request, env, data }) => {
  const b = await readJson(request);
  await env.DB.prepare('DELETE FROM push_subs WHERE endpoint = ? AND user_id = ?').bind(String(b?.endpoint ?? ''), data.user.id).run();
  return json({ ok: true });
});
