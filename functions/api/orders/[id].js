import { handler, json, readJson, parseId, loadOrders, validateOrder, isUniqueNumberError, duplicateNumber, requireDeleteRight, HttpError, forbidden, forRole } from '../../_lib/db.js';
import { chatCleanupForOrder } from '../../_lib/chat.js';
import { orderEvents, orderNotifDeleteStmt } from '../../_lib/notify.js';
import { runAutomations } from '../../_lib/automations.js';
import { parseExtras, checkOrderRights, checkCourierChange, resolveAssignee, diffOrder, historyStmts, COURIER_FROM, parseDetails, checkWindow, detailSet } from '../../_lib/orders.js';

const notFound = () => new HttpError(404, 'შეკვეთა ვერ მოიძებნა. შესაძლოა უკვე წაშლილია.');
const CUR = `SELECT o.id, o.status, o.assignee_id, au.name AS assignee_name, o.due_at, o.shop, o.due_end, o.paid, o.number, o.created_by, o.delivery, o.address FROM orders o LEFT JOIN users au ON au.id = o.assignee_id WHERE o.id = ?`;
const nextOf = (cur, x) => ({
  status: x.status ?? cur.status,
  assigneeId: x.assigneeId !== undefined ? x.assigneeId : cur.assignee_id,
  dueAt: x.dueAt !== undefined ? x.dueAt : cur.due_at,
  shop: x.shop !== undefined ? x.shop : cur.shop,
});
// შეტყობინებებისთვის: ძველი და ახალი მდგომარეობა
const prevOf = cur => ({ status: cur.status, assigneeId: cur.assignee_id });
const evNext = (id, cur, next, d, number) => ({ id, number: number ?? cur.number, status: next.status, assigneeId: next.assigneeId ?? null, shop: next.shop ?? null,
  delivery: d.delivery !== undefined ? d.delivery : cur.delivery, address: d.address !== undefined ? d.address : cur.address, createdBy: cur.created_by, dueAt: next.dueAt ?? null });
// მიტანის დრო შეიცვალა, ფანჯრის დასასრული კი არ გამოუგზავნიათ → ძველი დასასრული აღარ ერგება, ვასუფთავებთ
function settleWindow(cur, next, d) {
  if (d.dueEnd === undefined && (next.dueAt ?? null) !== (cur.due_at ?? null) && cur.due_end != null) d.dueEnd = null;
  checkWindow(next.dueAt ?? null, d.dueEnd !== undefined ? d.dueEnd : cur.due_end ?? null);
}

export const onRequestGet = handler(async ({ params, env, data }) => {
  const [order] = await loadOrders(env.DB, 'WHERE o.id = ?', [parseId(params.id)], data.user.role);
  if (!order) throw notFound();
  return json({ order });
});

// PUT /api/orders/:id — replace order fields and items (status / assigneeId / dueAt / shop: only the ones present in the body change)
export const onRequestPut = handler(async ({ params, request, env, data }) => {
  const id = parseId(params.id), db = env.DB, user = data.user;
  const body = await readJson(request);
  const o = await validateOrder(db, body), x = parseExtras(body), d = parseDetails(body);
  const cur = await db.prepare(CUR).bind(id).first();
  if (!cur) throw notFound();
  const next = { ...nextOf(cur, x), paid: d.paid };
  checkOrderRights(user, cur, next);
  settleWindow(cur, next, d);
  const ds = detailSet(d);
  const asg = await resolveAssignee(db, next.assigneeId, cur.assignee_id);
  const changes = diffOrder(cur, next, asg?.name ?? null);
  let res;
  try {
    // One batch: items are only re-inserted if the order still exists, so no separate existence check.
    res = await db.batch([
      db.prepare(`UPDATE orders SET number = ?, date = ?, price = ?, note = ?, status = ?, assignee_id = ?, due_at = ?, shop = ?, ${ds.sql ? ds.sql + ', ' : ''}updated_by = ?, updated_at = datetime('now') WHERE id = ?`)
        .bind(o.number, o.date, o.price, o.note, next.status, next.assigneeId ?? null, next.dueAt ?? null, next.shop ?? null, ...ds.binds, user.id, id),
      db.prepare('DELETE FROM order_items WHERE order_id = ?').bind(id),
      ...o.items.map(it => db.prepare('INSERT INTO order_items (order_id, flower_id, flower_name, qty) SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM orders WHERE id = ?)').bind(id, it.flowerId, it.name, it.qty, id)),
      ...historyStmts(db, id, user.id, changes),
    ]);
  } catch (e) {
    if (isUniqueNumberError(e)) throw duplicateNumber(o.number);
    throw e;
  }
  if (!res[0].meta.changes) throw notFound();
  const ev = evNext(id, cur, next, d, o.number);
  await orderEvents(db, user, prevOf(cur), ev);
  await runAutomations(db, user, prevOf(cur), ev);
  const [order] = await loadOrders(db, 'WHERE o.id = ?', [id], user.role);
  if (!order) throw notFound();
  return json({ order });
});

