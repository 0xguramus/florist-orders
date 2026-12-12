import { handler, json, readJson, HttpError } from '../../_lib/db.js';
import { openChannel } from '../../_lib/chat.js';

// POST /api/chat/read {ch, lastId} — „წავიკითხე აქამდე“. მნიშვნელობა მხოლოდ იზრდება (ძველი ჩანართი უკან ვერ დააბრუნებს).
export const onRequestPost = handler(async ({ request, env, data }) => {
  const b = await readJson(request);
  const info = await openChannel(env.DB, data.user, b.ch);
  const lastId = Number(b.lastId);
  if (!Number.isInteger(lastId) || lastId < 0) throw new HttpError(400, 'არასწორი მოთხოვნა.');
  await env.DB.prepare(`INSERT INTO chat_reads (user_id, channel, last_id) VALUES (?, ?, ?) ON CONFLICT(user_id, channel) DO UPDATE SET last_id = MAX(chat_reads.last_id, excluded.last_id)`).bind(data.user.id, info.ch, lastId).run();
  return json({ ok: true });
});
