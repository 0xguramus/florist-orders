// გუნდის ჩატი: არხები ('all' — ყველა, 'mono' / 'friends' — მაღაზიის გუნდი) და შეკვეთის საუბრები ('order:<id>').
// რეალურ დროში მუშაობა: ბრაუზერი ყოველ რამდენიმე წამში ეკითხება ახალ შეტყობინებებს (D1, დამატებითი სერვისის გარეშე).
import { HttpError, forbidden } from './db.js';
import { removeMediaRows } from './media.js';

export const MAX_BODY = 2000;
export const MAX_MSG_PHOTOS = 4;
export const PAGE = 50;
export const UNREAD_DAYS = 30;   // წაუკითხავად მხოლოდ ბოლო 30 დღის შეტყობინებები ითვლება
export const CHANNELS = ['all', 'mono', 'friends'];
export const CHANNEL_NAMES = { all: 'მთელი გუნდი', mono: 'Mono Flowers', friends: 'Friends Flower Shop' };

const iso = v => v ? String(v).replace(' ', 'T') + 'Z' : null;
const isMgr = u => u.role === 'owner' || u.role === 'manager';
const COURIER_STATUSES = ['ready', 'shipped'];

export const notFoundMsg = () => new HttpError(404, 'შეტყობინება ვერ მოიძებნა. შესაძლოა უკვე წაშლილია.');

// 'order:12' → { kind: 'order', orderId: 12 }; არასწორი სახელი → 400
export function parseChannel(v) {
  const ch = String(v ?? '').trim();
  if (CHANNELS.includes(ch)) return { ch, kind: 'channel' };
  const m = /^order:([1-9]\d{0,9})$/.exec(ch);
  if (m) return { ch, kind: 'order', orderId: Number(m[1]) };
  throw new HttpError(400, 'საუბარი ვერ მოიძებნა.');
}

// ვის შეუძლია არხის/საუბრის ნახვა (order — შეკვეთის მწკრივი { status, shop } ან null)
export function userSees(user, info, order) {
  if (info.kind === 'channel') {
    if (info.ch === 'all' || isMgr(user)) return true;
    return user.shop === 'both' || user.shop === info.ch;
  }
  if (!order) return false;
  return user.role !== 'courier' || COURIER_STATUSES.includes(order.status);
}

const ORDER_ROW = `SELECT o.id, o.number, o.status, o.shop, o.assignee_id, o.date FROM orders o WHERE o.id = ?`;

// ამოწმებს წვდომას და აბრუნებს { ch, kind, orderId?, order? }
export async function openChannel(db, user, chRaw) {
  const info = parseChannel(chRaw);
  if (info.kind === 'order') {
    info.order = await db.prepare(ORDER_ROW).bind(info.orderId).first();
    if (!info.order) throw new HttpError(404, 'შეკვეთა ვერ მოიძებნა. შესაძლოა უკვე წაშლილია.');
  }
  if (!userSees(user, info, info.order)) throw forbidden('ამ საუბრის ნახვის უფლება არ გაქვთ.');
  return info;
}

