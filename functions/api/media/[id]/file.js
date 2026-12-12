import { handler, parseId } from '../../../_lib/db.js';
import { bucket, getGalleryRow, serveObject } from '../../../_lib/media.js';

// GET /api/media/:id/file[?download=1] — ორიგინალი, Range მხარდაჭერით (206)
export const onRequestGet = handler(async ({ params, request, env }) => {
  const row = await getGalleryRow(env.DB, parseId(params.id));   // დავალების/ჩეკლისტის ფოტო — მხოლოდ თავისი მისამართით
  bucket(env);
  const download = new URL(request.url).searchParams.has('download');
  return serveObject(env, request, { key: row.r2_key, size: row.size, mime: row.mime, filename: row.filename, download,
    cache: download ? 'private, no-store' : 'private, max-age=86400' });
});
