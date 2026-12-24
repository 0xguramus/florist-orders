import { handler, parseId, HttpError } from '../../../../../_lib/db.js';
import { servePhoto } from '../../../../../_lib/media.js';
import { openChannel } from '../../../../../_lib/chat.js';

const LINKED = `SELECT m.id, m.r2_key, m.thumb_key, m.size, m.mime, m.filename, c.channel, c.deleted_at FROM chat_media cm JOIN media m ON m.id = cm.media_id JOIN chat_messages c ON c.id = cm.message_id WHERE cm.message_id = ? AND m.id = ?`;

// GET /api/chat/messages/:id/photos/:mid — ფოტო მხოლოდ მისთვის, ვისაც ეს საუბარი ჩანს
export const onRequestGet = handler(async ({ params, request, env, data }) => {
  const row = await env.DB.prepare(LINKED).bind(parseId(params.id), parseId(params.mid)).first();
  if (!row || row.deleted_at) throw new HttpError(404, 'ფოტო ვერ მოიძებნა. შესაძლოა უკვე წაშლილია.');
  await openChannel(env.DB, data.user, row.channel);
  return servePhoto(env, request, row);
});
