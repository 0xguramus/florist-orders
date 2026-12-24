import { handler, json, readJson, parseId, HttpError } from '../../../_lib/db.js';
import { getTaskRow } from '../../../_lib/tasks.js';
import { taskCommentEvent } from '../../../_lib/notify.js';

// POST /api/tasks/:id/comments {text, withPhotos?} — კომენტარი (ყველა თანამშრომელს შეუძლია). ტექსტი შეიძლება ცარიელი იყოს მხოლოდ მაშინ, როცა ფოტოები მოჰყვება (withPhotos).
export const onRequestPost = handler(async ctx => {
  const { params, request, env, data } = ctx;
  const id = parseId(params.id), db = env.DB, user = data.user;
  const b = await readJson(request);
  const text = String(b?.text ?? '').trim();
  if (text.length > 2000) throw new HttpError(400, 'კომენტარი ძალიან გრძელია (მაქსიმუმ 2000 სიმბოლო).');
  if (!text && !b?.withPhotos) throw new HttpError(400, 'ჩაწერეთ კომენტარი.');
  const task = await getTaskRow(db, id);
  const row = await db.prepare('INSERT INTO task_comments (task_id, user_id, body) SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM tasks WHERE id = ?) RETURNING id, created_at').bind(id, user.id, text, id).first();
  if (!row) throw new HttpError(404, 'დავალება ვერ მოიძებნა. შესაძლოა უკვე წაშლილია.');
  await taskCommentEvent(ctx, task, text);
  return json({ comment: { id: row.id, userId: user.id, by: user.name, text, at: String(row.created_at).replace(' ', 'T') + 'Z' } }, 201);
});
