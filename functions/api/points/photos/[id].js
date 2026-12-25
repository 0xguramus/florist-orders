import { handler, json, parseId, HttpError, forbidden } from '../../../_lib/db.js';
import { servePhoto, removeMediaRows } from '../../../_lib/media.js';
import { tbilisiToday } from '../../../_lib/points.js';

const load = async ({ params, env, data }) => {
  const row = await env.DB.prepare(`SELECT p.id AS pid, p.user_id, p.date, m.id, m.r2_key, m.thumb_key, m.size, m.mime, m.filename,
    EXISTS (SELECT 1 FROM point_marks k WHERE k.user_id = p.user_id AND k.kind = 'photo' AND k.ref = p.id) AS marked FROM bouquet_photos p JOIN media m ON m.id = p.media_id WHERE p.id = ?`).bind(parseId(params.id)).first();
  if (!row || (data.scope !== 'any' && row.user_id !== data.user.id)) throw new HttpError(404, 'ფოტო ვერ მოიძებნა. შესაძლოა უკვე წაშლილია.');   // სხვისი ფოტო, თითქოს არ არსებობს
  return row;
};
// GET /api/points/photos/:id (?s=1 — მსუბუქი) — ავტორს და მფლობელს
export const onRequestGet = handler(async ctx => servePhoto(ctx.env, ctx.request, await load(ctx)));
// DELETE — მხოლოდ ავტორი, იმავე დღეს და თუ Boss-ს ქულა არ მოუხსნია
export const onRequestDelete = handler(async ctx => {
  const row = await load(ctx);
  if (row.date !== tbilisiToday() || row.marked) throw forbidden('ფოტოს წაშლა მხოლოდ იმავე დღეს შეიძლება.');
  await removeMediaRows(ctx.env, [row]);
  return json({ ok: true });
});
