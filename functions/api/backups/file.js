import { handler, HttpError } from '../../_lib/db.js';
import { KEY_RE } from '../../_lib/backup.js';
import { bucket, contentDisposition } from '../../_lib/media.js';

// GET /api/backups/file?key=backup/daily/2026-12-12.json.gz — ასლის ჩამოტვირთვა (მფლობელი). მხოლოდ backup/ საქაღალდიდან.
export const onRequestGet = handler(async ({ request, env }) => {
  const key = new URL(request.url).searchParams.get('key') || '';
  if (!KEY_RE.test(key)) throw new HttpError(400, 'არასწორი მოთხოვნა.');
  const obj = await bucket(env).get(key);
  if (!obj) throw new HttpError(404, 'ასლი ვერ მოიძებნა. შესაძლოა უკვე წაიშალა (ძველი ასლები თავისით იშლება).');
  const name = 'flowtracker-' + key.split('/').slice(1).join('-');
  return new Response(obj.body, { headers: {
    'content-type': 'application/gzip', 'content-length': String(obj.size),
    'content-disposition': contentDisposition(name, true), 'cache-control': 'private, no-store',
  } });
});
