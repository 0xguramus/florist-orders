import { handler, json, readJson, HttpError } from '../../../_lib/db.js';
import { bucket, classify, cleanFilename, newKey, MAX_SIZE, PART_SIZE } from '../../../_lib/media.js';

// POST /api/media/multipart {name, type, size} — დიდი ფაილის ნაწილ-ნაწილ ატვირთვის დაწყება
export const onRequestPost = handler(async ({ request, env }) => {
  const b = await readJson(request);
  const MEDIA = bucket(env);
  const name = cleanFilename(b.name);
  const { mime } = classify(b.type, name);
  const size = Number(b.size);
  if (!Number.isFinite(size) || size <= 0) throw new HttpError(400, 'ფაილი ცარიელია.');
  if (size > MAX_SIZE) throw new HttpError(413, `ფაილი ძალიან დიდია (მაქსიმუმ ${MAX_SIZE / 1024 ** 3} GB).`);
  const key = newKey(mime, name);
  const up = await MEDIA.createMultipartUpload(key, { httpMetadata: { contentType: mime } });
  return json({ uploadId: up.uploadId, key, partSize: PART_SIZE });
});
