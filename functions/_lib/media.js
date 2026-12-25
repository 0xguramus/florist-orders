// საცავი (ფოტო/ვიდეო): საერთო დამხმარე ფუნქციები. ფაილები R2-ში ინახება (binding MEDIA), მეტამონაცემები — D1 ცხრილ media-ში.
import { HttpError } from './db.js';

export const MAX_SIZE = 2 * 1024 ** 3;            // ერთი ფაილის ზღვარი: 2 GiB
export const SINGLE_MAX = 90 * 1024 ** 2;         // ერთი მოთხოვნით ატვირთვა (Pages-ის ბოდის ზღვარი 100 MB)
export const PART_SIZE = 8 * 1024 ** 2;           // multipart ნაწილი (R2: ბოლოს გარდა ყველა ერთნაირი, ≥5 MiB)
export const MAX_THUMB = 2 * 1024 ** 2;

export function bucket(env) {
  if (!env.MEDIA) throw new HttpError(503, 'საცავი ჯერ არ არის მიერთებული (R2 binding „MEDIA“).');
  return env.MEDIA;
}

const EXT_MIME = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif',
  heic: 'image/heic', heif: 'image/heif', bmp: 'image/bmp', tif: 'image/tiff', tiff: 'image/tiff',
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mkv: 'video/x-matroska', '3gp': 'video/3gpp', avi: 'video/x-msvideo',
};
const MIME_EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp', 'image/avif': 'avif', 'image/heic': 'heic', 'image/heif': 'heif',
  'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm', 'video/x-matroska': 'mkv', 'video/3gpp': '3gp' };

export function cleanFilename(v) {
  const n = String(v ?? '').replace(/[\u0000-\u001f\u007f\\/]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
  return n || 'ფაილი';
}

// გარეგანი mime + სახელი → { mime, kind } ან შეცდომა. SVG/HTML და სხვა აქტიური ფორმატები არ მიიღება (ერთი წყაროდან ვრცელდება).
export function classify(type, name) {
  let mime = String(type ?? '').split(';')[0].trim().toLowerCase();
  if (!mime || mime === 'application/octet-stream') {
    const ext = /\.([a-z0-9]{2,5})$/i.exec(String(name ?? ''))?.[1]?.toLowerCase();
    mime = EXT_MIME[ext] || mime;
  }
  if (!/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(mime)) throw new HttpError(415, 'ეს ფორმატი არ ჯდება. ატვირთეთ ფოტო ან ვიდეო.');
  if (mime.startsWith('image/') && !/svg|xml/.test(mime)) return { mime, kind: 'photo' };
  if (mime.startsWith('video/')) return { mime, kind: 'video' };
  throw new HttpError(415, 'ეს ფორმატი არ ჯდება. ატვირთეთ ფოტო ან ვიდეო.');
}

export function newKey(mime, name) {
  const ext = MIME_EXT[mime] || (/\.([a-z0-9]{2,5})$/i.exec(name || '')?.[1] || 'bin').toLowerCase();
  const d = new Date();
  return `m/${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}/${crypto.randomUUID()}.${ext}`;
}
export const KEY_RE = /^m\/\d{6}\/[0-9a-f-]{36}\.[a-z0-9]{1,5}$/;
export function checkKey(k) {
  if (!KEY_RE.test(String(k ?? ''))) throw new HttpError(400, 'არასწორი მოთხოვნა.');
  return k;
}

const dim = v => { const n = Math.round(Number(v)); return Number.isFinite(n) && n > 0 && n < 100000 ? n : null; };
export const num = v => { const n = Number(v); return Number.isFinite(n) && n >= 0 && n < 1e7 ? Math.round(n * 100) / 100 : null; };
export const meta = o => ({ width: dim(o.w ?? o.width), height: dim(o.h ?? o.height), duration: num(o.d ?? o.duration) });

export const toItem = r => ({
  id: r.id, name: r.filename, mime: r.mime, size: r.size, kind: r.kind, note: r.note,
  w: r.width, h: r.height, dur: r.duration, thumb: !!r.thumb_key,
  cb: r.created_by ?? null, cbn: r.created_by_name ?? null, ub: r.updated_by ?? null, ubn: r.updated_by_name ?? null,
  at: String(r.created_at).replace(' ', 'T') + 'Z',
});
// created_by_name / updated_by_name — JOIN users (ძველ ფაილებზე NULL)
export const COLS = 'm.id, m.r2_key, m.thumb_key, m.filename, m.mime, m.size, m.kind, m.note, m.width, m.height, m.duration, m.created_at, m.created_by, m.updated_by, cu.name AS created_by_name, uu.name AS updated_by_name';
export const FROM = 'media m LEFT JOIN users cu ON cu.id = m.created_by LEFT JOIN users uu ON uu.id = m.updated_by';

export async function insertMedia(db, env, { key, thumbKey = null, mime, kind, name, size, width, height, duration }, user) {
  try {
    const row = await db.prepare(`INSERT INTO media (r2_key, thumb_key, filename, mime, size, kind, width, height, duration, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id, r2_key, thumb_key, filename, mime, size, kind, note, width, height, duration, created_at, created_by`)
      .bind(key, thumbKey, name, mime, size, kind, width, height, duration, user.id).first();
    return toItem({ ...row, created_by_name: user.name });
  } catch (e) {
    await env.MEDIA.delete(thumbKey ? [key, thumbKey] : key).catch(() => {}); // ბაზაში ჩაწერა ვერ მოხერხდა — R2-ში ობოლი ფაილი არ დარჩეს
    throw e;
  }
}

// ფაილები, რომლებიც დავალებას ან ჩეკლისტს ეკუთვნის, საერთო საცავში არ ჩანს: მათ ნახვა/შეცვლა/წაშლა მხოლოდ საკუთარი
// მისამართით (/api/tasks/:id/photos/:mid, /api/checklists/items/:id/photos/:mid) და იქაური უფლებებით შეიძლება.
// ახალი „მფლობელი“ ცხრილი (მაგ. ჩატი) აქ უნდა დაემატოს.
export const LINK_TABLES = ['task_media', 'checklist_media', 'chat_media', 'bouquet_photos'];
export const galleryOnly = (col = 'm.id') => LINK_TABLES.map(t => `${col} NOT IN (SELECT media_id FROM ${t})`).join(' AND ');

// საცავის (გალერეის) ფაილი; სხვა რამეზე მიბმული ფაილისთვის — 404, თითქოს არ არსებობს
export async function getGalleryRow(db, id) {
  const row = await db.prepare(`SELECT ${COLS} FROM ${FROM} WHERE m.id = ? AND ${galleryOnly()}`).bind(id).first();
  if (!row) throw new HttpError(404, 'ფაილი ვერ მოიძებნა. შესაძლოა უკვე წაშლილია.');
  return row;
}

export async function getRow(db, id) {
  const row = await db.prepare(`SELECT ${COLS} FROM ${FROM} WHERE m.id = ?`).bind(id).first();
  if (!row) throw new HttpError(404, 'ფაილი ვერ მოიძებნა. შესაძლოა უკვე წაშლილია.');
  return row;
}

export function contentDisposition(name, download) {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\%]/g, '_');
  return `${download ? 'attachment' : 'inline'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase())}`;
}

