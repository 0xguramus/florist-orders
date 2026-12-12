// შეტყობინებები (ზარი სათაურში). ვინ გააკეთა — actor_id (სახელი ბრაუზერში სათაურის ქვეშ ჩანს, ქართული ბრუნვის გარეშე).
// ვის რა უნდა გაიგოს — შემსრულებლად დანიშვნა, მოხსენიება ჩატში, კომენტარი დავალებაზე,
// შეკვეთის სტატუსის ცვლილება, მისატანი შეკვეთა კურიერებისთვის. ყოველთვის სერვერზე იქმნება, მომქმედს საკუთარი ქმედება არ ეცნობება.
// link: 'order:12' | 'task:5' | 'chat:<არხი>@<შეტყობინების id>' — ბრაუზერი მისით ხსნის შესაბამის ადგილს.
import { CHANNEL_NAMES } from './chat.js';
import { STATUS_KA } from './orders.js';

export const NOTIF_PAGE = 30;
export const KEEP_READ_DAYS = 60;    // წაკითხული შეტყობინებები 60 დღის მერე იშლება
export const KEEP_ANY_DAYS = 120;    // ნებისმიერი — 120 დღის მერე

const snippet = (s, n = 140) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
const orderNo = o => `#${o.number ?? o.id}`;

// items: [{ userId, kind, title, body?, link }] — დუბლიკატები (იგივე ადამიანი + ბმული) ერთად ერთიანდება, მომქმედი გამოირიცხება.
// მხოლოდ აქტიურ თანამშრომლებს. შეცდომა მთავარ ქმედებას არ აფუჭებს (შეკვეთა/დავალება უკვე შენახულია).
export async function notify(db, actorId, items) {
  const seen = new Set(), stmts = [];
  for (const it of items) {
    if (!it || it.userId == null || it.userId === actorId) continue;
    const key = `${it.userId}|${it.link}`;
    if (seen.has(key)) continue;
    seen.add(key);
    stmts.push(db.prepare(`INSERT INTO notifications (user_id, kind, title, body, link, actor_id) SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM users WHERE id = ? AND active = 1)`)
      .bind(it.userId, it.kind, snippet(it.title, 160), snippet(it.body ?? ''), it.link, actorId ?? null, it.userId));
  }
  if (!stmts.length) return;
  try { await db.batch(stmts); }
  catch (e) { console.error('notify failed', e); }
}

// აქტიური კურიერები, ვისაც ამ მაღაზიის შეკვეთები ეხება (მაღაზია არ არის მითითებული → ყველა კურიერი)
async function couriersFor(db, shop) {
  const { results } = await db.prepare(`SELECT id FROM users WHERE active = 1 AND role = 'courier' AND (? IS NULL OR shop = 'both' OR shop = ?)`).bind(shop ?? null, shop ?? null).all();
  return results.map(r => r.id);
}

// შეკვეთის ცვლილება. prev — ძველი მდგომარეობა (ახალ შეკვეთაზე null), next — ახალი { id, number, status, assigneeId, shop, delivery, address, createdBy }
export async function orderEvents(db, actor, prev, next) {
  const items = [], no = orderNo(next), link = `order:${next.id}`;
  const newlyAssigned = next.assigneeId != null && next.assigneeId !== (prev?.assigneeId ?? null) ? next.assigneeId : null;
  if (newlyAssigned) items.push({ userId: newlyAssigned, kind: 'order_assigned', title: `შეკვეთა ${no} თქვენ მოგენიჭათ`, body: next.address || '', link });
  const statusChanged = prev && prev.status !== next.status;
  if (statusChanged) {
    const title = `შეკვეთა ${no}: ${STATUS_KA[next.status] || next.status}`;
    for (const uid of [next.createdBy, prev.assigneeId, next.assigneeId]) if (uid != null && uid !== newlyAssigned) items.push({ userId: uid, kind: 'order_status', title, body: '', link });
  }
  const becameReady = next.status === 'ready' && (!prev || prev.status !== 'ready');
  if (becameReady && next.delivery !== 'pickup') {
    for (const uid of await couriersFor(db, next.shop)) if (uid !== newlyAssigned) items.push({ userId: uid, kind: 'order_ready', title: `შეკვეთა ${no} მზადაა მისატანად`, body: next.address || '', link });
  }
  await notify(db, actor.id, items);
}

// დავალების ცვლილება. prev — ძველი მწკრივი (ახალზე null), next — { id, title, assigneeId, status, createdBy }
export async function taskEvents(db, actor, prev, next) {
  const items = [], link = `task:${next.id}`;
  if (next.assigneeId != null && next.assigneeId !== (prev?.assigneeId ?? null))
    items.push({ userId: next.assigneeId, kind: 'task_assigned', title: 'ახალი დავალება მოგენიჭათ', body: next.title, link });
  if (prev && prev.status !== 'done' && next.status === 'done' && next.createdBy != null)
    items.push({ userId: next.createdBy, kind: 'task_done', title: 'თქვენი დავალება შესრულდა', body: next.title, link });
  await notify(db, actor.id, items);
}

// კომენტარი დავალებაზე → შემსრულებელს და შემქმნელს
export async function taskCommentEvent(db, actor, task, text) {
  const title = `ახალი კომენტარი: „${snippet(task.title, 60)}“`;
  const body = text || '📷 ფოტო';
  await notify(db, actor.id, [task.assignee_id, task.created_by].map(uid => ({ userId: uid, kind: 'task_comment', title, body, link: `task:${task.id}` })));
}

// ჩატში მოხსენიება
export const mentionLink = (ch, msgId) => `chat:${ch}@${msgId}`;
export async function mentionEvents(db, actor, info, msgId, userIds, body) {
  if (!userIds.length) return;
  const where = info.kind === 'order' ? `შეკვეთა ${orderNo(info.order)}` : CHANNEL_NAMES[info.ch];
  const title = `მოგიხსენიეს — ${where}`;
  await notify(db, actor.id, userIds.map(uid => ({ userId: uid, kind: 'mention', title, body: body || '📷 ფოტო', link: mentionLink(info.ch, msgId) })));
}

// მოხსენიების ტექსტის განახლება შეტყობინების რედაქტირებისას / წაშლა შეტყობინების წაშლისას
export const mentionUpdateStmt = (db, ch, msgId, body) => db.prepare(`UPDATE notifications SET body = ? WHERE kind = 'mention' AND link = ?`).bind(snippet(body || '📷 ფოტო'), mentionLink(ch, msgId));
export const mentionDeleteStmt = (db, ch, msgId) => db.prepare(`DELETE FROM notifications WHERE kind = 'mention' AND link = ?`).bind(mentionLink(ch, msgId));

// შეკვეთის / დავალების წაშლისას მათზე მიბმული შეტყობინებებიც იშლება (შეკვეთის ჩატის მოხსენიებებიც)
export const orderNotifDeleteStmt = (db, id) => db.prepare(`DELETE FROM notifications WHERE link = ? OR link LIKE ?`).bind(`order:${id}`, `chat:order:${id}@%`);
export const taskNotifDeleteStmt = (db, id) => db.prepare(`DELETE FROM notifications WHERE link = ?`).bind(`task:${id}`);

const iso = v => v ? String(v).replace(' ', 'T') + 'Z' : null;
export const notifOut = r => ({ id: r.id, kind: r.kind, title: r.title, body: r.body, link: r.link, actor: r.actor_name ?? null, at: iso(r.created_at), read: r.read_at != null });
