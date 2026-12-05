import { handler, json, parseId, HttpError, forbidden } from '../../../../../_lib/db.js';
import { bucket, serveObject } from '../../../../../_lib/media.js';
import { getItemRow, canSee, isMgr } from '../../../../../_lib/checklists.js';
import { removeMediaRows } from '../../../../../_lib/media.js';

const LINKED = `SELECT m.id, m.r2_key, m.thumb_key, m.size, m.mime, m.filename, m.created_by FROM checklist_media cm JOIN media m ON m.id = cm.media_id WHERE cm.item_id = ? AND m.id = ?`;
const gone = () => new HttpError(404, 'ფოტო ვერ მოიძებნა. შესაძლოა უკვე წაშლილია.');

// GET /api/checklists/items/:id/photos/:mid
export const onRequestGet = handler(async ({ params, request, env, data }) => {
  const itemId = parseId(params.id), row = await getItemRow(env.DB, itemId);
  if (!canSee(data.user, row)) throw gone();
  const m = await env.DB.prepare(LINKED).bind(itemId, parseId(params.mid)).first();
  if (!m) throw gone();
  bucket(env);
  return serveObject(env, request, { key: m.r2_key, size: m.size, mime: m.mime, filename: m.filename, download: false, cache: 'private, max-age=86400' });
});

// DELETE — მფლობელი/მენეჯერი ნებისმიერს; სხვა — მხოლოდ თავისას და სანამ პუნქტი მონიშნული არ არის
export const onRequestDelete = handler(async ({ params, env, data }) => {
  const itemId = parseId(params.id), user = data.user, row = await getItemRow(env.DB, itemId);
  if (!canSee(user, row)) throw gone();
  const m = await env.DB.prepare(LINKED).bind(itemId, parseId(params.mid)).first();
  if (!m) throw gone();
  if (!isMgr(user)) {
    if (m.created_by !== user.id) throw forbidden('სხვის ატვირთულ ფოტოს მხოლოდ მენეჯერი ან მფლობელი წაშლის.');
    if (row.checked) throw forbidden('მონიშნული პუნქტის ფოტოს წაშლა მხოლოდ მენეჯერს ან მფლობელს შეუძლია.');
  }
  await removeMediaRows(env, [m]);
  return json({ ok: true });
});
