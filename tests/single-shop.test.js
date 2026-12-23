// ერთი მაღაზია, გაყიდვები და ფლორისტების ანგარიშები: ძველი (ორმაღაზიიანი) მონაცემები ადგილზე რჩება, მაგრამ აღარსად ჩანს.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp } from './helpers/app.js';

const today = () => new Date(Date.now() + 4 * 3600e3).toISOString().slice(0, 10);
async function setup() {
  const t = await makeApp();
  const owner = await t.user('owner'), florist = await t.user('florist', { name: 'ნინო' });
  const fid = (await t.db.prepare('SELECT id FROM flowers LIMIT 1').first()).id;
  return { t, owner, florist, fid };
}
const sale = (fid, extra = {}) => ({ date: today(), items: [{ flowerId: fid, qty: 2 }], status: 'delivered', ...extra });
const login = (t, username, password) => t.call(null, 'POST', '/api/login', { body: { username, password } });

test('an old record keeps its shop in the database, whatever an old client sends; no response mentions a shop', async () => {
  const { t, owner, florist, fid } = await setup();
  const o = (await t.call(florist, 'POST', '/api/orders', { body: sale(fid, { shop: 'mono', price: 10 }) })).body.order;
  const shop = () => t.db.prepare('SELECT shop FROM orders WHERE id = ?').bind(o.id).first('shop');
  assert.equal(await shop(), null);
  await t.db.prepare(`UPDATE orders SET shop = 'friends' WHERE id = ?`).bind(o.id).run();
  await t.db.prepare(`INSERT INTO order_history (order_id, kind, old_val, new_val) VALUES (?, 'shop', 'mono', 'friends')`).bind(o.id).run();
  assert.equal((await t.call(owner, 'PUT', `/api/orders/${o.id}`, { body: sale(fid, { shop: null, price: 12 }) })).status, 200);
  assert.equal((await t.call(owner, 'PATCH', `/api/orders/${o.id}`, { body: { status: 'cancelled', shop: 'mono' } })).status, 200);
  assert.equal(await shop(), 'friends');
  await t.call(owner, 'POST', '/api/tasks', { body: { title: 'x', shop: 'mono' } });
  await t.call(owner, 'POST', '/api/shifts', { body: { userId: florist.id, date: today(), start: '09:00', end: '15:00', shop: 'friends' } });
  for (const p of ['bootstrap', 'users', 'dashboard', 'shifts', 'activity', 'chat', 'automations', 'checklists', 'checklists/history', 'checklists/templates', `orders/${o.id}/history`]) {
    const r = await t.call(owner, 'GET', `/api/${p}`);
    assert.equal(r.status, 200, p);
    assert.doesNotMatch(JSON.stringify(r.body), /shop|mono|friends/i, p);
  }
});

test('each checklist runs once a day; a second shop\'s old copy shows only if something is ticked in it', async () => {
  const { t, owner, florist } = await setup();
  const runs = async () => (await t.call(florist, 'GET', '/api/checklists')).body.runs;
  assert.equal((await runs()).length, 2);   // გახსნა, დახურვა
  assert.equal(await t.db.prepare('SELECT COUNT(*) n FROM checklist_runs').first('n'), 2);
  // ძველი ვერსიის მეორე ეგზემპლარი იმავე დღისთვის
  const tpl = await t.db.prepare('SELECT id, name FROM checklist_templates ORDER BY id LIMIT 1').first();
  const old = await t.db.prepare(`INSERT INTO checklist_runs (template_id, date, shop, name, roles) VALUES (?, ?, 'friends', ?, 'owner,manager,florist') RETURNING id`).bind(tpl.id, today(), tpl.name).first('id');
  await t.db.prepare(`INSERT INTO checklist_run_items (run_id, position, text) VALUES (?, 1, 'შუქი')`).bind(old).run();
  assert.equal((await runs()).length, 2);
  assert.equal((await t.call(owner, 'GET', '/api/dashboard')).body.checklists.length, 2);
  assert.equal((await t.call(owner, 'GET', '/api/checklists/history')).body.runs.length, 2);
  await t.db.prepare('UPDATE checklist_run_items SET checked = 1 WHERE run_id = ?').bind(old).run();
  assert.equal((await runs()).length, 3);
  assert.equal((await t.call(owner, 'GET', '/api/checklists/history')).body.runs.length, 3);
});

