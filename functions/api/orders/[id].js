import { handler, json, readJson, parseId, loadOrders, orderStmts, ordersFrom, parseOrder, flowersStmt, nameItems, isUniqueNumberError, duplicateNumber, requireDeleteRight, HttpError } from '../../_lib/db.js';
import { chatCleanupForOrder } from '../../_lib/chat.js';
import { orderEvents, orderDeleted, orderNotifDeleteStmt } from '../../_lib/notify.js';
import { runAutomations, rulesStmt } from '../../_lib/automations.js';
import { tbilisiToday } from '../../_lib/checklists.js';
import { parseExtras, checkOrderRights, assigneeStmt, pickAssignee, diffOrder, historyStmts, parseDetails, checkWindow, detailSet } from '../../_lib/orders.js';

const notFound = () => new HttpError(404, 'გაყიდვა ვერ მოიძებნა. შესაძლოა უკვე წაშლილია.');
const CUR = `SELECT o.id, o.status, o.assignee_id, au.name AS assignee_name, o.due_at, o.due_end, o.paid, o.number, o.created_by, o.delivery, o.address FROM orders o LEFT JOIN users au ON au.id = o.assignee_id WHERE o.id = ?`;
const nextOf = (cur, x) => ({
  status: x.status ?? cur.status,
  assigneeId: x.assigneeId !== undefined ? x.assigneeId : cur.assignee_id,
  dueAt: x.dueAt !== undefined ? x.dueAt : cur.due_at,
});
const byId = (db, id) => orderStmts(db, 'WHERE o.id = ?', [id]);
// ცვლილებამდე, ერთ batch-ში: ახლანდელი მდგომარეობა, სრული ჩანაწერი (შეტყობინებისთვის), ახალი შემსრულებელი და, თუ საჭიროა, ყვავილები
async function readBefore(db, id, x, items = null) {
  const [cur, ord, its, us, fl] = await db.batch([db.prepare(CUR).bind(id), ...byId(db, id), assigneeStmt(db, x.assigneeId), ...(items ? [flowersStmt(db, items)] : [])]);
  return { cur: cur.results[0], before: ordersFrom([ord, its])[0], newAssignee: us.results[0], flowers: fl?.results };
}
const assigneeOf = (cur, next, u) => (next.assigneeId ?? null) === (cur.assignee_id ?? null)
  ? next.assigneeId == null ? null : { id: cur.assignee_id, name: cur.assignee_name } : pickAssignee(u, next.assigneeId, cur.assignee_id);
// ცვლილების მერე: შეტყობინება ყველას და ავტომატიზაციები. res — ჩაწერის batch, რომლის ბოლოში byId და rulesStmt იდგა
async function after(ctx, res, before, cur, ev) {
  const [saved] = ordersFrom(res.slice(-3)), rules = res.at(-1).results;
  if (!saved) throw notFound();
  await orderEvents(ctx, before, saved);
  if (!rules.length || cur.status === ev.status) return saved;
  await runAutomations(ctx, prevOf(cur), ev, rules);
  return (await loadOrders(ctx.env.DB, 'WHERE o.id = ?', [ev.id]))[0];
}
// ავტომატიზაციებისთვის: ძველი და ახალი მდგომარეობა
const prevOf = cur => ({ status: cur.status, assigneeId: cur.assignee_id });
const evNext = (id, cur, next, d, number) => ({ id, number: number ?? cur.number, status: next.status, assigneeId: next.assigneeId ?? null,
  delivery: d.delivery !== undefined ? d.delivery : cur.delivery, address: d.address !== undefined ? d.address : cur.address, createdBy: cur.created_by, dueAt: next.dueAt ?? null });
// მიტანის დრო შეიცვალა, ფანჯრის დასასრული კი არ გამოუგზავნიათ → ძველი დასასრული აღარ ერგება, ვასუფთავებთ
function settleWindow(cur, next, d) {
  if (d.dueEnd === undefined && (next.dueAt ?? null) !== (cur.due_at ?? null) && cur.due_end != null) d.dueEnd = null;
  checkWindow(next.dueAt ?? null, d.dueEnd !== undefined ? d.dueEnd : cur.due_end ?? null);
}

export const onRequestGet = handler(async ({ params, env }) => {
  const [order] = await loadOrders(env.DB, 'WHERE o.id = ?', [parseId(params.id)]);
  if (!order) throw notFound();
  return json({ order });
});

