import { handler, json, readJson, parseId, loadOrders, validateOrder, isUniqueNumberError, duplicateNumber, requireDeleteRight, HttpError } from '../../_lib/db.js';

const notFound = () => new HttpError(404, 'შეკვეთა ვერ მოიძებნა. შესაძლოა უკვე წაშლილია.');

export const onRequestGet = handler(async ({ params, env }) => {
  const [order] = await loadOrders(env.DB, 'WHERE o.id = ?', [parseId(params.id)]);
  if (!order) throw notFound();
  return json({ order });
});

// PUT /api/orders/:id — replace order fields and items
export const onRequestPut = handler(async ({ params, request, env, data }) => {
  const id = parseId(params.id), db = env.DB;
  const o = await validateOrder(db, await readJson(request));
  let res;
  try {
    // One batch: items are only re-inserted if the order still exists, so no separate existence check.
    res = await db.batch([
      db.prepare(`UPDATE orders SET number = ?, date = ?, price = ?, note = ?, updated_by = ?, updated_at = datetime('now') WHERE id = ?`).bind(o.number, o.date, o.price, o.note, data.user.id, id),
      db.prepare('DELETE FROM order_items WHERE order_id = ?').bind(id),
      ...o.items.map(it => db.prepare('INSERT INTO order_items (order_id, flower_id, flower_name, qty) SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM orders WHERE id = ?)').bind(id, it.flowerId, it.name, it.qty, id)),
      db.prepare('SELECT o.created_by AS cb, cu.name AS cbn FROM orders o LEFT JOIN users cu ON cu.id = o.created_by WHERE o.id = ?').bind(id), // ავტორი უცვლელია — პასუხში ვაბრუნებთ
    ]);
  } catch (e) {
    if (isUniqueNumberError(e)) throw duplicateNumber(o.number);
    throw e;
  }
  if (!res[0].meta.changes) throw notFound();
  const by = res[res.length - 1].results[0] || {};
  const { number, date, price, note, items } = o;
  return json({ order: { id, number, date, price, note, items, cb: by.cb ?? null, cbn: by.cbn ?? null, ub: data.user.id, ubn: data.user.name } });
});

// DELETE /api/orders/:id
export const onRequestDelete = handler(async ctx => {
  const { params, env } = ctx;
  const id = parseId(params.id), db = env.DB;
  const row = await db.prepare('SELECT created_by FROM orders WHERE id = ?').bind(id).first();
  if (!row) throw notFound();
  requireDeleteRight(ctx, row.created_by);
  const [, del] = await db.batch([
    db.prepare('DELETE FROM order_items WHERE order_id = ?').bind(id),
    db.prepare('DELETE FROM orders WHERE id = ?').bind(id),
  ]);
  if (!del.meta.changes) throw notFound();
  return json({ ok: true });
});