// "bytes=a-b" → { start, end } | 'bad' (უგულებელვყოფთ) | 'unsat' (416)
export function parseRange(h, size) {
  if (!h) return null;
  const m = /^bytes=(\d*)-(\d*)$/i.exec(h.trim());
  if (!m || (m[1] === '' && m[2] === '')) return 'bad';
  let start, end;
  if (m[1] === '') { const n = Number(m[2]); if (!n) return 'unsat'; start = Math.max(0, size - n); end = size - 1; }
  else { start = Number(m[1]); end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1); }
  if (start >= size || start > end) return 'unsat';
  return { start, end };
}

// R2 ობიექტის გაცემა Range მხარდაჭერით (iPhone Safari-ის ვიდეოსთვის აუცილებელია)
export async function serveObject(env, request, { key, size, mime, filename, download, cache }) {
  const range = parseRange(request.headers.get('range'), size);
  const base = {
    'content-type': mime, 'accept-ranges': 'bytes', 'cache-control': cache,
    'content-disposition': contentDisposition(filename, download),
  };
  if (range === 'unsat') return new Response(null, { status: 416, headers: { ...base, 'content-range': `bytes */${size}` } });
  const part = range && range !== 'bad';
  const obj = part ? await env.MEDIA.get(key, { range: { offset: range.start, length: range.end - range.start + 1 } }) : await env.MEDIA.get(key);
  if (!obj) throw new HttpError(404, 'ფაილი საცავში ვერ მოიძებნა.');
  const headers = { ...base, etag: obj.httpEtag };
  if (part) {
    headers['content-range'] = `bytes ${range.start}-${range.end}/${size}`;
    headers['content-length'] = String(range.end - range.start + 1);
    return new Response(obj.body, { status: 206, headers });
  }
  headers['content-length'] = String(size);
  return new Response(obj.body, { status: 200, headers });
}

