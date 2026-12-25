// შეტყობინებები: ზარი სათაურში და ტელეფონი (push.js). ყველა თანამშრომელი ყველა ამბავს იგებს, საკუთარი ქმედების გარდა:
// გაყიდვები, ჩამოწერები, ცვლები, დავალებები, კომენტარები, ჩატი, შესრულებული ჩეკლისტი, ახალი ფოტო საცავში.
// გამონაკლისი: მხოლოდ მფლობელის ჩეკლისტი ფლორისტს არ ეცნობება, ქულების ამბავი კი მხოლოდ იმ ფლორისტს და მფლობელს მიდის (audience). კლიენტის სახელი, ტელეფონი და მისამართი ტექსტში არ იწერება,
// რადგან ტელეფონის დაბლოკილ ეკრანზეც ჩანს.
// ყოველთვის სერვერზე იქმნება. ვინ გააკეთა — actor_id; ზარში სახელი ტექსტის ქვეშ ჩანს, ტელეფონზე — ტექსტის წინ (ქართული ბრუნვის გარეშე).
// link: 'order:12' | 'task:5' | 'chat:<არხი>@<შეტყობინების id>' | 'shift:<თარიღი>' | 'checklist:<id>' | 'view:<ხედი>' — ბრაუზერი მისით ხსნის შესაბამის ადგილს.
import { CHANNEL_NAMES } from './chat.js';
import { STATUS_KA } from './orders.js';
import { ROLES } from './perm.js';
import { sendPush } from './push.js';

export const NOTIF_PAGE = 30;
export const KEEP_READ_DAYS = 60;    // წაკითხული შეტყობინებები 60 დღის მერე იშლება
export const KEEP_ANY_DAYS = 120;    // ნებისმიერი — 120 დღის მერე
export const MERGE_MIN = 10;         // რამდენიმე ფოტო ზედიზედ — ერთი შეტყობინება

const snippet = (s, n = 140) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
const MONTHS = ['იან', 'თებ', 'მარ', 'აპრ', 'მაი', 'ივნ', 'ივლ', 'აგვ', 'სექ', 'ოქტ', 'ნოე', 'დეკ'];
const MONTHS_FULL = ['იანვარი', 'თებერვალი', 'მარტი', 'აპრილი', 'მაისი', 'ივნისი', 'ივლისი', 'აგვისტო', 'სექტემბერი', 'ოქტომბერი', 'ნოემბერი', 'დეკემბერი'];
const WEEKDAYS = ['კვირა', 'ორშაბათი', 'სამშაბათი', 'ოთხშაბათი', 'ხუთშაბათი', 'პარასკევი', 'შაბათი'];
const day = d => `${Number(d.slice(8, 10))} ${MONTHS[Number(d.slice(5, 7)) - 1]}`;
const dayW = d => `${WEEKDAYS[new Date(d + 'T00:00:00Z').getUTCDay()]}, ${day(d)}`;
const money = v => v == null ? '' : `${Number(v).toFixed(2).replace(/\.00$/, '')} ₾`;
const items = l => (l || []).slice(0, 3).map(i => `${i.qty} × ${i.name}`).join(', ') + ((l || []).length > 3 ? ` და კიდევ ${l.length - 3}` : '');
const join = (...a) => a.filter(Boolean).join(' · ');

