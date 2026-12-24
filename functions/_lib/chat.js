// გუნდის ჩატი: არხები ('all' — მთელი გუნდი) და გაყიდვის საუბრები ('order:<id>').
// რეალურ დროში მუშაობა: ბრაუზერი ყოველ რამდენიმე წამში ეკითხება ახალ შეტყობინებებს (D1, დამატებითი სერვისის გარეშე).
import { HttpError } from './db.js';
import { removeMediaRows } from './media.js';

export const MAX_BODY = 2000;
export const MAX_MSG_PHOTOS = 4;
export const PAGE = 50;
export const UNREAD_DAYS = 30;   // წაუკითხავად მხოლოდ ბოლო 30 დღის შეტყობინებები ითვლება
export const CHANNELS = ['all'];
export const CHANNEL_NAMES = { all: 'მთელი გუნდი' };

const iso = v => v ? String(v).replace(' ', 'T') + 'Z' : null;

export const notFoundMsg = () => new HttpError(404, 'შეტყობინება ვერ მოიძებნა. შესაძლოა უკვე წაშლილია.');

// 'order:12' → { kind: 'order', orderId: 12 }; არასწორი სახელი → 400
export function parseChannel(v) {
  const ch = String(v ?? '').trim();
  if (CHANNELS.includes(ch)) return { ch, kind: 'channel' };
  const m = /^order:([1-9]\d{0,9})$/.exec(ch);
  if (m) return { ch, kind: 'order', orderId: Number(m[1]) };
  throw new HttpError(400, 'საუბარი ვერ მოიძებნა.');
}

const noSale = () => new HttpError(404, 'გაყიდვა ვერ მოიძებნა. შესაძლოა უკვე წაშლილია.');
const ORDER_ROW = `SELECT o.id, o.number, o.status, o.assignee_id, o.date FROM orders o WHERE o.id = ?`;

// საუბარს ყველა თანამშრომელი ხედავს. აბრუნებს { ch, kind, orderId?, order? }
export async function openChannel(db, user, chRaw) {
  const info = parseChannel(chRaw);
  if (info.kind === 'order') {
    info.order = await db.prepare(ORDER_ROW).bind(info.orderId).first();
    if (!info.order) throw noSale();
  }
  return info;
}

