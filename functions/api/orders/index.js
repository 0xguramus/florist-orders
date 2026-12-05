import { handler, json, readJson, loadOrders, validateOrder, isUniqueNumberError, duplicateNumber, stamp } from '../../_lib/db.js';
import { parseExtras, checkOrderRights, resolveAssignee, diffOrder, historyStmts } from '../../_lib/orders.js';

// GET /api/orders — all orders with their items (couriers: only ready/shipped)
export const onRequestGet = handler(async ({ env, data }) => json({ orders: await loadOrders(env.DB, '', [], data.user.role) }));

// POST /api/orders — create (status defaults to „ახალი“)
export const onRequestPost = handler(async ({ request, env, data }) => {
  const body = await readJson(request), db = env.DB, user = data.user;
  const o = await validateOrder(db, body), x = parseExtras(body);
  const status = x.status ?? 'new', assigneeId = x.assigneeId ?? null, dueAt = x.dueAt ?? null, shop = x.shop ?? null;
  checkOrderRights(user, null, { status, assigneeId });
  const asg = await resolveAssignee(db, assigneeId);
  const changes = diffOrder(null, { status, assigneeId }, asg?.name ?? null);
  let ins;
  try {
    // One batch = one transaction: if the number is taken, nothing is written.
    [ins] = await db.batch([
      db.prepare('INSERT INTO orders (number, date, price, note, status, assignee_id, due_at, shop, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id').bind(o.number, o.date, o.price, o.note, status, assigneeId, dueAt, shop, user.id),
      ...o.items.map(it => db.prepare('INSERT INTO order_items (order_id, flower_id, flower_name, qty) VALUES ((SELECT MAX(id) FROM orders), ?, ?, ?)')
        .bind(it.flowerId, it.name, it.qty)),
      ...historyStmts(db, null, user.id, changes),
    ]);
  } catch (e) {
    if (isUniqueNumberError(e)) throw duplicateNumber(o.number);
    throw e;
  }
  // Answer from the validated data: no extra read round trips.
  const { number, date, price, note, items } = o;
  return json({ order: { id: ins.results[0].id, number, date, price, note, items, status, assigneeId, assigneeName: asg?.name ?? null, dueAt, shop, ...stamp(user, true) } }, 201);
});
