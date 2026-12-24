import { handler, json, readJson, HttpError } from '../../../_lib/db.js';
import { bucket, classify, cleanFilename, checkKey, insertMedia, meta, PART_SIZE, MAX_SIZE } from '../../../_lib/media.js';
import { mediaEvent } from '../../../_lib/notify.js';

const up = (env, params, url) => bucket(env).resumeMultipartUpload(checkKey(url.searchParams.get('key')), String(params.uploadId));

// PUT /api/media/multipart/:uploadId?key=&part=N — ერთი ნაწილი (ბოდი = ბაიტები)
export const onRequestPut = handler(async ({ request, env, params }) => {
  const url = new URL(request.url);
  const n = parseInt(url.searchParams.get('part'), 10);
  if (!Number.isInteger(n) || n < 1 || n > 10000) throw new HttpError(400, 'არასწორი მოთხოვნა.');
  const len = Number(request.headers.get('content-length'));
  if (len > PART_SIZE * 2) throw new HttpError(413, 'ნაწილი ძალიან დიდია.');
  if (!request.body) throw new HttpError(400, 'ნაწილი ცარიელია.');
  const m = up(env, params, url);
  let part;
  try { part = await m.uploadPart(n, len > 0 ? request.body : await request.arrayBuffer()); }
  catch (e) { console.error(e); throw new HttpError(502, 'ნაწილის ატვირთვა ვერ მოხერხდა. სცადეთ თავიდან.'); }
  return json({ partNumber: part.partNumber, etag: part.etag });
});

// POST /api/media/multipart/:uploadId?key= {parts:[{partNumber,etag}], name, type, w, h, d} — დასრულება + ჩანაწერი ბაზაში
export const onRequestPost = handler(async ctx => {
  const { request, env, params, data } = ctx;
  const url = new URL(request.url), key = checkKey(url.searchParams.get('key'));
  const b = await readJson(request);
  const parts = Array.isArray(b.parts) ? b.parts.map(p => ({ partNumber: Number(p.partNumber), etag: String(p.etag) })) : [];
  if (!parts.length || parts.some(p => !Number.isInteger(p.partNumber) || p.partNumber < 1 || !p.etag)) throw new HttpError(400, 'არასწორი მოთხოვნა.');
  const name = cleanFilename(b.name);
  const { mime, kind } = classify(b.type, name);
  let obj;
  try { obj = await up(env, params, url).complete(parts.sort((a, c) => a.partNumber - c.partNumber)); }
  catch (e) { console.error(e); throw new HttpError(502, 'ატვირთვის დასრულება ვერ მოხერხდა. სცადეთ თავიდან.'); }
  if (obj.size > MAX_SIZE) { await env.MEDIA.delete(key).catch(() => {}); throw new HttpError(413, 'ფაილი ძალიან დიდია.'); }
  const item = await insertMedia(env.DB, env, { key, mime, kind, name, size: obj.size, ...meta(b) }, data.user);
  await mediaEvent(ctx, item);
  return json({ item }, 201);
});

// DELETE /api/media/multipart/:uploadId?key= — დაწყებული ატვირთვის გაუქმება
export const onRequestDelete = handler(async ({ request, env, params }) => {
  await up(env, params, new URL(request.url)).abort().catch(() => {});
  return json({ ok: true });
});
