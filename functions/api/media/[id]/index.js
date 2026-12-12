import { handler, json, readJson, parseId, requireDeleteRight, HttpError } from '../../../_lib/db.js';
import { bucket, getRow, getGalleryRow, galleryOnly, toItem } from '../../../_lib/media.js';

// PATCH /api/media/:id {note} — მხოლოდ საცავის ფაილებზე
export const onRequestPatch = handler(async ({ params, request, env, data }) => {
  const id = parseId(params.id);
  const b = await readJson(request);
  const note = String(b.note ?? '').trim().slice(0, 500);
  const upd = await env.DB.prepare(`UPDATE media SET note = ?, updated_by = ? WHERE id = ? AND ${galleryOnly('id')}`).bind(note, data.user.id, id).run();
  if (!upd.meta.changes) throw new HttpError(404, 'ფაილი ვერ მოიძებნა. შესაძლოა უკვე წაშლილია.');
  return json({ item: toItem(await getRow(env.DB, id)) });
});

// DELETE /api/media/:id — R2 + ჩანაწერი
export const onRequestDelete = handler(async ctx => {
  const { params, env } = ctx;
  const id = parseId(params.id), MEDIA = bucket(env);
  const row = await getGalleryRow(env.DB, id);   // დავალების/ჩეკლისტის ფოტო აქედან არ იშლება (მისი წესები იქაა)
  requireDeleteRight(ctx, row.created_by);
  await MEDIA.delete([row.r2_key, ...(row.thumb_key ? [row.thumb_key] : [])]); // R2-ს წაშლა განმეორებადია: შეცდომისას ჩანაწერი რჩება და ხელახლა შეიძლება
  await env.DB.prepare('DELETE FROM media WHERE id = ?').bind(id).run();
  return json({ ok: true });
});