test('a template needs neither a shop nor roles', async () => {
  const { t, owner, florist } = await setup();
  const body = { name: 'ვიტრინა', weekdays: [0, 1, 2, 3, 4, 5, 6], items: [{ text: 'წყალი' }] };
  const r = await t.call(owner, 'POST', '/api/checklists/templates', { body });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal((await t.call(florist, 'GET', '/api/checklists')).body.runs.filter(x => x.name === 'ვიტრინა').length, 1);
  assert.equal((await t.call(owner, 'PUT', `/api/checklists/templates/${r.body.template.id}`, { body: { ...body, name: 'ვიტრინა 2' } })).status, 200);
});

test('a florist account can wait without a password; it opens only after the owner sets one', async () => {
  const { t, owner, florist } = await setup();
  const r = await t.call(owner, 'POST', '/api/users', { body: { name: 'ანა', login: 'ana.test' } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.user.role, 'florist');
  assert.equal(r.body.user.hasPassword, false);
  for (const pw of ['', 'none', 'password1']) assert.equal((await login(t, 'ana.test', pw)).status, 401, pw);
  assert.equal((await t.call(florist, 'PUT', `/api/users/${r.body.user.id}`, { body: { password: 'long-enough-1' } })).status, 403);
  assert.equal((await t.call(owner, 'PUT', `/api/users/${r.body.user.id}`, { body: { password: 'short' } })).status, 400);
  const p = await t.call(owner, 'PUT', `/api/users/${r.body.user.id}`, { body: { password: 'long-enough-1' } });
  assert.equal(p.body.user.hasPassword, true);
  assert.equal((await login(t, 'Ana.Test', 'long-enough-1')).status, 200);
  const list = (await t.call(owner, 'GET', '/api/users')).body.users;
  assert.ok(list.every(u => !('pw_hash' in u)));
});

test('couriers and managers can no longer be created', async () => {
  const { t, owner, florist } = await setup();
  for (const role of ['courier', 'manager']) {
    assert.equal((await t.call(owner, 'POST', '/api/users', { body: { name: 'x', login: `x.${role}`, role } })).status, 400);
    assert.equal((await t.call(owner, 'PUT', `/api/users/${florist.id}`, { body: { role } })).status, 400);
  }
});

test('the day overview counts only what was sold, per florist too', async () => {
  const { t, owner, florist, fid } = await setup();
  const post = (who, extra) => t.call(who, 'POST', '/api/orders', { body: sale(fid, extra) });
  await post(florist, { price: 40 }); await post(florist, { price: 10.5 }); await post(owner, { price: 5 });
  await post(florist, { price: 99, status: 'cancelled' });
  const pre = (await post(florist, { price: 70, status: 'new', dueAt: new Date(Date.now() - 3600e3).toISOString() })).body.order;
  const dash = async () => (await t.call(owner, 'GET', '/api/dashboard')).body;
  let d = await dash();
  assert.equal(d.orders.count, 3); assert.equal(d.orders.revenue, 55.5); assert.equal(d.orders.open, 1); assert.equal(d.orders.cancelled, 1);
  assert.deepEqual(d.orders.overdue.map(o => o.id), [pre.id]);
  assert.equal(d.trend.at(-1).revenue, 55.5);
  assert.equal(d.flowers[0].qty, 6);
  assert.deepEqual([d.staff.find(u => u.id === florist.id).sales, d.staff.find(u => u.id === florist.id).revenue], [2, 50.5]);
  await t.call(florist, 'PATCH', `/api/orders/${pre.id}`, { body: { status: 'delivered' } });
  d = await dash();
  assert.equal(d.orders.count, 4); assert.equal(d.orders.revenue, 125.5); assert.equal(d.orders.overdue.length, 0);
});

test('a pre-order sold before its day counts as today, an older one keeps its date', async () => {
  const { t, florist, fid } = await setup();
  const day = n => new Date(Date.now() + 4 * 3600e3 + n * 864e5).toISOString().slice(0, 10);
  for (const [date, want] of [[day(3), day(0)], [day(-2), day(-2)]]) {
    const o = (await t.call(florist, 'POST', '/api/orders', { body: sale(fid, { date, status: 'new' }) })).body.order;
    assert.equal(o.date, date);
    assert.equal((await t.call(florist, 'PATCH', `/api/orders/${o.id}`, { body: { status: 'delivered' } })).body.order.date, want);
  }
});