// PATCH /api/orders/:id {status?, assigneeId?, dueAt?, shop?} — დაფაზე სწრაფი ცვლილება. კურიერისთვის: მხოლოდ სტატუსი (მზადაა/გაგზავნილია → გაგზავნილია/ჩაბარებულია)
export const onRequestPatch = handler(async ({ params, request, env, data }) => {
  const id = parseId(params.id), db = env.DB, user = data.user;
  const body = await readJson(request);
  const x = parseExtras(body), d = parseDetails(body);
  if (Object.keys(d).some(k => k !== 'paid')) throw new HttpError(400, 'ამ ველების შესაცვლელად გამოიყენეთ შეკვეთის რედაქტირება.');
  if (!Object.keys(x).length && d.paid === undefined) throw new HttpError(400, 'არაფერია შესაცვლელი.');
  const cur = await db.prepare(CUR).bind(id).first();
  if (!cur || (user.role === 'courier' && !COURIER_FROM.includes(cur.status))) throw notFound(); // კურიერისთვის დანარჩენი შეკვეთები არ არსებობს
  const next = { ...nextOf(cur, x), paid: d.paid };
  if (user.role === 'courier') {
    if (d.paid !== undefined) throw forbidden('კურიერს მხოლოდ სტატუსის შეცვლა შეუძლია.');
    checkCourierChange(cur, null, x);
  } else checkOrderRights(user, cur, next);
  settleWindow(cur, next, d);
  const ds = detailSet(d);
  const asg = await resolveAssignee(db, next.assigneeId, cur.assignee_id);
  const changes = diffOrder(cur, next, asg?.name ?? null);
  if (changes.length || ds.sql) {
    await db.batch([
      db.prepare(`UPDATE orders SET status = ?, assignee_id = ?, due_at = ?, shop = ?, ${ds.sql ? ds.sql + ', ' : ''}updated_by = ?, updated_at = datetime('now') WHERE id = ?`)
        .bind(next.status, next.assigneeId ?? null, next.dueAt ?? null, next.shop ?? null, ...ds.binds, user.id, id),
      ...historyStmts(db, id, user.id, changes),
    ]);
    const ev = evNext(id, cur, next, d);
    await orderEvents(db, user, prevOf(cur), ev);
    await runAutomations(db, user, prevOf(cur), ev);
  }
  // კურიერი შეკვეთას „ჩაბარებულზე“ გადაიყვანს და მერე მის სიაში აღარ ჩანს — პასუხი მაინც უნდა დაბრუნდეს
  const [order] = await loadOrders(db, 'WHERE o.id = ?', [id]);
  if (!order) throw notFound();
  return json({ order: forRole(order, user.role) });
});

// DELETE /api/orders/:id
export const onRequestDelete = handler(async ctx => {
  const { params, env } = ctx;
  const id = parseId(params.id), db = env.DB;
  const row = await db.prepare('SELECT created_by FROM orders WHERE id = ?').bind(id).first();
  if (!row) throw notFound();
  requireDeleteRight(ctx, row.created_by);
  const chatStmts = await chatCleanupForOrder(env, db, id);   // შეკვეთის საუბარი და მისი ფოტოები
  const [, , del] = await db.batch([
    db.prepare('DELETE FROM order_history WHERE order_id = ?').bind(id),
    db.prepare('DELETE FROM order_items WHERE order_id = ?').bind(id),
    db.prepare('DELETE FROM orders WHERE id = ?').bind(id),
    ...chatStmts,
    orderNotifDeleteStmt(db, id),
    db.prepare('DELETE FROM automation_fired WHERE order_id = ?').bind(id),
  ]);
  if (!del.meta.changes) throw notFound();
  return json({ ok: true });
});
