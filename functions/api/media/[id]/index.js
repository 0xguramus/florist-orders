import { handler, json, readJson, parseId, HttpError } from '../../../_lib/db.js';
import { bucket, getRow, toItem } from '../../../_lib/media.js';

// PATCH /api/media/:id {note}
export const onRequestPatch = handler(async ({ params, request, env }) => {
  const id = parseId(params.id);
  const b = await readJson(request);
  const note = String(b.note ?? '').trim().slice(0, 500);
  const row = await env.DB.prepare(`UPDATE media SET note = ? WHERE id = ? RETURNING id, r2_key, thumb_key, filename, mime, size, kind, note, width, height, duration, created_at`).bind(note, id).first();
  if (!row) throw new HttpError(404, 'ფაილი ვერ მოიძებნა. შესაძლოა უკვე წაშლილია.');
  return json({ item: toItem(row) });
});

// DELETE /api/media/:id — R2 + ჩანაწერი
export const onRequestDelete = handler(async ({ params, env }) => {
  const id = parseId(params.id), MEDIA = bucket(env);
  const row = await getRow(env.DB, id);
  await MEDIA.delete([row.r2_key, ...(row.thumb_key ? [row.thumb_key] : [])]); // R2-ს წაშლა განმეორებადია: შეცდომისას ჩანაწერი რჩება და ხელახლა შეიძლება
  await env.DB.prepare('DELETE FROM media WHERE id = ?').bind(id).run();
  return json({ ok: true });
});
