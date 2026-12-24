import { handler, json, parseId, HttpError, forbidden } from '../../../_lib/db.js';
import { bucket, storeUploadedPhoto, discardPhoto } from '../../../_lib/media.js';
import { taskPhotoEvent } from '../../../_lib/notify.js';
import { getTaskRow, canChangeTask, MAX_TASK_PHOTOS } from '../../../_lib/tasks.js';

// POST /api/tasks/:id/photos?name=&type=&w=&h=[&commentId=] — ერთი ფოტო (ბოდი = ბაიტები). იგივე R2 საცავი და იგივე მედია-ფუნქციებია, რაც „საცავში“.
// commentId-ის გარეშე ფოტო თავად დავალებას ემატება (შესრულების დამადასტურებელი) — ამას აკეთებს ის, ვისაც სტატუსის შეცვლა შეუძლია;
// კომენტარის ფოტო — კომენტარის ავტორი.
export const onRequestPost = handler(async ctx => {
  const { params, request, env, data } = ctx;
  const id = parseId(params.id), db = env.DB, user = data.user;
  const q = new URL(request.url).searchParams;
  bucket(env);
  const task = await getTaskRow(db, id);
  const commentId = q.get('commentId') ? parseId(q.get('commentId')) : null;
  if (commentId) {
    const c = await db.prepare('SELECT user_id FROM task_comments WHERE id = ? AND task_id = ?').bind(commentId, id).first();
    if (!c) throw new HttpError(404, 'კომენტარი ვერ მოიძებნა.');
    if (c.user_id !== user.id) throw forbidden('ფოტოს მხოლოდ საკუთარ კომენტარს დაურთავთ.');
  } else if (!canChangeTask(user, task)) throw forbidden('ამ დავალებაზე ფოტოს ატვირთვა მხოლოდ შემსრულებელს ან Boss-ს შეუძლია.');
  if (task.photo_count >= MAX_TASK_PHOTOS) throw new HttpError(400, `ერთ დავალებაზე მაქსიმუმ ${MAX_TASK_PHOTOS} ფოტოა.`);
  const { item, key } = await storeUploadedPhoto(request, env, user);
  try {
    // დავალება იმავე მომენტში წაშლილიც რომ იყოს, ბმული არ ჩაიწერება და ფოტო არ დარჩება
    const r = await db.prepare('INSERT INTO task_media (task_id, comment_id, media_id) SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM tasks WHERE id = ?)').bind(id, commentId, item.id, id).run();
    if (!r.meta.changes) throw new HttpError(404, 'დავალება ვერ მოიძებნა. შესაძლოა უკვე წაშლილია.');
  } catch (e) {
    await discardPhoto(env, item, key);
    throw e;
  }
  if (!commentId) await taskPhotoEvent(ctx, task);   // კომენტარის ფოტოზე კომენტარი უკვე ეცნობა
  return json({ photo: { id: item.id, name: item.name, w: item.w, h: item.h, commentId, byId: user.id, by: user.name, at: item.at } }, 201);
});
