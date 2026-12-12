import { handler, parseId, HttpError } from '../../../../../_lib/db.js';
import { bucket, serveObject } from '../../../../../_lib/media.js';
import { openChannel } from '../../../../../_lib/chat.js';

const LINKED = `SELECT m.r2_key, m.size, m.mime, m.filename, c.channel, c.deleted_at FROM chat_media cm JOIN media m ON m.id = cm.media_id JOIN chat_messages c ON c.id = cm.message_id WHERE cm.message_id = ? AND m.id = ?`;

// GET /api/chat/messages/:id/photos/:mid — ფოტო მხოლოდ მისთვის, ვისაც ეს საუბარი ჩანს
export const onRequestGet = handler(async ({ params, request, env, data }) => {
  const row = await env.DB.prepare(LINKED).bind(parseId(params.id), parseId(params.mid)).first();
  if (!row || row.deleted_at) throw new HttpError(404, 'ფოტო ვერ მოიძებნა. შესაძლოა უკვე წაშლილია.');
  await openChannel(env.DB, data.user, row.channel);
  bucket(env);
  return serveObject(env, request, { key: row.r2_key, size: row.size, mime: row.mime, filename: row.filename, download: false, cache: 'private, max-age=86400' });
});
