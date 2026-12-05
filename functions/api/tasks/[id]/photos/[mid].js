import { handler, json, parseId, HttpError, forbidden } from '../../../../_lib/db.js';
import { bucket, serveObject } from '../../../../_lib/media.js';
import { getTaskRow, isMgr, dropPhotos } from '../../../../_lib/tasks.js';

const LINKED = `SELECT m.id, m.r2_key, m.size, m.mime, m.filename, m.created_by FROM task_media tm JOIN media m ON m.id = tm.media_id WHERE tm.task_id = ? AND m.id = ?`;
const gone = () => new HttpError(404, 'ფოტო ვერ მოიძებნა. შესაძლოა უკვე წაშლილია.');

// GET /api/tasks/:id/photos/:mid — ფოტოს ფაილი (მხოლოდ ამ დავალებაზე მიბმული)
export const onRequestGet = handler(async ({ params, request, env }) => {
  const row = await env.DB.prepare(LINKED).bind(parseId(params.id), parseId(params.mid)).first();
  if (!row) throw gone();
  bucket(env);
  return serveObject(env, request, { key: row.r2_key, size: row.size, mime: row.mime, filename: row.filename, download: false, cache: 'private, max-age=86400' });
});

// DELETE /api/tasks/:id/photos/:mid — მფლობელი/მენეჯერი ნებისმიერს; სხვა — მხოლოდ თავისას და მხოლოდ სანამ დავალება შესრულებული არ არის
export const onRequestDelete = handler(async ({ params, env, data }) => {
  const id = parseId(params.id), mid = parseId(params.mid), db = env.DB, user = data.user;
  const task = await getTaskRow(db, id);
  const row = await db.prepare(LINKED).bind(id, mid).first();
  if (!row) throw gone();
  if (!isMgr(user)) {
    if (row.created_by !== user.id) throw forbidden('სხვის ატვირთულ ფოტოს მხოლოდ მენეჯერი ან მფლობელი წაშლის.');
    if (task.status === 'done') throw forbidden('შესრულებული დავალების ფოტოს წაშლა მხოლოდ მენეჯერს ან მფლობელს შეუძლია.');
  }
  await dropPhotos(env, db, 'task_id = ? AND media_id = ?', [id, mid]);
  return json({ ok: true });
});
