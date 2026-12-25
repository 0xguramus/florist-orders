import { handler, json, HttpError, forbidden } from '../../../_lib/db.js';
import { bucket, storeUploadedPhoto, discardPhoto, PHOTO_MAX } from '../../../_lib/media.js';
import { loadCfg, countsOn } from '../../../_lib/points-cfg.js';
import { PHOTOS_MAX, tbilisiToday } from '../../../_lib/points.js';
import { bouquetPhotoEvent } from '../../../_lib/notify.js';

const same = () => new HttpError(409, 'ეს ფოტო უკვე ატვირთულია. გადაიღეთ ახალი თაიგული.');
const full = () => new HttpError(409, `დღეს უკვე ${PHOTOS_MAX} ფოტო გაქვთ ატვირთული.`);
// მოუხსნელი ფოტოები ამ დღეს. Boss-ის მოხსნილი ადგილს ათავისუფლებს
const LIVE = `(SELECT COUNT(*) FROM bouquet_photos p WHERE p.user_id = ?1 AND p.date = ?2 AND NOT EXISTS (SELECT 1 FROM point_marks m WHERE m.user_id = p.user_id AND m.kind = 'photo' AND m.ref = p.id AND m.mark = 'void'))`;

// POST /api/points/photos?bouquet=<თაიგულის სახელი>&name=&type=&w=&h=&t= — თაიგულის ფოტო (ბოდი = ბაიტები), დღევანდელ დღეზე, საკუთარ სახელზე
export const onRequestPost = handler(async ctx => {
  const { request, env, data: { user } } = ctx, db = env.DB, date = tbilisiToday();
  if (user.role !== 'florist') throw forbidden();
  bucket(env);
  const name = String(new URL(request.url).searchParams.get('bouquet') ?? '').trim().replace(/\s+/g, ' ');
  if (!name) throw new HttpError(400, 'აირჩიეთ თაიგული.');
  if (name.length > 80) throw new HttpError(400, 'სახელი ძალიან გრძელია (მაქსიმუმ 80 სიმბოლო).');
  if (!countsOn(await loadCfg(db), date)) throw new HttpError(409, 'ქულების დათვლა ჯერ არ დაწყებულა.');
  if (await db.prepare(`SELECT ${LIVE} AS n`).bind(user.id, date).first('n') >= PHOTOS_MAX) throw full();
  if (Number(request.headers.get('content-length')) > PHOTO_MAX) throw new HttpError(413, 'ფოტო ძალიან დიდია (მაქსიმუმ 25 MB).');
  const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', await request.clone().arrayBuffer()))].map(x => x.toString(16).padStart(2, '0')).join('');
  if (await db.prepare('SELECT 1 FROM bouquet_photos WHERE hash = ?').bind(hash).first()) throw same();
  const { item, key } = await storeUploadedPhoto(request, env, user);
  try {
    const r = await db.prepare(`INSERT INTO bouquet_photos (user_id, date, name, media_id, hash) SELECT ?1, ?2, ?3, ?4, ?5 WHERE ${LIVE} < ${PHOTOS_MAX}`).bind(user.id, date, name, item.id, hash).run();
    if (!r.meta.changes) throw full();
  } catch (e) { await discardPhoto(env, item, key); throw /UNIQUE/i.test(String(e?.message)) ? same() : e; }
  await bouquetPhotoEvent(ctx, name);
  return json({ photo: { id: item.id } }, 201);
});
