// ავტომატიზაციები (ნაწილი 8, სქემა v14): წესების მართვა და შესრულება შეკვეთის შექმნისა და სტატუსის ცვლილებისას.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp } from './helpers/app.js';

async function setup() {
  const t = await makeApp();
  const owner = await t.user('owner'), manager = await t.user('manager'), florist = await t.user('florist', { name: 'ნინო' }), courier = await t.user('courier', { name: 'გიორგი' });
  const fid = (await t.db.prepare('SELECT id FROM flowers LIMIT 1').first()).id;
  return { t, owner, manager, florist, courier, fid };
}
const order = (fid, extra = {}) => ({ date: '2026-12-12', items: [{ flowerId: fid, qty: 1 }], ...extra });
const rule = (t, who, body) => t.call(who, 'POST', '/api/automations', { body });

test('only owner and manager manage rules; bad rules are refused', async () => {
  const { t, owner, manager, florist, courier } = await setup();
  assert.equal((await t.call(florist, 'GET', '/api/automations')).status, 403);
  assert.equal((await rule(t, courier, { trigger: 'order_created', action: 'notify', userId: courier.id })).status, 403);
  assert.equal((await rule(t, manager, { trigger: 'order_status', action: 'notify', userId: owner.id })).status, 400);              // სტატუსი აკლია
  assert.equal((await rule(t, manager, { trigger: 'order_created', action: 'assign' })).status, 400);                              // თანამშრომელი აკლია
  assert.equal((await rule(t, manager, { trigger: 'order_created', action: 'task', taskTitle: '' })).status, 400);
  assert.equal((await rule(t, manager, { trigger: 'order_created', action: 'notify', userId: 99999 })).status, 400);
  const r = await rule(t, manager, { trigger: 'order_status', status: 'ready', shop: 'mono', action: 'assign', userId: courier.id });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.automation.userName, 'გიორგი');
  assert.equal(r.body.automation.active, true);
  const off = await t.call(owner, 'PUT', `/api/automations/${r.body.automation.id}`, { body: { active: false } });
  assert.equal(off.body.automation.active, false);
  assert.equal((await t.call(owner, 'GET', '/api/automations')).body.automations.length, 1);
  assert.equal((await t.call(owner, 'DELETE', `/api/automations/${r.body.automation.id}`)).status, 200);
  assert.equal((await t.call(owner, 'GET', '/api/automations')).body.automations.length, 0);
});

test('ready mono delivery order is assigned to the courier once; other shops and pickups are not', async () => {
  const { t, owner, florist, courier, fid } = await setup();
  await rule(t, owner, { trigger: 'order_status', status: 'ready', shop: 'mono', delivery: 'delivery', action: 'assign', userId: courier.id });
  const a = (await t.call(florist, 'POST', '/api/orders', { body: order(fid, { number: 1001, shop: 'mono', delivery: 'delivery' }) })).body.order;
  const b = (await t.call(florist, 'POST', '/api/orders', { body: order(fid, { number: 1002, shop: 'friends', delivery: 'delivery' }) })).body.order;
  const c = (await t.call(florist, 'POST', '/api/orders', { body: order(fid, { number: 1003, shop: 'mono', delivery: 'pickup' }) })).body.order;
  for (const o of [a, b, c]) await t.call(florist, 'PATCH', `/api/orders/${o.id}`, { body: { status: 'ready' } });
  const get = async id => (await t.call(owner, 'GET', `/api/orders/${id}`)).body.order;
  assert.equal((await get(a.id)).assigneeId, courier.id);
  assert.equal((await get(b.id)).assigneeId, null);
  assert.equal((await get(c.id)).assigneeId, null);
  const n = (await t.call(courier, 'GET', '/api/notifications')).body.items.filter(x => x.kind === 'order_assigned');
  assert.equal(n.length, 1);
  // ხელით მოხსნის შემდეგ სტატუსის წინ-უკან გადატანა წესს თავიდან არ ამუშავებს
  await t.call(owner, 'PATCH', `/api/orders/${a.id}`, { body: { assigneeId: null, status: 'assembling' } });
  await t.call(owner, 'PATCH', `/api/orders/${a.id}`, { body: { status: 'ready' } });
  assert.equal((await get(a.id)).assigneeId, null);
  const hist = (await t.call(owner, 'GET', `/api/orders/${a.id}/history`)).body;
  assert.ok(JSON.stringify(hist).includes('გიორგი'));
});

test('an already assigned order keeps its assignee; a new order can create a linked task and notify', async () => {
  const { t, owner, manager, florist, courier, fid } = await setup();
  await rule(t, owner, { trigger: 'order_created', action: 'assign', userId: courier.id });
  await rule(t, owner, { trigger: 'order_created', action: 'task', userId: florist.id, taskTitle: 'მოამზადე ბარათი', taskDueMin: 30 });
  await rule(t, owner, { trigger: 'order_created', action: 'notify', userId: manager.id });
  const o = (await t.call(owner, 'POST', '/api/orders', { body: order(fid, { number: 1101, assigneeId: florist.id }) })).body.order;
  assert.equal(o.assigneeId, florist.id);
  const tasks = (await t.call(owner, 'GET', '/api/tasks')).body.tasks.filter(x => x.orderId === o.id);
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].title, 'მოამზადე ბარათი');
  assert.equal(tasks[0].assigneeId, florist.id);
  assert.ok(Math.abs(Date.parse(tasks[0].dueAt) - Date.now() - 30 * 60000) < 60000);
  const fn = (await t.call(florist, 'GET', '/api/notifications')).body.items.map(x => x.kind);
  assert.ok(fn.includes('task_assigned'), fn.join());
  const mn = (await t.call(manager, 'GET', '/api/notifications')).body.items;
  assert.equal(mn[0].kind, 'automation');
  assert.match(mn[0].title, /#1101/);
  assert.equal((await t.call(courier, 'GET', '/api/notifications')).body.items.length, 0);
  // შეკვეთის წაშლა მუშაობს, როცა წესები უკვე შესრულდა
  assert.equal((await t.call(owner, 'DELETE', `/api/orders/${o.id}`)).status, 200);
});

test('inactive rules and rules whose person was turned off do nothing', async () => {
  const { t, owner, florist, courier, fid } = await setup();
  const r = (await rule(t, owner, { trigger: 'order_created', action: 'assign', userId: courier.id, active: false })).body.automation;
  let o = (await t.call(owner, 'POST', '/api/orders', { body: order(fid, { number: 1201 }) })).body.order;
  assert.equal(o.assigneeId, null);
  await t.call(owner, 'PUT', `/api/automations/${r.id}`, { body: { active: true } });
  await t.db.prepare('UPDATE users SET active = 0 WHERE id = ?').bind(courier.id).run();
  o = (await t.call(owner, 'POST', '/api/orders', { body: order(fid, { number: 1202 }) })).body.order;
  assert.equal(o.assigneeId, null);
  assert.equal((await t.call(florist, 'POST', '/api/orders', { body: order(fid, { number: 1203 }) })).status, 201);
});