// ყველა აქტიურ თანამშრომელს მომქმედის გარდა. n — { kind, title, body?, link }
//   personal: { [userId]: { kind?, title? } } — ვისაც პირადად ეხება, თავის სათაურს ხედავს
//   pushTitle: ტელეფონზე ამ სათაურით მიდის და ტექსტს სახელი წინ აღარ ეწერება (ჩატი: სათაურში უკვე გამგზავნია)
//   audience: (user) => bool — უფლების საზღვარი; merge: იგივე კაცის იგივე ამბავი MERGE_MIN წუთში და ჯერ წაუკითხავი აღარ მეორდება
// შეცდომა მთავარ ქმედებას არ აფუჭებს (გაყიდვა/დავალება უკვე შენახულია).
// ფონზე მუშაობს (waitUntil): ჩაწერის პასუხი შეტყობინებების შექმნასა და გაგზავნას არ ელოდება.
export function broadcast(ctx, n) {
  const job = tell(ctx, n);
  if (ctx.waitUntil) { ctx.waitUntil(job); return Promise.resolve(); }
  return job;
}
async function tell(ctx, n) {
  try {
    const db = ctx.env.DB, actor = ctx.data.user;
    const { results } = await db.prepare(`SELECT id, role FROM users WHERE active = 1 AND id != ?`).bind(actor.id).all();
    let to = results.filter(u => ROLES.includes(u.role) && (!n.audience || n.audience(u)));
    if (n.merge && to.length) {
      const had = await db.prepare(`SELECT DISTINCT user_id FROM notifications WHERE kind = ? AND link = ? AND actor_id = ? AND read_at IS NULL AND created_at > datetime('now', '-${MERGE_MIN} minutes')`).bind(n.kind, n.link, actor.id).all();
      const skip = new Set(had.results.map(r => r.user_id));
      to = to.filter(u => !skip.has(u.id));
    }
    if (!to.length) return;
    const body = snippet(n.body);
    const msgs = to.map(u => { const p = n.personal?.[u.id] || {}; return { userId: u.id, kind: p.kind || n.kind, title: snippet(p.title || n.title, 160), body, link: n.link }; });
    const ins = await db.batch([
      ...msgs.map(m => db.prepare('INSERT INTO notifications (user_id, kind, title, body, link, actor_id) VALUES (?, ?, ?, ?, ?, ?) RETURNING id').bind(m.userId, m.kind, m.title, m.body, m.link, actor.id)),
      db.prepare('SELECT user_id, COUNT(*) AS n FROM notifications WHERE read_at IS NULL GROUP BY user_id'),
    ]);
    const unread = new Map(ins.at(-1).results.map(r => [r.user_id, r.n]));
    msgs.forEach((m, i) => { m.id = ins[i].results[0].id; m.unread = unread.get(m.userId) ?? 1; if (n.pushTitle) m.title = snippet(n.pushTitle, 160); else m.body = body ? `${actor.name}: ${body}` : actor.name; });
    await sendPush(ctx.env, new URL(ctx.request.url).origin, msgs).catch(e => console.error('push failed', e));
  } catch (e) { console.error('notify failed', e); }
}
const personal = (...pairs) => Object.fromEntries(pairs.filter(p => p && p[0] != null));

/* ---------- გაყიდვები ---------- */
// prev/next — loadOrders-ის ობიექტები (ახალზე prev = null). ერთ შენახვაზე ერთი შეტყობინება.
const saleNo = o => o.number != null ? ` №${o.number}` : '';
const saleBody = o => join(items(o.items), money(o.price));
const SALE_FIELDS = ['number', 'date', 'price', 'note', 'dueAt', 'dueEnd', 'delivery', 'customerName', 'customerPhone', 'recipientName', 'recipientPhone', 'address', 'cardText'];
const sameItems = (a, b) => JSON.stringify(a.items.map(i => [i.name, i.qty])) === JSON.stringify(b.items.map(i => [i.name, i.qty]));
export async function orderEvents(ctx, prev, next) {
  const no = saleNo(next), link = `order:${next.id}`;
  const mine = next.assigneeId != null && next.assigneeId !== (prev?.assigneeId ?? null) ? [next.assigneeId, { kind: 'order_assigned', title: `გაყიდვა${no} თქვენ მოგენიჭათ` }] : null;
  let kind, title, body = saleBody(next);
  if (!prev) { kind = 'order_new'; title = `ახალი გაყიდვა${no}`; if (next.status !== 'delivered') body = join(STATUS_KA[next.status], next.date ? day(next.date) : '', body); }
  else if (STATUS_KA[prev.status] !== STATUS_KA[next.status]) { kind = 'order_status'; title = no ? `გაყიდვა${no}: ${STATUS_KA[next.status]}` : `გაყიდვის სტატუსი: ${STATUS_KA[next.status]}`; }
  else if (SALE_FIELDS.some(k => (prev[k] ?? null) !== (next[k] ?? null)) || !sameItems(prev, next)) {
    kind = 'order_edit'; title = `გაყიდვა${no} შეიცვალა`;
    if ((prev.price ?? null) !== (next.price ?? null)) body = join(items(next.items), `ფასი: ${money(prev.price) || '—'} → ${money(next.price) || '—'}`);
  } else if ((prev.paid ?? null) !== (next.paid ?? null)) { kind = 'order_edit'; title = `გაყიდვა${no}: ${next.paid ? 'გადახდილია' : next.paid === false ? 'გადასახდელია' : 'გადახდის ნიშანი მოიხსნა'}`; }
  else if ((prev.assigneeId ?? null) !== (next.assigneeId ?? null)) { kind = 'order_edit'; title = `გაყიდვა${no}: შემსრულებელი შეიცვალა`; body = join(next.assigneeName || 'არავინ', body); }
  else return;
  await broadcast(ctx, { kind, title, body, link, personal: personal(mine) });
}
export const orderDeleted = (ctx, o) => broadcast(ctx, { kind: 'order_deleted', title: `გაყიდვა${saleNo(o)} წაიშალა`, body: join(o.date ? day(o.date) : '', saleBody(o)), link: 'view:orders' });

