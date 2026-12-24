import { handler, json, readJson, HttpError } from '../../_lib/db.js';
import { openChannel } from '../../_lib/chat.js';
import { chatReadStmt } from '../../_lib/notify.js';

// POST /api/chat/read {ch, lastId} — „წავიკითხე აქამდე“. მნიშვნელობა მხოლოდ იზრდება (ძველი ჩანართი უკან ვერ დააბრუნებს) და ბოლო შეტყობინებას ვერ გასცდება: მომავალი შეტყობინება ნანახად არ ჩაითვლება.
export const onRequestPost = handler(async ({ request, env, data }) => {
  const b = await readJson(request);
  const info = await openChannel(env.DB, data.user, b.ch);
  const lastId = Number(b.lastId);
  if (!Number.isInteger(lastId) || lastId < 0) throw new HttpError(400, 'არასწორი მოთხოვნა.');
  const db = env.DB;
  await db.batch([db.prepare(`INSERT INTO chat_reads (user_id, channel, last_id) VALUES (?1, ?2, MIN(?3, COALESCE((SELECT MAX(id) FROM chat_messages WHERE channel = ?2), 0))) ON CONFLICT(user_id, channel) DO UPDATE SET last_id = MAX(chat_reads.last_id, excluded.last_id)`).bind(data.user.id, info.ch, lastId),
    chatReadStmt(db, data.user.id, info.ch, lastId)]);   // საუბრის შეტყობინებები ზარშიც წაკითხულია
  return json({ ok: true });
});