// დართული ფოტო (ჩატი, დავალება, ჩეკლისტი). ?s=1 — მსუბუქი ვერსია, თუ აქვს; ძველს არ აქვს და თვითონ მოდის.
// ფოტო არასოდეს იცვლება, ამიტომ ბრაუზერს, რომელსაც ის უკვე აქვს, მხოლოდ 304 ეგზავნება.
export async function servePhoto(env, request, row) {
  bucket(env);
  const small = !!row.thumb_key && new URL(request.url).searchParams.has('s'), etag = `"p${row.id}${small ? 's' : ''}"`, cache = 'private, max-age=86400';
  if ((request.headers.get('if-none-match') || '').split(',').some(x => x.trim().replace(/^W\//, '') === etag)) return new Response(null, { status: 304, headers: { etag, 'cache-control': cache } });
  const obj = small && await env.MEDIA.get(row.thumb_key);
  if (obj) return new Response(obj.body, { headers: { 'content-type': 'image/jpeg', 'content-length': String(obj.size), etag, 'cache-control': cache } });
  const res = await serveObject(env, request, { key: row.r2_key, size: row.size, mime: row.mime, filename: row.filename, download: false, cache });
  if (!small) res.headers.set('etag', etag);
  return res;
}

// ---- ფოტოს ატვირთვა დავალებებისა და ჩეკლისტებისთვის (ერთი საერთო კოდი; ფაილი R2-ში, მეტამონაცემები media ცხრილში) ----
export const PHOTO_MAX = 25 * 1024 ** 2;   // ერთი ფოტო ≤ 25 MB (ბრაუზერი წინასწარ ამცირებს)
const SMALL_MAX = 400 * 1024;
// მოთხოვნის ბოდი = ფოტოს ბაიტები; query: name, type, w, h, t. აბრუნებს { item, key } — დამაკავშირებელმა კოდმა წარუმატებლობისას discardPhoto უნდა გამოიძახოს.
// t — ბოლო t ბაიტი ამავე ფოტოს მსუბუქი ვერსიაა (JPEG, ბრაუზერი ამზადებს): სიებსა და საუბრებში ის ჩანს, ორიგინალი კი გახსნისას. ერთი მოთხოვნაა, ამიტომ ფოტო მის გარეშე არავის მოუვა.
export async function storeUploadedPhoto(request, env, user) {
  const q = new URL(request.url).searchParams;
  const MEDIA = bucket(env);
  const name = cleanFilename(q.get('name'));
  const { mime, kind } = classify(q.get('type') || request.headers.get('content-type'), name);
  if (kind !== 'photo') throw new HttpError(415, 'მხოლოდ ფოტოს ატვირთვა შეიძლება.');
  const len = Number(request.headers.get('content-length'));
  if (len > PHOTO_MAX) throw new HttpError(413, 'ფოტო ძალიან დიდია (მაქსიმუმ 25 MB).');
  if (!request.body) throw new HttpError(400, 'ფაილი ცარიელია.');
  const buf = await request.arrayBuffer();
  if (!buf.byteLength) throw new HttpError(400, 'ფაილი ცარიელია.');
  if (buf.byteLength > PHOTO_MAX) throw new HttpError(413, 'ფოტო ძალიან დიდია (მაქსიმუმ 25 MB).');
  const t = Number(q.get('t')), cut = Number.isInteger(t) && t > 0 && t <= SMALL_MAX && t < buf.byteLength ? buf.byteLength - t : 0;
  const photo = cut ? buf.slice(0, cut) : buf, small = cut ? new Uint8Array(buf, cut) : null;
  const key = newKey(mime, name), thumbKey = small && small[0] === 0xff && small[1] === 0xd8 ? `t/${crypto.randomUUID()}.jpg` : null;
  const [, th] = await Promise.all([
    MEDIA.put(key, photo, { httpMetadata: { contentType: mime } }),
    thumbKey && MEDIA.put(thumbKey, small, { httpMetadata: { contentType: 'image/jpeg' } }).catch(e => { console.error(e); return null; }),   // მსუბუქის გარეშე ფოტო მაინც მუშაობს
  ]);
  const item = await insertMedia(env.DB, env, { key, thumbKey: th ? thumbKey : null, mime, kind, name, size: photo.byteLength, ...meta(Object.fromEntries(q)) }, user); // წარუმატებლობისას R2 ობიექტებს თვითონ შლის
  return { item, key: th ? [key, thumbKey] : key };
}
export async function discardPhoto(env, item, key) {
  await env.DB.prepare('DELETE FROM media WHERE id = ?').bind(item.id).run().catch(() => {});
  await env.MEDIA.delete(key).catch(() => {});
}
// მედიას (მედიას id-ებით) წაშლა ბაზიდან და R2-იდან: mediaRows = [{id, r2_key, thumb_key}]
export async function removeMediaRows(env, rows) {
  if (!rows.length) return 0;
  await env.DB.batch(rows.map(r => env.DB.prepare('DELETE FROM media WHERE id = ?').bind(r.id)));
  const M = bucket(env);
  await Promise.all(rows.flatMap(r => [M.delete(r.r2_key), r.thumb_key ? M.delete(r.thumb_key) : null]).filter(Boolean).map(p => p.catch(() => {})));
  return rows.length;
}
