import { handler, json, parseId, HttpError, forbidden } from '../../../../_lib/db.js';
import { isMgr, dropPhotos } from '../../../../_lib/tasks.js';

// DELETE /api/tasks/:id/comments/:cid — კომენტარის ავტორი ან მფლობელი/მენეჯერი (კომენტარის ფოტოებიც იშლება)
export const onRequestDelete = handler(async ({ params, env, data }) => {
  const id = parseId(params.id), cid = parseId(params.cid), db = env.DB, user = data.user;
  const c = await db.prepare('SELECT id, user_id FROM task_comments WHERE id = ? AND task_id = ?').bind(cid, id).first();
  if (!c) throw new HttpError(404, 'კომენტარი ვერ მოიძებნა.');
  if (!isMgr(user) && c.user_id !== user.id) throw forbidden('სხვის კომენტარს მხოლოდ მენეჯერი ან მფლობელი წაშლის.');
  await dropPhotos(env, db, 'comment_id = ?', [cid]);
  await db.prepare('DELETE FROM task_comments WHERE id = ?').bind(cid).run();
  return json({ ok: true });
});