/* ---------- ჩამოწერები ---------- */
const WO_REASON = { dried: 'გამხმარი', damaged: 'დაზიანებული', other: 'სხვა მიზეზი' };
const WO = { new: 'ახალი ჩამოწერა', edit: 'ჩამოწერა შეიცვალა', deleted: 'ჩამოწერა წაიშალა' };
export const writeoffEvent = (ctx, what, w) => broadcast(ctx, { kind: 'writeoff', title: WO[what], body: join(items(w.items), WO_REASON[w.reason]), link: 'view:writeoff' });

/* ---------- დავალებები ---------- */
// prev — ძველი მდგომარეობა (ახალზე null), next — { id, title, assigneeId, status, createdBy, … }; edited: სხვა ველიც შეიცვალა
export async function taskEvents(ctx, prev, next, edited = false) {
  const link = `task:${next.id}`, body = next.title;
  const assigned = (next.assigneeId ?? null) !== (prev?.assigneeId ?? null);
  const mine = assigned && next.assigneeId != null ? [next.assigneeId, { kind: 'task_assigned', title: 'ახალი დავალება მოგენიჭათ' }] : null;
  let who = null;
  if (assigned && next.assigneeId != null) who = await ctx.env.DB.prepare('SELECT name FROM users WHERE id = ?').bind(next.assigneeId).first('name').catch(() => null);
  if (!prev) return broadcast(ctx, { kind: 'task_new', title: who ? `ახალი დავალება: ${who}` : 'ახალი დავალება', body, link, personal: personal(mine) });
  if (prev.status !== next.status) {
    const done = next.status === 'done', title = done ? 'დავალება შესრულდა' : next.status === 'doing' ? 'დავალება მუშავდება' : 'დავალება ისევ გასაკეთებელია';
    return broadcast(ctx, { kind: done ? 'task_done' : 'task_status', title, body, link, personal: personal(done ? [next.createdBy, { title: 'თქვენი დავალება შესრულდა' }] : null) });
  }
  if (assigned) return broadcast(ctx, { kind: 'task_edit', title: who ? `დავალების შემსრულებელი: ${who}` : 'დავალებას შემსრულებელი აღარ ჰყავს', body, link, personal: personal(mine) });
  if (edited) return broadcast(ctx, { kind: 'task_edit', title: 'დავალება შეიცვალა', body, link });
}
export const taskDeleted = (ctx, title) => broadcast(ctx, { kind: 'task_deleted', title: 'დავალება წაიშალა', body: title, link: 'view:tasks' });
export const taskCommentEvent = (ctx, task, text) => broadcast(ctx, { kind: 'task_comment', title: `ახალი კომენტარი: „${snippet(task.title, 60)}“`, body: text || '📷 ფოტო', link: `task:${task.id}` });
export const taskPhotoEvent = (ctx, task) => broadcast(ctx, { kind: 'task_photo', title: 'დავალებას ფოტო დაემატა', body: task.title, link: `task:${task.id}`, merge: true });

