import { handler, json, readJson, HttpError } from '../../../_lib/db.js';
import { openChannel, cleanBody, resolveMentions, withExtras, getMessageRow, PAGE } from '../../../_lib/chat.js';
import { chatEvent } from '../../../_lib/notify.js';

const COLS = `m.id, m.channel, m.user_id, u.name AS user_name, m.body, m.created_at, m.edited_at, m.deleted_at`;
const FROM = `chat_messages m LEFT JOIN users u ON u.id = m.user_id`;
const optId = v => { if (v == null || v === '') return null; const n = Number(v); if (!Number.isInteger(n) || n < 0) throw new HttpError(400, 'არასწორი მოთხოვნა.'); return n; };
const SINCE_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;

// GET /api/chat/messages?ch=&before=&after=&since=
//   before — ძველი შეტყობინებები (ზემოთ გადახვევისას); after — ახალი (ყოველ რამდენიმე წამში);
//   since (სერვერის დრო, წინა პასუხის now) — after-თან ერთად აბრუნებს ამ დროის შემდეგ შეცვლილ/წაშლილ ძველ შეტყობინებებსაც
//   და მათაც, რომლებსაც ფოტო ამ დროის შემდეგ დაემატა (ფოტო ტექსტის მერე იტვირთება) ან გული შეეცვალა
export const onRequestGet = handler(async ({ request, env, data }) => {
  const q = new URL(request.url).searchParams, db = env.DB;
  const info = await openChannel(db, data.user, q.get('ch'));
  const before = optId(q.get('before')), after = optId(q.get('after'));
  const since = q.get('since') && SINCE_RE.test(q.get('since')) ? q.get('since') : null;
  const now = await db.prepare(`SELECT datetime('now') AS t`).first('t');
  let rows, more = false;
  if (after != null) {
    ({ results: rows } = await db.prepare(`SELECT ${COLS} FROM ${FROM} WHERE m.channel = ? AND m.id > ? ORDER BY m.id LIMIT 200`).bind(info.ch, after).all());
    if (since) {
      const { results: changed } = await db.prepare(`SELECT ${COLS} FROM ${FROM} WHERE m.channel = ? AND m.id <= ? AND (m.edited_at >= ? OR m.deleted_at >= ? OR m.id IN (SELECT cm.message_id FROM chat_media cm JOIN media md ON md.id = cm.media_id WHERE md.created_at >= ?) OR m.id IN (SELECT message_id FROM chat_hearts WHERE changed_at >= ?)) LIMIT 200`).bind(info.ch, after, since, since, since, since).all();
      rows = [...changed, ...rows];
    }
  } else {
    const { results } = await db.prepare(`SELECT ${COLS} FROM ${FROM} WHERE m.channel = ? ${before ? 'AND m.id < ?' : ''} ORDER BY m.id DESC LIMIT ?`).bind(...(before ? [info.ch, before, PAGE + 1] : [info.ch, PAGE + 1])).all();
    more = results.length > PAGE;
    rows = results.slice(0, PAGE).reverse();
  }
  // ვინ სადამდე წაიკითხა: ჩემი ადგილი და დანარჩენი აქტიური თანამშრომლების ადგილი („ნახა“)
  const { results: rd } = await db.prepare('SELECT r.user_id AS id, r.last_id AS lastId, u.active FROM chat_reads r JOIN users u ON u.id = r.user_id WHERE r.channel = ?').bind(info.ch).all();
  const read = rd.find(r => r.id === data.user.id)?.lastId, seen = rd.filter(r => r.id !== data.user.id && r.active).map(({ id, lastId }) => ({ id, lastId }));
  const order = info.order ? { id: info.order.id, number: info.order.number, status: info.order.status, date: info.order.date, assigneeId: info.order.assignee_id } : null;
  return json({ ch: info.ch, order, messages: await withExtras(db, rows), more, readId: read || 0, seen, now });
});

// POST /api/chat/messages {ch, body, mentionIds, withPhotos} — ახალი შეტყობინება. ცარიელი ტექსტი მხოლოდ ფოტოსთან ერთად (withPhotos).
export const onRequestPost = handler(async ctx => {
  const { request, env, data } = ctx;
  const b = await readJson(request), db = env.DB, user = data.user;
  const info = await openChannel(db, user, b.ch);
  const body = cleanBody(b.body);
  if (!body && !b.withPhotos) throw new HttpError(400, 'შეტყობინება ცარიელია.');
  const mentions = await resolveMentions(db, user, info, b.mentionIds);
  const r = await db.prepare('INSERT INTO chat_messages (channel, user_id, body) VALUES (?, ?, ?)').bind(info.ch, user.id, body).run();
  const id = r.meta.last_row_id;
  const stmts = mentions.map(uid => db.prepare('INSERT OR IGNORE INTO chat_mentions (message_id, user_id) VALUES (?, ?)').bind(id, uid));
  // ჩემი შეტყობინება ჩემთვის წაკითხულია
  stmts.push(db.prepare(`INSERT INTO chat_reads (user_id, channel, last_id) VALUES (?, ?, ?) ON CONFLICT(user_id, channel) DO UPDATE SET last_id = MAX(chat_reads.last_id, excluded.last_id)`).bind(user.id, info.ch, id));
  await db.batch(stmts);
  await chatEvent(ctx, info, id, mentions, body);
  const [msg] = await withExtras(db, [await getMessageRow(db, id)]);
  return json({ message: msg }, 201);
});