// PUT /api/orders/:id — replace order fields and items (status / assigneeId / dueAt: only the ones present in the body change)
export const onRequestPut = handler(async ctx => {
  const { params, request, env, data } = ctx;
  const id = parseId(params.id), db = env.DB, user = data.user;
  const body = await readJson(request);
  const o = parseOrder(body), x = parseExtras(body), d = parseDetails(body);
  const { cur, before, newAssignee, flowers } = await readBefore(db, id, x, o.items);
  o.items = nameItems(o.items, flowers);
  if (!cur) throw notFound();
  const next = { ...nextOf(cur, x), paid: d.paid };
  checkOrderRights(user, cur, next);
  settleWindow(cur, next, d);
  const ds = detailSet(d);
  const asg = assigneeOf(cur, next, newAssignee);
  const changes = diffOrder(cur, next, asg?.name ?? null);
  let res;
  try {
    // One batch: items are only re-inserted if the order still exists, so no separate existence check.
    res = await db.batch([
      db.prepare(`UPDATE orders SET number = ?, date = ?, price = ?, note = ?, status = ?, assignee_id = ?, due_at = ?, ${ds.sql ? ds.sql + ', ' : ''}updated_by = ?, updated_at = datetime('now') WHERE id = ?`)
        .bind(o.number, o.date, o.price, o.note, next.status, next.assigneeId ?? null, next.dueAt ?? null, ...ds.binds, user.id, id),
      db.prepare('DELETE FROM order_items WHERE order_id = ?').bind(id),
      ...o.items.map(it => db.prepare('INSERT INTO order_items (order_id, flower_id, flower_name, qty) SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM orders WHERE id = ?)').bind(id, it.flowerId, it.name, it.qty, id)),
      ...historyStmts(db, id, user.id, changes),
      ...byId(db, id), rulesStmt(db, false, next.status, id),
    ]);
  } catch (e) {
    if (isUniqueNumberError(e)) throw duplicateNumber(o.number);
    throw e;
  }
  if (!res[0].meta.changes) throw notFound();
  return json({ order: await after(ctx, res, before, cur, evNext(id, cur, next, d, o.number)) });
});

// PATCH /api/orders/:id {status?, assigneeId?, dueAt?, paid?} — სწრაფი ცვლილება (მაგ. „გაყიდულია“)
export const onRequestPatch = handler(async ctx => {
  const { params, request, env, data } = ctx;
  const id = parseId(params.id), db = env.DB, user = data.user;
  const body = await readJson(request);
  const x = parseExtras(body), d = parseDetails(body);
  if (Object.keys(d).some(k => k !== 'paid')) throw new HttpError(400, 'ამ ველების შესაცვლელად გამოიყენეთ გაყიდვის რედაქტირება.');
  if (!Object.keys(x).length && d.paid === undefined) throw new HttpError(400, 'არაფერია შესაცვლელი.');
  const { cur, before, newAssignee } = await readBefore(db, id, x);
  if (!cur) throw notFound();
  const next = { ...nextOf(cur, x), paid: d.paid };
  checkOrderRights(user, cur, next);
  settleWindow(cur, next, d);
  const ds = detailSet(d);
  const asg = assigneeOf(cur, next, newAssignee);
  const changes = diffOrder(cur, next, asg?.name ?? null);
  const soldNow = next.status === 'delivered' && cur.status !== 'delivered';   // ვადაზე ადრე გაყიდული წინასწარი შეკვეთა დღევანდელ გაყიდვებში ითვლება
  if (!changes.length && !ds.sql) return json({ order: before });
  const res = await db.batch([
    db.prepare(`UPDATE orders SET status = ?, date = CASE WHEN ? THEN MIN(date, ?) ELSE date END, assignee_id = ?, due_at = ?, ${ds.sql ? ds.sql + ', ' : ''}updated_by = ?, updated_at = datetime('now') WHERE id = ?`)
      .bind(next.status, soldNow ? 1 : 0, tbilisiToday(), next.assigneeId ?? null, next.dueAt ?? null, ...ds.binds, user.id, id),
    ...historyStmts(db, id, user.id, changes),
    ...byId(db, id), rulesStmt(db, false, next.status, id),
  ]);
  return json({ order: await after(ctx, res, before, cur, evNext(id, cur, next, d)) });
});

// DELETE /api/orders/:id
export const onRequestDelete = handler(async ctx => {
  const { params, env } = ctx;
  const id = parseId(params.id), db = env.DB;
  const [gone] = await loadOrders(db, 'WHERE o.id = ?', [id]);
  if (!gone) throw notFound();
  requireDeleteRight(ctx, gone.cb);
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
  await orderDeleted(ctx, gone);
  return json({ ok: true });
});