/* ---------- ჩატი ---------- */
export const chatLink = (ch, msgId) => `chat:${ch}@${msgId}`;
// ტელეფონზე ისე ჩანს, როგორც ჩვეულებრივი მესიჯი: სათაურში გამგზავნი, ქვემოთ მხოლოდ მისი ტექსტი. გაყიდვის საუბარში სათაურს გაყიდვაც ემატება
// (ნომრის გარეშე — თარიღით, როგორც აპში). ზარში სათაური ძველებურად ამბავს ასახელებს, სახელი კი ტექსტის ქვეშ წერია.
export function chatEvent(ctx, info, msgId, mentionIds, body) {
  const sale = info.kind === 'order', o = info.order, name = ctx.data.user.name;
  const where = sale ? (o.number != null ? `გაყიდვა${saleNo(o)}` : `გაყიდვა, ${day(o.date)}`) : CHANNEL_NAMES[info.ch];
  return broadcast(ctx, { kind: 'chat', title: `ჩატი: ${where}`, body: body || '📷 ფოტო', link: chatLink(info.ch, msgId), pushTitle: sale ? `${name} · ${where}` : name,
    personal: personal(...mentionIds.map(id => [id, { kind: 'mention', title: `მოგიხსენიეს: ${where}` }])) });
}
// გული: მხოლოდ შეტყობინების ავტორს. ტექსტი ბრჭყალებშია, რადგან ტელეფონზე წინ გულის დამდების სახელი ეწერება
export const heartEvent = (ctx, info, row) => broadcast(ctx, { kind: 'heart', title: '❤️ თქვენს შეტყობინებას', body: row.body ? `„${snippet(row.body, 120)}“` : '📷 ფოტო', link: chatLink(info.ch, row.id), audience: u => u.id === row.user_id });
// მოხსნილი გულის ჯერ წაუკითხავი ამბავი ზარიდანაც ქრება
export const heartOffStmt = (db, ch, msgId, actorId) => db.prepare(`DELETE FROM notifications WHERE link = ? AND kind = 'heart' AND actor_id = ? AND read_at IS NULL`).bind(chatLink(ch, msgId), actorId);
// ტექსტის განახლება შეტყობინების რედაქტირებისას / წაშლა შეტყობინების წაშლისას / წაკითხულად მონიშვნა საუბრის გახსნისას
export const chatUpdateStmt = (db, ch, msgId, body) => db.prepare(`UPDATE notifications SET body = ? WHERE link = ? AND kind != 'heart'`).bind(snippet(body || '📷 ფოტო'), chatLink(ch, msgId));
export const chatDeleteStmt = (db, ch, msgId) => db.prepare(`DELETE FROM notifications WHERE link = ?`).bind(chatLink(ch, msgId));
export const chatReadStmt = (db, userId, ch, lastId) => db.prepare(`UPDATE notifications SET read_at = datetime('now') WHERE user_id = ?1 AND read_at IS NULL AND substr(link, 1, ?2) = ?3 AND CAST(substr(link, ?2 + 1) AS INTEGER) <= ?4`)
  .bind(userId, `chat:${ch}@`.length, `chat:${ch}@`, lastId);

/* ---------- ცვლები ---------- */
// what: 'new' | 'edit' | 'deleted'; s — shiftOut; prev — რედაქტირებისას ძველი
const SHIFT = { new: ['ახალი ცვლა', 'თქვენი ახალი ცვლა'], edit: ['ცვლა შეიცვალა', 'თქვენი ცვლა შეიცვალა'], deleted: ['ცვლა წაიშალა', 'თქვენი ცვლა წაიშალა'] };
const hours = s => `${s.start}–${s.end}`;
const own = (ctx, s) => ctx.data.user.id === s.userId;
export async function shiftEvent(ctx, what, s, prev = null) {
  let body = `${dayW(s.date)}, ${hours(s)}`;
  if (what === 'edit') {
    if (prev.userId === s.userId && prev.date === s.date && hours(prev) === hours(s) && prev.note === s.note) return;
    if (prev.date !== s.date || hours(prev) !== hours(s)) body = prev.date === s.date ? `${dayW(s.date)}, ${hours(prev)} → ${hours(s)}` : `${day(prev.date)}, ${hours(prev)} → ${dayW(s.date)}, ${hours(s)}`;
    if (prev.userId !== s.userId) body = `${prev.name} → ${s.name}, ${dayW(s.date)}, ${hours(s)}`;
  }
  const [all, mine] = SHIFT[what];
  await broadcast(ctx, { kind: 'shift', title: own(ctx, s) ? all : `${all}: ${s.name}`, body, link: `shift:${s.date}`, personal: personal([s.userId, { title: mine }], prev && prev.userId !== s.userId ? [prev.userId, { title: 'თქვენი ცვლა სხვას გადაეცა' }] : null) });
}
// რამდენიმე ცვლა ერთად (გამეორება, კვირის კოპირება) — ერთი შეტყობინება
export async function shiftsEvent(ctx, created, copied = false) {
  if (!created.length) return;
  if (created.length === 1 && !copied) return shiftEvent(ctx, 'new', created[0]);
  const dates = created.map(s => s.date).sort(), who = new Map(created.map(s => [s.userId, s.name])), n = created.length;
  const range = dates[0] === dates.at(-1) ? day(dates[0]) : `${day(dates[0])} – ${day(dates.at(-1))}`;
  const one = who.size === 1 ? created[0] : null;
  await broadcast(ctx, { kind: 'shift', title: one && !own(ctx, one) ? `${n} ახალი ცვლა: ${one.name}` : `${n} ახალი ცვლა`, body: one ? `${range}, ${hours(one)}` : range, link: `shift:${dates[0]}`,
    personal: personal(...[...who.keys()].map(id => { const k = created.filter(s => s.userId === id).length; return [id, { title: k === 1 ? 'თქვენი ახალი ცვლა' : `თქვენი ${k} ახალი ცვლა` }]; })) });
}

