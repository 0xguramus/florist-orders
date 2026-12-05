import { handler, json, parseId, HttpError, forbidden } from '../../../_lib/db.js';
import { bucket, classify, cleanFilename, newKey, insertMedia, meta } from '../../../_lib/media.js';
import { getTaskRow, canChangeTask, isMgr, MAX_TASK_PHOTOS, PHOTO_MAX } from '../../../_lib/tasks.js';

// POST /api/tasks/:id/photos?name=&type=&w=&h=[&commentId=] — ერთი ფოტო (ბოდი = ბაიტები). იგივე R2 საცავი და იგივე მედია-ფუნქციებია, რაც „საცავში“.
// commentId-ის გარეშე ფოტო თავად დავალებას ემატება (შესრულების დამადასტურებელი) — ამას აკეთებს ის, ვისაც სტატუსის შეცვლა შეუძლია;
// კომენტარის ფოტო — კომენტარის ავტორი.
export const onRequestPost = handler(async ({ params, request, env, data }) => {
  const id = parseId(params.id), db = env.DB, user = data.user;
  const q = new URL(request.url).searchParams;
  const MEDIA = bucket(env);
  const task = await getTaskRow(db, id);
  const commentId = q.get('commentId') ? parseId(q.get('commentId')) : null;
  if (commentId) {
    const c = await db.prepare('SELECT user_id FROM task_comments WHERE id = ? AND task_id = ?').bind(commentId, id).first();
    if (!c) throw new HttpError(404, 'კომენტარი ვერ მოიძებნა.');
    if (c.user_id !== user.id) throw forbidden('ფოტოს მხოლოდ საკუთარ კომენტარს დაურთავთ.');
  } else if (!canChangeTask(user, task)) throw forbidden('ამ დავალებაზე ფოტოს ატვირთვა მხოლოდ შემსრულებელს, მენეჯერს ან მფლობელს შეუძლია.');
  if (task.photo_count >= MAX_TASK_PHOTOS) throw new HttpError(400, `ერთ დავალებაზე მაქსიმუმ ${MAX_TASK_PHOTOS} ფოტოა.`);
  const name = cleanFilename(q.get('name'));
  const { mime, kind } = classify(q.get('type') || request.headers.get('content-type'), name);
  if (kind !== 'photo') throw new HttpError(415, 'დავალებას მხოლოდ ფოტო ემატება.');
  const len = Number(request.headers.get('content-length'));
  if (len > PHOTO_MAX) throw new HttpError(413, 'ფოტო ძალიან დიდია (მაქსიმუმ 25 MB).');
  if (!request.body) throw new HttpError(400, 'ფაილი ცარიელია.');
  const buf = await request.arrayBuffer();
  if (!buf.byteLength) throw new HttpError(400, 'ფაილი ცარიელია.');
  if (buf.byteLength > PHOTO_MAX) throw new HttpError(413, 'ფოტო ძალიან დიდია (მაქსიმუმ 25 MB).');
  const key = newKey(mime, name);
  await MEDIA.put(key, buf, { httpMetadata: { contentType: mime } });
  const item = await insertMedia(db, env, { key, mime, kind, name, size: buf.byteLength, ...meta(Object.fromEntries(q)) }, user); // წარუმატებლობისას R2 ობიექტს თვითონ შლის
  try {
    // დავალება იმავე მომენტში წაშლილიც რომ იყოს, ბმული არ ჩაიწერება და ფოტო არ დარჩება
    const r = await db.prepare('INSERT INTO task_media (task_id, comment_id, media_id) SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM tasks WHERE id = ?)').bind(id, commentId, item.id, id).run();
    if (!r.meta.changes) throw new HttpError(404, 'დავალება ვერ მოიძებნა. შესაძლოა უკვე წაშლილია.');
  } catch (e) {
    await db.prepare('DELETE FROM media WHERE id = ?').bind(item.id).run().catch(() => {});
    await MEDIA.delete(key).catch(() => {});
    throw e;
  }
  return json({ photo: { id: item.id, name: item.name, w: item.w, h: item.h, commentId, byId: user.id, by: user.name, at: item.at } }, 201);
});
