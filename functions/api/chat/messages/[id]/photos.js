import { handler, json, parseId, HttpError, forbidden } from '../../../../_lib/db.js';
import { bucket, storeUploadedPhoto, discardPhoto } from '../../../../_lib/media.js';
import { openChannel, getMessageRow, notFoundMsg, MAX_MSG_PHOTOS } from '../../../../_lib/chat.js';

// POST /api/chat/messages/:id/photos?name=&type=&w=&h= — ფოტო საკუთარ შეტყობინებაზე (ბოდი = ბაიტები), მაქსიმუმ 4
export const onRequestPost = handler(async ({ params, request, env, data }) => {
  const id = parseId(params.id), db = env.DB, user = data.user;
  bucket(env);
  const row = await getMessageRow(db, id);
  if (row.deleted_at) throw notFoundMsg();
  await openChannel(db, user, row.channel);
  if (row.user_id !== user.id) throw forbidden('ფოტოს მხოლოდ საკუთარ შეტყობინებას დაურთავთ.');
  const n = await db.prepare('SELECT COUNT(*) n FROM chat_media WHERE message_id = ?').bind(id).first('n');
  if (n >= MAX_MSG_PHOTOS) throw new HttpError(400, `ერთ შეტყობინებაზე მაქსიმუმ ${MAX_MSG_PHOTOS} ფოტოა.`);
  const { item, key } = await storeUploadedPhoto(request, env, user);
  try {
    const r = await db.prepare('INSERT INTO chat_media (message_id, media_id) SELECT ?, ? WHERE EXISTS (SELECT 1 FROM chat_messages WHERE id = ? AND deleted_at IS NULL)').bind(id, item.id, id).run();
    if (!r.meta.changes) throw notFoundMsg();
  } catch (e) {
    await discardPhoto(env, item, key);
    throw e;
  }
  return json({ photo: { id: item.id, w: item.w, h: item.h, s: item.thumb } }, 201);
});