export function cleanBody(v) {
  const s = String(v ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
  if (s.length > MAX_BODY) throw new HttpError(400, `შეტყობინება ძალიან გრძელია (მაქსიმუმ ${MAX_BODY} სიმბოლო).`);
  return s;
}

// მოხსენიებები: მხოლოდ აქტიური თანამშრომლები, ვისაც ეს საუბარი ჩანს (საკუთარი თავი არ ითვლება)
export async function resolveMentions(db, user, info, ids) {
  if (!Array.isArray(ids) || !ids.length) return [];
  const want = [...new Set(ids.map(Number).filter(n => Number.isInteger(n) && n > 0 && n !== user.id))].slice(0, 20);
  if (!want.length) return [];
  const { results } = await db.prepare(`SELECT id, role, shop FROM users WHERE active = 1 AND id IN (${want.map(() => '?').join(',')})`).bind(...want).all();
  return results.filter(u => userSees(u, info, info.order)).map(u => u.id);
}

const MSG_COLS = `m.id, m.channel, m.user_id, u.name AS user_name, m.body, m.created_at, m.edited_at, m.deleted_at`;
const MSG_FROM = `chat_messages m LEFT JOIN users u ON u.id = m.user_id`;

export async function getMessageRow(db, id) {
  const row = await db.prepare(`SELECT ${MSG_COLS} FROM ${MSG_FROM} WHERE m.id = ?`).bind(id).first();
  if (!row) throw notFoundMsg();
  return row;
}

// შეტყობინებებს ფოტოებსა და მოხსენიებებს უმატებს (ერთი batch)
export async function withExtras(db, rows) {
  if (!rows.length) return [];
  const ids = rows.map(r => r.id), ph = ids.map(() => '?').join(',');
  const [p, mm] = await db.batch([
    db.prepare(`SELECT cm.message_id, md.id, md.width, md.height FROM chat_media cm JOIN media md ON md.id = cm.media_id WHERE cm.message_id IN (${ph}) ORDER BY cm.id`).bind(...ids),
    db.prepare(`SELECT message_id, user_id FROM chat_mentions WHERE message_id IN (${ph})`).bind(...ids),
  ]);
  const photos = new Map(), mentions = new Map();
  for (const r of p.results) (photos.get(r.message_id) || photos.set(r.message_id, []).get(r.message_id)).push({ id: r.id, w: r.width, h: r.height });
  for (const r of mm.results) (mentions.get(r.message_id) || mentions.set(r.message_id, []).get(r.message_id)).push(r.user_id);
  return rows.map(r => msgOut(r, photos.get(r.id) || [], mentions.get(r.id) || []));
}

export const msgOut = (r, photos = [], mentions = []) => r.deleted_at
  ? { id: r.id, ch: r.channel, byId: r.user_id, by: r.user_name, at: iso(r.created_at), deleted: true, body: '', photos: [], mentions: [] }
  : { id: r.id, ch: r.channel, byId: r.user_id, by: r.user_name, at: iso(r.created_at), editedAt: iso(r.edited_at), body: r.body, photos, mentions };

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
// შეკვეთის საუბარი წაუკითხავად მხოლოდ მაშინ ითვლება, თუ მასში ჩართული ვარ: შემსრულებელი ვარ, დავწერე ან მომიხსენიეს.
export async function chatOverview(db, user) {
  const me = user.id;
  const recentCut = `datetime('now', '-${UNREAD_DAYS} days')`;
  const [chLastRes, lastRes, unreadRes, mineRes] = await db.batch([
    db.prepare(`SELECT channel, MAX(id) AS last_id FROM chat_messages WHERE deleted_at IS NULL AND channel IN ('all','mono','friends') GROUP BY channel`),
    db.prepare(`SELECT channel, MAX(id) AS last_id FROM chat_messages WHERE deleted_at IS NULL AND channel LIKE 'order:%' GROUP BY channel ORDER BY last_id DESC LIMIT 60`),
    db.prepare(`SELECT m.channel, COUNT(*) AS n, COUNT(mm.user_id) AS mentions FROM chat_messages m
      LEFT JOIN chat_reads r ON r.user_id = ?1 AND r.channel = m.channel
      LEFT JOIN chat_mentions mm ON mm.message_id = m.id AND mm.user_id = ?1
      WHERE m.deleted_at IS NULL AND (m.user_id IS NULL OR m.user_id != ?1) AND m.id > COALESCE(r.last_id, 0) AND m.created_at > ${recentCut}
      GROUP BY m.channel`).bind(me),
    db.prepare(`SELECT DISTINCT channel FROM chat_messages WHERE user_id = ?1 AND channel LIKE 'order:%'
      UNION SELECT DISTINCT m.channel FROM chat_mentions mm JOIN chat_messages m ON m.id = mm.message_id WHERE mm.user_id = ?1 AND m.channel LIKE 'order:%'`).bind(me),
  ]);
  const unread = new Map(unreadRes.results.map(r => [r.channel, r]));
  const involvedCh = new Set(mineRes.results.map(r => r.channel));
  const lastIds = new Map([...chLastRes.results, ...lastRes.results].map(r => [r.channel, r.last_id]));

  // საჭირო შეკვეთები: ბოლო საუბრები + წაუკითხავიანი საუბრები
  const orderIds = [...new Set([...lastIds.keys(), ...unread.keys()].map(c => /^order:(\d+)$/.exec(c)).filter(Boolean).map(m => Number(m[1])))];
  const orders = new Map();
  for (let i = 0; i < orderIds.length; i += 80) {
    const part = orderIds.slice(i, i + 80);
    const { results } = await db.prepare(`SELECT id, number, status, shop, assignee_id, date FROM orders WHERE id IN (${part.map(() => '?').join(',')})`).bind(...part).all();
    for (const o of results) orders.set(o.id, o);
  }
  const visibleCh = [];
  for (const ch of CHANNELS) if (userSees(user, { ch, kind: 'channel' })) visibleCh.push(ch);
  const orderCh = [...new Set([...lastIds.keys(), ...unread.keys()])].filter(c => c.startsWith('order:')).filter(c => {
    const o = orders.get(Number(c.slice(6)));
    return o && userSees(user, { kind: 'order' }, o);
  });

  const ids = [...visibleCh, ...orderCh].map(c => lastIds.get(c)).filter(Boolean);
  const lastRows = new Map();
  if (ids.length) {
    const { results } = await db.prepare(`SELECT ${MSG_COLS}, (SELECT COUNT(*) FROM chat_media cm WHERE cm.message_id = m.id) AS photo_count FROM ${MSG_FROM} WHERE m.id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all();
    for (const r of results) lastRows.set(r.channel, { id: r.id, byId: r.user_id, by: r.user_name, at: iso(r.created_at), body: r.body.slice(0, 140), photos: r.photo_count });
  }
  const counts = ch => { const u = unread.get(ch); return { unread: u ? u.n : 0, mentions: u ? u.mentions : 0 }; };
  const channels = visibleCh.map(ch => ({ ch, name: CHANNEL_NAMES[ch], last: lastRows.get(ch) || null, ...counts(ch) }));
  const threads = orderCh.map(ch => {
    const o = orders.get(Number(ch.slice(6)));
    const involved = o.assignee_id === me || involvedCh.has(ch) || (unread.get(ch)?.mentions > 0);
    const c = counts(ch);
    return { ch, orderId: o.id, number: o.number, status: o.status, shop: o.shop, date: o.date, involved, last: lastRows.get(ch) || null, unread: involved ? c.unread : 0, mentions: c.mentions };
  }).sort((a, b) => (b.last?.id || 0) - (a.last?.id || 0)).slice(0, 60);
  const total = channels.reduce((s, c) => s + c.unread, 0) + threads.reduce((s, t) => s + t.unread, 0);
  const mentions = channels.reduce((s, c) => s + c.mentions, 0) + threads.reduce((s, t) => s + t.mentions, 0);
  return { channels, threads, unread: total, mentions };
}
