import { handler, json, parseId, HttpError, forbidden } from '../../../_lib/db.js';
import { bucket, getGalleryRow, MAX_THUMB, toItem } from '../../../_lib/media.js';

// GET /api/media/:id/thumb — მინიატურა (JPEG)
export const onRequestGet = handler(async ({ params, env }) => {
  const row = await getGalleryRow(env.DB, parseId(params.id));
  if (!row.thumb_key) throw new HttpError(404, 'მინიატურა არ არის.');
  const obj = await bucket(env).get(row.thumb_key);
  if (!obj) throw new HttpError(404, 'მინიატურა არ არის.');
  return new Response(obj.body, { headers: { 'content-type': 'image/jpeg', 'content-length': String(obj.size), etag: obj.httpEtag, 'cache-control': 'private, max-age=604800' } });
});

// PUT /api/media/:id/thumb — კლიენტის მიერ შექმნილი JPEG მინიატურა. მხოლოდ ამტვირთავს ან მენეჯერს/მფლობელს (სხვის ფაილს სურათს ვერ შეუცვლი).
export const onRequestPut = handler(async ({ params, request, env, data }) => {
  const id = parseId(params.id), MEDIA = bucket(env);
  const row = await getGalleryRow(env.DB, id);
  if (!['owner', 'manager'].includes(data.user.role) && row.created_by !== data.user.id) throw forbidden('სხვის მიერ ატვირთული ფაილის მინიატურას ვერ შეცვლით.');
  const buf = await request.arrayBuffer();
  if (!buf.byteLength || buf.byteLength > MAX_THUMB) throw new HttpError(400, 'არასწორი მინიატურა.');
  const b = new Uint8Array(buf);
  if (!(b[0] === 0xff && b[1] === 0xd8)) throw new HttpError(415, 'მინიატურა JPEG უნდა იყოს.');
  const key = `t/${crypto.randomUUID()}.jpg`;
  await MEDIA.put(key, buf, { httpMetadata: { contentType: 'image/jpeg' } });
  const upd = await env.DB.prepare(`UPDATE media SET thumb_key = ? WHERE id = ? RETURNING id, r2_key, thumb_key, filename, mime, size, kind, note, width, height, duration, created_at, created_by, updated_by`).bind(key, id).first();
  if (!upd) { await MEDIA.delete(key); throw new HttpError(404, 'ფაილი ვერ მოიძებნა. შესაძლოა უკვე წაშლილია.'); }
  if (row.thumb_key) await MEDIA.delete(row.thumb_key).catch(() => {});
  return json({ item: toItem({ ...upd, created_by_name: row.created_by_name, updated_by_name: row.updated_by_name }) });
});
