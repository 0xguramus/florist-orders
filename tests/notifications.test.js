// შეტყობინებები (v13): ვის რა ეცნობება, საკუთარი ქმედება არ ეცნობება, წაკითხვა, წაშლისას გასუფთავება.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp } from './helpers/app.js';

async function setup() {
  const t = await makeApp();
  const owner = await t.user('owner'), florist = await t.user('florist', { name: 'ნინო' }), other = await t.user('florist', { name: 'ანა' });
  const fid = (await t.db.prepare('SELECT id FROM flowers LIMIT 1').first()).id;
  return { t, owner, florist, other, fid };
}
const order = (fid, extra = {}) => ({ date: '2026-12-12', items: [{ flowerId: fid, qty: 3 }], ...extra });
const mine = async (t, who) => (await t.call(who, 'GET', '/api/notifications')).body;

test('assigning an order notifies the assignee, not the actor; status changes reach creator and assignee', async () => {
  const { t, owner, florist, other, fid } = await setup();
  const o = (await t.call(owner, 'POST', '/api/orders', { body: order(fid, { number: 501, assigneeId: florist.id }) })).body.order;
  let n = await mine(t, florist);
  assert.equal(n.unread, 1);
  assert.equal(n.items[0].kind, 'order_assigned');
  assert.equal(n.items[0].link, `order:${o.id}`);
  assert.match(n.items[0].title, /#501/);
  assert.equal(n.items[0].read, false);
  assert.equal((await mine(t, owner)).unread, 0);       // საკუთარი ქმედება არ ეცნობება
  // ფლორისტი სტატუსს ცვლის → მფლობელს (შემქმნელს) ეცნობება, თვითონ ფლორისტს — არა
  const p = await t.call(florist, 'PATCH', `/api/orders/${o.id}`, { body: { status: 'assembling' } });
  assert.equal(p.status, 200, JSON.stringify(p.body));
  n = await mine(t, owner);
  assert.equal(n.unread, 1);
  assert.equal(n.items[0].kind, 'order_status');
  assert.equal(n.items[0].actor, 'ნინო');
  assert.equal((await mine(t, florist)).unread, 1);
  assert.equal((await mine(t, other)).unread, 0);
});

test('a ready delivery order notifies couriers of that shop; pickup does not', async () => {
  const { t, owner, fid } = await setup();
  const cMono = await t.user('courier', { shop: 'mono' }), cFriends = await t.user('courier', { shop: 'friends' }), cBoth = await t.user('courier');
  await t.call(owner, 'POST', '/api/orders', { body: order(fid, { number: 601, shop: 'mono', delivery: 'delivery', address: 'რუსთაველის 1', status: 'ready' }) });
  await t.call(owner, 'POST', '/api/orders', { body: order(fid, { number: 602, shop: 'mono', delivery: 'pickup', status: 'ready' }) });
  const m = await mine(t, cMono);
  assert.equal(m.unread, 1);
  assert.equal(m.items[0].kind, 'order_ready');
  assert.equal(m.items[0].body, 'რუსთაველის 1');
  assert.equal((await mine(t, cBoth)).unread, 1);
  assert.equal((await mine(t, cFriends)).unread, 0);
});

test('tasks: assigned, commented, done; deleting the task removes its notifications', async () => {
  const { t, owner, florist } = await setup();
  const task = (await t.call(owner, 'POST', '/api/tasks', { body: { title: 'ვიტრინის მოწყობა', assigneeId: florist.id } })).body.task;
  let n = await mine(t, florist);
  assert.equal(n.items[0].kind, 'task_assigned');
  assert.equal(n.items[0].body, 'ვიტრინის მოწყობა');
  await t.call(owner, 'POST', `/api/tasks/${task.id}/comments`, { body: { text: 'ვარდები უკანა მაცივარშია' } });
  n = await mine(t, florist);
  assert.equal(n.items[0].kind, 'task_comment');
  assert.equal(n.unread, 2);
  const done = await t.call(florist, 'PATCH', `/api/tasks/${task.id}`, { body: { status: 'done' } });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  const o = await mine(t, owner);
  assert.equal(o.items[0].kind, 'task_done');
  await t.call(owner, 'DELETE', `/api/tasks/${task.id}`);
  assert.equal((await mine(t, florist)).items.length, 0);
  assert.equal((await mine(t, owner)).items.length, 0);
});

test('chat mentions notify; editing updates the text, deleting removes it; deleting an order clears its thread mentions', async () => {
  const { t, owner, florist, fid } = await setup();
  const s = await t.call(owner, 'POST', '/api/chat/messages', { body: { ch: 'all', body: '@ნინო დილით მოდი ადრე', mentionIds: [florist.id] } });
  assert.equal(s.status, 201, JSON.stringify(s.body));
  const msg = s.body.message;
  let n = await mine(t, florist);
  assert.equal(n.items[0].kind, 'mention');
  assert.equal(n.items[0].link, `chat:all@${msg.id}`);
  await t.call(owner, 'PATCH', `/api/chat/messages/${msg.id}`, { body: { body: '@ნინო 9-ზე მოდი' } });
  assert.equal((await mine(t, florist)).items[0].body, '@ნინო 9-ზე მოდი');
  await t.call(owner, 'DELETE', `/api/chat/messages/${msg.id}`);
  assert.equal((await mine(t, florist)).items.length, 0);
  const o = (await t.call(owner, 'POST', '/api/orders', { body: order(fid, { number: 701 }) })).body.order;
  await t.call(owner, 'POST', '/api/chat/messages', { body: { ch: `order:${o.id}`, body: 'ნახე', mentionIds: [florist.id] } });
  assert.equal((await mine(t, florist)).items.length, 1);
  assert.equal((await t.call(owner, 'DELETE', `/api/orders/${o.id}`)).status, 200);
  assert.equal((await mine(t, florist)).items.length, 0);
});

test('mark read: only my own, by ids or all', async () => {
  const { t, owner, florist, other, fid } = await setup();
  await t.call(owner, 'POST', '/api/orders', { body: order(fid, { number: 801, assigneeId: florist.id }) });
  await t.call(owner, 'POST', '/api/orders', { body: order(fid, { number: 802, assigneeId: florist.id }) });
  await t.call(owner, 'POST', '/api/orders', { body: order(fid, { number: 803, assigneeId: other.id }) });
  const items = (await mine(t, florist)).items;
  const otherId = (await mine(t, other)).items[0].id;
  const r = await t.call(florist, 'POST', '/api/notifications/read', { body: { ids: [items[0].id, otherId] } });
  assert.equal(r.status, 200);
  assert.equal(r.body.unread, 1);
  assert.equal((await mine(t, other)).unread, 1);       // სხვისი არ მოინიშნა
  assert.equal((await t.call(florist, 'POST', '/api/notifications/read', { body: { all: true } })).body.unread, 0);
  assert.equal((await t.call(florist, 'POST', '/api/notifications/read', { body: {} })).status, 400);
  assert.equal((await t.call(null, 'GET', '/api/notifications')).status, 401);
});

test('editing an order (PUT) notifies once', async () => {
  const { t, owner, florist, fid } = await setup();
  const o = (await t.call(florist, 'POST', '/api/orders', { body: order(fid, { number: 901 }) })).body.order;
  const r = await t.call(owner, 'PUT', `/api/orders/${o.id}`, { body: order(fid, { number: 901, status: 'assembling', assigneeId: florist.id }) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const n = (await mine(t, florist)).items;
  assert.equal(n.length, 1);           // მინიჭება; სტატუსის შეტყობინება იმავე ადამიანს აღარ მიდის
  assert.equal(n[0].kind, 'order_assigned');
});