export function cleanBody(v) {
  const s = String(v ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
  if (s.length > MAX_BODY) throw new HttpError(400, `შეტყობინება ძალიან გრძელია (მაქსიმუმ ${MAX_BODY} სიმბოლო).`);
  return s;
}

// მოხსენიებები: მხოლოდ აქტიური თანამშრომლები (საკუთარი თავი არ ითვლება)
export async function resolveMentions(db, user, info, ids) {
  if (!Array.isArray(ids) || !ids.length) return [];
  const want = [...new Set(ids.map(Number).filter(n => Number.isInteger(n) && n > 0 && n !== user.id))].slice(0, 20);
  if (!want.length) return [];
  const { results } = await db.prepare(`SELECT id FROM users WHERE active = 1 AND id IN (${want.map(() => '?').join(',')})`).bind(...want).all();
  return results.map(u => u.id);
}

const MSG_COLS = `m.id, m.channel, m.user_id, u.name AS user_name, m.body, m.created_at, m.edited_at, m.deleted_at`;
const MSG_FROM = `chat_messages m LEFT JOIN users u ON u.id = m.user_id`;

export async function getMessageRow(db, id) {
  const row = await db.prepare(`SELECT ${MSG_COLS} FROM ${MSG_FROM} WHERE m.id = ?`).bind(id).first();
  if (!row) throw notFoundMsg();
  return row;
}

// შეტყობინებებს ფოტოებს, მოხსენიებებსა და გულებს უმატებს. idSql — რომელ შეტყობინებებს (SELECT, რომელიც id-ებს აბრუნებს, ან „?,?“ სია)
export const extraStmts = (db, idSql, binds) => [
  db.prepare(`SELECT cm.message_id, md.id, md.width, md.height, md.thumb_key IS NOT NULL AS small FROM chat_media cm JOIN media md ON md.id = cm.media_id WHERE cm.message_id IN (${idSql}) ORDER BY cm.id`).bind(...binds),
  db.prepare(`SELECT message_id, user_id FROM chat_mentions WHERE message_id IN (${idSql})`).bind(...binds),
  db.prepare(`SELECT h.message_id, h.user_id AS id, u.name FROM chat_hearts h JOIN users u ON u.id = h.user_id WHERE h.active = 1 AND h.message_id IN (${idSql}) ORDER BY h.changed_at, h.user_id`).bind(...binds),
];
export async function withExtras(db, rows) {
  if (!rows.length) return [];
  const ids = rows.map(r => r.id);
  return addExtras(rows, await db.batch(extraStmts(db, ids.map(() => '?').join(','), ids)));
}
export function addExtras(rows, [p, mm, hh]) {
  const photos = new Map(), mentions = new Map(), hearts = new Map();
  for (const r of p.results) (photos.get(r.message_id) || photos.set(r.message_id, []).get(r.message_id)).push({ id: r.id, w: r.width, h: r.height, s: !!r.small });
  for (const r of mm.results) (mentions.get(r.message_id) || mentions.set(r.message_id, []).get(r.message_id)).push(r.user_id);
  for (const { message_id, id, name } of hh.results) (hearts.get(message_id) || hearts.set(message_id, []).get(message_id)).push({ id, name });
  return rows.map(r => msgOut(r, photos.get(r.id) || [], mentions.get(r.id) || [], hearts.get(r.id) || []));
}

export const msgOut = (r, photos = [], mentions = [], hearts = []) => r.deleted_at
  ? { id: r.id, ch: r.channel, byId: r.user_id, by: r.user_name, at: iso(r.created_at), deleted: true, body: '', photos: [], mentions: [], hearts: [] }
  : { id: r.id, ch: r.channel, byId: r.user_id, by: r.user_name, at: iso(r.created_at), editedAt: iso(r.edited_at), body: r.body, photos, mentions, hearts };

// შეტყობინების ფოტოების წაშლა (R2 + media); chat_media კასკადით იშლება
export async function dropMessagePhotos(env, db, where, binds) {
  const { results } = await db.prepare(`SELECT md.id, md.r2_key, md.thumb_key FROM media md WHERE md.id IN (SELECT cm.media_id FROM chat_media cm JOIN chat_messages m ON m.id = cm.message_id WHERE ${where})`).bind(...binds).all();
  return removeMediaRows(env, results);
}

// შეკვეთის წაშლისას მისი საუბარიც იშლება (ფოტოები — R2-დანაც)
export async function chatCleanupForOrder(env, db, orderId) {
  const ch = `order:${orderId}`;
  await dropMessagePhotos(env, db, 'm.channel = ?', [ch]);
  return [
    db.prepare('DELETE FROM chat_messages WHERE channel = ?').bind(ch),
    db.prepare('DELETE FROM chat_reads WHERE channel = ?').bind(ch),
  ];
}

// ჩატის სია: არხები + ბოლო შეკვეთის საუბრები, თითოეულს ბოლო შეტყობინება და ჩემი წაუკითხავი რაოდენობა.
// გაყიდვის საუბრის წაუკითხავი ყველას ეთვლება, როგორც შეტყობინება მოდის ყველასთან. involved: შემსრულებელი ვარ, დავწერე ან მომიხსენიეს.
const LAST = `SELECT channel, MAX(id) AS last_id FROM chat_messages WHERE deleted_at IS NULL AND channel`;
const LAST_ALL = `${LAST} = 'all' GROUP BY channel`, LAST_SALES = `${LAST} LIKE 'order:%' GROUP BY channel ORDER BY last_id DESC LIMIT 60`;
const UNREAD = `FROM chat_messages m
      LEFT JOIN chat_reads r ON r.user_id = ?1 AND r.channel = m.channel
      LEFT JOIN chat_mentions mm ON mm.message_id = m.id AND mm.user_id = ?1
      WHERE m.deleted_at IS NULL AND (m.user_id IS NULL OR m.user_id != ?1) AND m.id > COALESCE(r.last_id, 0) AND m.created_at > datetime('now', '-${UNREAD_DAYS} days')`;
export const overviewStmts = (db, me) => [
  db.prepare(LAST_ALL), db.prepare(LAST_SALES),
  db.prepare(`SELECT m.channel, COUNT(*) AS n, COUNT(mm.user_id) AS mentions ${UNREAD} GROUP BY m.channel`).bind(me),
  db.prepare(`SELECT DISTINCT channel FROM chat_messages WHERE user_id = ?1 AND channel LIKE 'order:%'
      UNION SELECT DISTINCT m.channel FROM chat_mentions mm JOIN chat_messages m ON m.id = mm.message_id WHERE mm.user_id = ?1 AND m.channel LIKE 'order:%'`).bind(me),
  // საჭირო გაყიდვები: ბოლო საუბრები + წაუკითხავიანი საუბრები
  db.prepare(`SELECT id, number, status, assignee_id, date FROM orders WHERE id IN (SELECT CAST(substr(channel, 7) AS INTEGER) FROM (SELECT channel FROM (${LAST_SALES}) UNION SELECT m.channel ${UNREAD} AND m.channel LIKE 'order:%'))`).bind(me),
  db.prepare(`SELECT ${MSG_COLS}, (SELECT COUNT(*) FROM chat_media cm WHERE cm.message_id = m.id) AS photo_count FROM ${MSG_FROM} WHERE m.id IN (SELECT last_id FROM (${LAST_ALL}) UNION SELECT last_id FROM (${LAST_SALES}))`),
];
export function overviewFrom(user, [chLastRes, lastRes, unreadRes, mineRes, orderRes, msgRes]) {
  const me = user.id;
  const unread = new Map(unreadRes.results.map(r => [r.channel, r]));
  const involvedCh = new Set(mineRes.results.map(r => r.channel));
  const lastIds = new Map([...chLastRes.results, ...lastRes.results].map(r => [r.channel, r.last_id]));
  const orders = new Map(orderRes.results.map(o => [o.id, o]));
  const orderCh = [...new Set([...lastIds.keys(), ...unread.keys()])].filter(c => c.startsWith('order:')).filter(c => orders.has(Number(c.slice(6))));
  const lastRows = new Map(msgRes.results.map(r => [r.channel, { id: r.id, byId: r.user_id, by: r.user_name, at: iso(r.created_at), body: r.body.slice(0, 140), photos: r.photo_count }]));
  const counts = ch => { const u = unread.get(ch); return { unread: u ? u.n : 0, mentions: u ? u.mentions : 0 }; };
  const channels = CHANNELS.map(ch => ({ ch, name: CHANNEL_NAMES[ch], last: lastRows.get(ch) || null, ...counts(ch) }));
  const threads = orderCh.map(ch => {
    const o = orders.get(Number(ch.slice(6)));
    const involved = o.assignee_id === me || involvedCh.has(ch) || (unread.get(ch)?.mentions > 0);
    const c = counts(ch);
    return { ch, orderId: o.id, number: o.number, status: o.status, date: o.date, involved, last: lastRows.get(ch) || null, unread: c.unread, mentions: c.mentions };
  }).sort((a, b) => (b.last?.id || 0) - (a.last?.id || 0)).slice(0, 60);
  const total = channels.reduce((s, c) => s + c.unread, 0) + threads.reduce((s, t) => s + t.unread, 0);
  const mentions = channels.reduce((s, c) => s + c.mentions, 0) + threads.reduce((s, t) => s + t.mentions, 0);
  return { channels, threads, unread: total, mentions };
}

// საუბრის ერთი გვერდი ერთ batch-ში: დრო, ვინ სადამდე წაიკითხა, შეტყობინებები, მათი ფოტოები/მოხსენიებები/გულები და გაყიდვა.
//   before — ძველი შეტყობინებები (ზემოთ გადახვევისას); after — ახალი (ყოველ რამდენიმე წამში);
//   since (სერვერის დრო, წინა პასუხის now) — after-თან ერთად აბრუნებს ამ დროის შემდეგ შეცვლილ/წაშლილ ძველ შეტყობინებებსაც
//   და მათაც, რომლებსაც ფოტო ამ დროის შემდეგ დაემატა (ფოტო ტექსტის მერე იტვირთება) ან გული შეეცვალა
const SINCE_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
const optId = v => { if (v == null || v === '') return null; const n = Number(v); if (!Number.isInteger(n) || n < 0) throw new HttpError(400, 'არასწორი მოთხოვნა.'); return n; };
export function pageQuery(q) {
  const s = q.get('since');
  return { info: parseChannel(q.get('ch')), before: optId(q.get('before')), after: optId(q.get('after')), since: s && SINCE_RE.test(s) ? s : null };
}
export function pageStmts(db, { info, before, after, since }) {
  const newer = after != null, ch = info.ch;
  // ჯერ მხოლოდ id-ები: იგივე სია სჭირდება შეტყობინებებსაც და მათ ფოტოებსაც
  let ids, binds;
  if (newer) {
    ids = `SELECT id FROM (SELECT id FROM chat_messages WHERE channel = ? AND id > ? ORDER BY id LIMIT 200)`; binds = [ch, after];
    if (since) {
      ids += ` UNION SELECT id FROM (SELECT m.id FROM chat_messages m WHERE m.channel = ? AND m.id <= ? AND (m.edited_at >= ? OR m.deleted_at >= ? OR m.id IN (SELECT cm.message_id FROM chat_media cm JOIN media md ON md.id = cm.media_id WHERE md.created_at >= ?) OR m.id IN (SELECT message_id FROM chat_hearts WHERE changed_at >= ?)) LIMIT 200)`;
      binds.push(ch, after, since, since, since, since);
    }
  } else { ids = `SELECT id FROM chat_messages WHERE channel = ? ${before ? 'AND id < ?' : ''} ORDER BY id DESC LIMIT ${PAGE + 1}`; binds = before ? [ch, before] : [ch]; }
  return [
    db.prepare(`SELECT datetime('now') AS t`),
    db.prepare('SELECT r.user_id AS id, r.last_id AS lastId, u.active FROM chat_reads r JOIN users u ON u.id = r.user_id WHERE r.channel = ?').bind(ch),
    db.prepare(`SELECT ${MSG_COLS} FROM ${MSG_FROM} WHERE m.id IN (${ids}) ORDER BY m.id`).bind(...binds),
    ...extraStmts(db, ids, binds),
    ...(info.kind === 'order' ? [db.prepare(ORDER_ROW).bind(info.orderId)] : []),
  ];
}
export function pageFrom(user, { info, after }, [now, reads, msgs, photos, mentions, hearts, orderRes]) {
  const o = orderRes?.results[0];
  if (info.kind === 'order' && !o) throw noSale();
  let rows = msgs.results;
  const more = after == null && rows.length > PAGE;
  if (more) rows = rows.slice(-PAGE);
  // ვინ სადამდე წაიკითხა: ჩემი ადგილი და დანარჩენი აქტიური თანამშრომლების ადგილი („ნახა“)
  const rd = reads.results, read = rd.find(r => r.id === user.id)?.lastId;
  return { ch: info.ch, order: o ? { id: o.id, number: o.number, status: o.status, date: o.date, assigneeId: o.assignee_id } : null,
    messages: addExtras(rows, [photos, mentions, hearts]), more, readId: read || 0, seen: rd.filter(r => r.id !== user.id && r.active).map(({ id, lastId }) => ({ id, lastId })), now: now.results[0].t };
}
