import { handler, json, readJson, parseId, loadOrders, validateOrder, isUniqueNumberError, duplicateNumber, requireDeleteRight, HttpError } from '../../_lib/db.js';
import { chatCleanupForOrder } from '../../_lib/chat.js';
import { parseExtras, checkOrderRights, checkCourierChange, resolveAssignee, diffOrder, historyStmts, COURIER_FROM } from '../../_lib/orders.js';

const notFound = () => new HttpError(404, 'შეკვეთა ვერ მოიძებნა. შესაძლოა უკვე წაშლილია.');
const CUR = `SELECT o.id, o.status, o.assignee_id, au.name AS assignee_name, o.due_at, o.shop FROM orders o LEFT JOIN users au ON au.id = o.assignee_id WHERE o.id = ?`;
const nextOf = (cur, x) => ({
  status: x.status ?? cur.status,
  assigneeId: x.assigneeId !== undefined ? x.assigneeId : cur.assignee_id,
  dueAt: x.dueAt !== undefined ? x.dueAt : cur.due_at,
  shop: x.shop !== undefined ? x.shop : cur.shop,
});

export const onRequestGet = handler(async ({ params, env, data }) => {
  const [order] = await loadOrders(env.DB, 'WHERE o.id = ?', [parseId(params.id)], data.user.role);
  if (!order) throw notFound();
  return json({ order });
});

// PUT /api/orders/:id — replace order fields and items (status / assigneeId / dueAt / shop: only the ones present in the body change)
export const onRequestPut = handler(async ({ params, request, env, data }) => {
  const id = parseId(params.id), db = env.DB, user = data.user;
  const body = await readJson(request);
  const o = await validateOrder(db, body), x = parseExtras(body);
  const cur = await db.prepare(CUR).bind(id).first();
  if (!cur) throw notFound();
  const next = nextOf(cur, x);
  checkOrderRights(user, cur, next);
  const asg = await resolveAssignee(db, next.assigneeId, cur.assignee_id);
  const changes = diffOrder(cur, next, asg?.name ?? null);
  let res;
  try {
    // One batch: items are only re-inserted if the order still exists, so no separate existence check.
    res = await db.batch([
      db.prepare(`UPDATE orders SET number = ?, date = ?, price = ?, note = ?, status = ?, assignee_id = ?, due_at = ?, shop = ?, updated_by = ?, updated_at = datetime('now') WHERE id = ?`)
        .bind(o.number, o.date, o.price, o.note, next.status, next.assigneeId ?? null, next.dueAt ?? null, next.shop ?? null, user.id, id),
      db.prepare('DELETE FROM order_items WHERE order_id = ?').bind(id),
      ...o.items.map(it => db.prepare('INSERT INTO order_items (order_id, flower_id, flower_name, qty) SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM orders WHERE id = ?)').bind(id, it.flowerId, it.name, it.qty, id)),
      ...historyStmts(db, id, user.id, changes),
      db.prepare('SELECT o.created_by AS cb, cu.name AS cbn FROM orders o LEFT JOIN users cu ON cu.id = o.created_by WHERE o.id = ?').bind(id), // ავტორი უცვლელია — პასუხში ვაბრუნებთ
    ]);
  } catch (e) {
    if (isUniqueNumberError(e)) throw duplicateNumber(o.number);
    throw e;
  }
  if (!res[0].meta.changes) throw notFound();
  const by = res[res.length - 1].results[0] || {};
  const { number, date, price, note, items } = o;
  return json({ order: { id, number, date, price, note, items, status: next.status, assigneeId: next.assigneeId ?? null, assigneeName: asg?.name ?? null, dueAt: next.dueAt ?? null, shop: next.shop ?? null,
    cb: by.cb ?? null, cbn: by.cbn ?? null, ub: user.id, ubn: user.name } });
});

// PATCH /api/orders/:id {status?, assigneeId?, dueAt?, shop?} — დაფაზე სწრაფი ცვლილება. კურიერისთვის: მხოლოდ სტატუსი (მზადაა/გაგზავნილია → გაგზავნილია/ჩაბარებულია)
export const onRequestPatch = handler(async ({ params, request, env, data }) => {
  const id = parseId(params.id), db = env.DB, user = data.user;
  const x = parseExtras(await readJson(request));
  if (!Object.keys(x).length) throw new HttpError(400, 'არაფერია შესაცვლელი.');
  const cur = await db.prepare(CUR).bind(id).first();
  if (!cur || (user.role === 'courier' && !COURIER_FROM.includes(cur.status))) throw notFound(); // კურიერისთვის დანარჩენი შეკვეთები არ არსებობს
  const next = nextOf(cur, x);
  if (user.role === 'courier') checkCourierChange(cur, null, x); else checkOrderRights(user, cur, next);
  const asg = await resolveAssignee(db, next.assigneeId, cur.assignee_id);
  const changes = diffOrder(cur, next, asg?.name ?? null);
  if (changes.length) {
    await db.batch([
      db.prepare(`UPDATE orders SET status = ?, assignee_id = ?, due_at = ?, shop = ?, updated_by = ?, updated_at = datetime('now') WHERE id = ?`)
        .bind(next.status, next.assigneeId ?? null, next.dueAt ?? null, next.shop ?? null, user.id, id),
      ...historyStmts(db, id, user.id, changes),
    ]);
  }
  const [order] = await loadOrders(db, 'WHERE o.id = ?', [id]);
  if (!order) throw notFound();
  return json({ order });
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
  ]);
  if (!del.meta.changes) throw notFound();
  return json({ ok: true });
});
