import { handler, json, readJson, loadOrders, validateOrder, isUniqueNumberError, duplicateNumber } from '../../_lib/db.js';
import { orderEvents } from '../../_lib/notify.js';
import { runAutomations } from '../../_lib/automations.js';
import { parseExtras, checkOrderRights, resolveAssignee, diffOrder, historyStmts, parseDetails, checkWindow } from '../../_lib/orders.js';

// GET /api/orders — all orders with their items (couriers: only ready/shipped)
export const onRequestGet = handler(async ({ env, data }) => json({ orders: await loadOrders(env.DB, '', [], data.user.role) }));

// POST /api/orders — create (status defaults to „ახალი“)
export const onRequestPost = handler(async ({ request, env, data }) => {
  const body = await readJson(request), db = env.DB, user = data.user;
  const o = await validateOrder(db, body), x = parseExtras(body), d = parseDetails(body);
  const status = x.status ?? 'new', assigneeId = x.assigneeId ?? null, dueAt = x.dueAt ?? null, shop = x.shop ?? null;
  checkWindow(dueAt, d.dueEnd ?? null);
  checkOrderRights(user, null, { status, assigneeId });
  const asg = await resolveAssignee(db, assigneeId);
  const changes = diffOrder(null, { status, assigneeId }, asg?.name ?? null);
  let ins;
  try {
    // One batch = one transaction: if the number is taken, nothing is written.
    [ins] = await db.batch([
      db.prepare(`INSERT INTO orders (number, date, price, note, status, assignee_id, due_at, shop, created_by,
          customer_name, customer_phone, recipient_name, recipient_phone, delivery, address, due_end, paid, card_text) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`)
        .bind(o.number, o.date, o.price, o.note, status, assigneeId, dueAt, shop, user.id,
          d.customerName ?? '', d.customerPhone ?? '', d.recipientName ?? '', d.recipientPhone ?? '', d.delivery ?? null, d.address ?? '', d.dueEnd ?? null, d.paid == null ? null : d.paid ? 1 : 0, d.cardText ?? ''),
      ...o.items.map(it => db.prepare('INSERT INTO order_items (order_id, flower_id, flower_name, qty) VALUES ((SELECT MAX(id) FROM orders), ?, ?, ?)')
        .bind(it.flowerId, it.name, it.qty)),
      ...historyStmts(db, null, user.id, changes),
    ]);
  } catch (e) {
    if (isUniqueNumberError(e)) throw duplicateNumber(o.number);
    throw e;
  }
  const id = ins.results[0].id;
  const ev = { id, number: o.number, status, assigneeId, shop, delivery: d.delivery ?? null, address: d.address ?? '', createdBy: user.id, dueAt };
  await orderEvents(db, user, null, ev);
  await runAutomations(db, user, null, ev);
  const [order] = await loadOrders(db, 'WHERE o.id = ?', [id], user.role);
  return json({ order }, 201);
});
