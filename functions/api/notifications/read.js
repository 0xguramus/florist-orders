import { handler, json, readJson, HttpError } from '../../_lib/db.js';

// POST /api/notifications/read {ids: [..]} ან {all: true} — წაკითხულად მონიშვნა (მხოლოდ საკუთარი)
export const onRequestPost = handler(async ({ request, env, data }) => {
  const b = await readJson(request), db = env.DB, user = data.user;
  if (b?.all === true) {
    await db.prepare(`UPDATE notifications SET read_at = datetime('now') WHERE user_id = ? AND read_at IS NULL`).bind(user.id).run();
  } else {
    if (!Array.isArray(b?.ids) || !b.ids.length) throw new HttpError(400, 'არაფერია მოსანიშნი.');
    const ids = [...new Set(b.ids.map(Number))];
    if (ids.length > 100 || ids.some(n => !Number.isInteger(n) || n < 1)) throw new HttpError(400, 'არასწორი მოთხოვნა.');
    await db.prepare(`UPDATE notifications SET read_at = datetime('now') WHERE user_id = ? AND read_at IS NULL AND id IN (${ids.map(() => '?').join(',')})`).bind(user.id, ...ids).run();
  }
  const unread = await db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL').bind(user.id).first('n');
  return json({ ok: true, unread });
});