/* ---------- ჩეკლისტი, საცავი ---------- */
export const checklistDone = (ctx, run) => broadcast(ctx, { kind: 'checklist', title: 'ჩეკლისტი შესრულდა', body: `„${run.name}“, ${day(run.date)}`, link: `checklist:${run.id}`, merge: true,
  audience: u => u.role === 'owner' || String(run.roles).split(',').includes(u.role) });
export const mediaEvent = (ctx, item) => broadcast(ctx, { kind: 'media', title: item.kind === 'video' ? 'ახალი ვიდეო საცავში' : 'ახალი ფოტო საცავში', body: item.note || '', link: 'view:media', merge: true });

/* ---------- ქულები ---------- */
// გამონაკლისი წესიდან „ყველას ყველაფერი“: ქულის ამბავს მხოლოდ ის ფლორისტი იგებს, ვისაც ეხება, და მფლობელი. თანხა ტექსტში არ იწერება, რადგან დაბლოკილ ეკრანზე ჩანს.
const POINTS = { void: 'Boss-მა ქულა მოგაკლოთ', back: 'მოხსნილი ქულა დაგიბრუნდათ', shift: 'თქვენი ცვლა დადასტურდა' };
export const pointsMark = (ctx, userId, what, date, text = '') => broadcast(ctx, { kind: 'points', title: POINTS[what], body: join(day(date), text), link: 'view:points', audience: u => u.id === userId });
export const bouquetPhotoEvent = (ctx, name) => broadcast(ctx, { kind: 'points', title: 'თაიგულის ახალი ფოტო', body: name, link: 'view:points', audience: u => u.role === 'owner' });
export const pointsStarted = (ctx, date) => broadcast(ctx, { kind: 'points', title: 'ქულების დათვლა იწყება', body: `${dayW(date)}. წესები ნახეთ აქ`, link: 'view:points' });
export const pointsApproved = (ctx, month) => broadcast(ctx, { kind: 'points', title: `${MONTHS_FULL[Number(month.slice(5)) - 1]}: ბონუსი დამტკიცებულია`, body: 'ნახეთ თქვენი ჯამი', link: 'view:points' });

// გაყიდვის / დავალების წაშლისას მათზე მიბმული შეტყობინებებიც იშლება (გაყიდვის ჩატისაც)
export const orderNotifDeleteStmt = (db, id) => db.prepare(`DELETE FROM notifications WHERE link = ? OR link LIKE ?`).bind(`order:${id}`, `chat:order:${id}@%`);
export const taskNotifDeleteStmt = (db, id) => db.prepare(`DELETE FROM notifications WHERE link = ?`).bind(`task:${id}`);

const iso = v => v ? String(v).replace(' ', 'T') + 'Z' : null;
const ALIVE = `(n.created_at >= datetime('now', '-${KEEP_ANY_DAYS} days') AND (n.read_at IS NULL OR n.created_at >= datetime('now', '-${KEEP_READ_DAYS} days')))`;
export const notifStmts = (db, uid, before = null) => [
  db.prepare(`SELECT n.id, n.kind, n.title, n.body, n.link, n.created_at, n.read_at, a.name AS actor_name FROM notifications n LEFT JOIN users a ON a.id = n.actor_id
    WHERE n.user_id = ? AND (? IS NULL OR n.id < ?) AND ${ALIVE} ORDER BY n.id DESC LIMIT ?`).bind(uid, before, before, NOTIF_PAGE + 1),
  db.prepare(`SELECT COUNT(*) AS n FROM notifications n WHERE n.user_id = ? AND n.read_at IS NULL AND ${ALIVE}`).bind(uid),
];
// ვადაგასულების წაშლა: ერთ კაცზე არაუმეტეს საათში ერთხელ, პასუხს არ აყოვნებს
const cleaned = new Map();
export function notifCleanup(db, uid, now = Date.now()) {
  if (now - (cleaned.get(uid) || 0) < 3600e3) return null;
  cleaned.set(uid, now);
  return db.prepare(`DELETE FROM notifications AS n WHERE n.user_id = ? AND NOT ${ALIVE}`).bind(uid).run().catch(e => { cleaned.delete(uid); console.error('notif cleanup', e); });
}
export const _resetCleanup = () => cleaned.clear();   // ტესტებისთვის
export const notifOut = r => ({ id: r.id, kind: r.kind, title: r.title, body: r.body, link: r.link, actor: r.actor_name ?? null, at: iso(r.created_at), read: r.read_at != null });
