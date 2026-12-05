import { handler, json, HttpError } from '../../_lib/db.js';
import { bucket, classify, cleanFilename, newKey, insertMedia, meta, toItem, COLS, FROM, SINGLE_MAX } from '../../_lib/media.js';

// GET /api/media?kind=photo|video&before=<id>&limit=60 — ახლიდან ძველისკენ, გვერდ-გვერდ
export const onRequestGet = handler(async ({ request, env }) => {
  const q = new URL(request.url).searchParams, db = env.DB;
  const kind = q.get('kind'), before = Number(q.get('before')) || 0;
  const limit = Math.min(Math.max(parseInt(q.get('limit'), 10) || 60, 1), 100);
  const where = ['m.id NOT IN (SELECT media_id FROM task_media)', 'm.id NOT IN (SELECT media_id FROM checklist_media)'], binds = [];   // დავალებებისა და ჩეკლისტების ფოტოები საცავში არ ჩანს
  if (kind === 'photo' || kind === 'video') { where.push('m.kind = ?'); binds.push(kind); }
  if (before > 0) { where.push('m.id < ?'); binds.push(before); }
  const stmts = [db.prepare(`SELECT ${COLS} FROM ${FROM} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY m.id DESC LIMIT ?`).bind(...binds, limit + 1)];
  if (!before) stmts.push(db.prepare('SELECT kind, COUNT(*) n, COALESCE(SUM(size), 0) bytes FROM media WHERE id NOT IN (SELECT media_id FROM task_media) AND id NOT IN (SELECT media_id FROM checklist_media) GROUP BY kind'));
  const [list, st] = await db.batch(stmts);
  const rows = list.results, more = rows.length > limit;
  const items = rows.slice(0, limit).map(toItem);
  const out = { items, next: more ? items[items.length - 1].id : null };
  if (st) {
    const by = Object.fromEntries(st.results.map(r => [r.kind, r]));
    out.stats = { photos: by.photo?.n || 0, videos: by.video?.n || 0, bytes: (by.photo?.bytes || 0) + (by.video?.bytes || 0) };
  }
  return json(out);
});

// POST /api/media?name=&type=&w=&h=&d= — ერთი ფაილი (ბოდი = ფაილის ბაიტები). დიდი ფაილები multipart-ით იტვირთება.
export const onRequestPost = handler(async ({ request, env, data }) => {
  const q = new URL(request.url).searchParams;
  const MEDIA = bucket(env);
  const name = cleanFilename(q.get('name'));
  const { mime, kind } = classify(q.get('type') || request.headers.get('content-type'), name);
  const len = Number(request.headers.get('content-length'));
  if (len > SINGLE_MAX) throw new HttpError(413, 'ფაილი დიდია ერთ მოთხოვნაში ასატვირთად. გამოიყენეთ ნაწილ-ნაწილ ატვირთვა.');
  if (!request.body) throw new HttpError(400, 'ფაილი ცარიელია.');
  const key = newKey(mime, name);
  let size;
  if (len > 0) {
    const obj = await MEDIA.put(key, request.body, { httpMetadata: { contentType: mime } });
    size = obj.size;
  } else { // Content-Length არ მოვიდა: ბუფერში ვკითხულობთ (ზღვრით)
    const buf = await request.arrayBuffer();
    if (!buf.byteLength) throw new HttpError(400, 'ფაილი ცარიელია.');
    if (buf.byteLength > SINGLE_MAX) throw new HttpError(413, 'ფაილი დიდია ერთ მოთხოვნაში ასატვირთად. გამოიყენეთ ნაწილ-ნაწილ ატვირთვა.');
    size = (await MEDIA.put(key, buf, { httpMetadata: { contentType: mime } })).size;
  }
  if (!size) { await MEDIA.delete(key); throw new HttpError(400, 'ფაილი ცარიელია.'); }
  const item = await insertMedia(env.DB, env, { key, mime, kind, name, size, ...meta(Object.fromEntries(q)) }, data.user);
  return json({ item }, 201);
});
