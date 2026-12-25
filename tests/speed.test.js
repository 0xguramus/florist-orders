// სისწრაფე: რამდენჯერ მიმართავს თითო მოთხოვნა ბაზას (ბაზა შორსაა, თითო გზა ძვირია) და რომ ეს უსაფრთხოებას არ ხსნის.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp } from './helpers/app.js';

// ითვლის მიმართვებს: batch ერთია, ცალკე first/all/run — თითო
function counted(db) {
  const c = { n: 0, sql: [] }, wrap = (s, q) => ({ s, q, bind: (...a) => wrap(s.bind(...a), q), ...Object.fromEntries(['first', 'all', 'run', 'raw'].map(k => [k, (...a) => { c.n++; c.sql.push([q]); return s[k](...a); }])) });
  c.db = { sql: db.sql, prepare: q => wrap(db.prepare(q), q), batch: l => { c.n++; c.sql.push(l.map(x => x.q)); return db.batch(l.map(x => x.s)); } };
  return c;
}
async function setup() {
  const t = await makeApp(), owner = await t.user('owner'), florist = await t.user('florist');
  await t.call(owner, 'GET', '/api/bootstrap');   // დღის ჩეკლისტები და ასლი პირველ მოთხოვნაზე იქმნება
  await t.call(owner, 'GET', '/api/notifications'); await t.call(florist, 'GET', '/api/notifications');   // საათობრივი დასუფთავება
  const flower = (await t.db.prepare('SELECT id FROM flowers LIMIT 1').first()).id, c = counted(t.db); t.env.DB = c.db;
  // პასუხამდე გაკეთებული მიმართვები (ფონური შეტყობინებები არ ითვლება)
  const trips = async (who, m, p, body) => { c.n = 0; c.sql = []; const r = await t.call(who, m, p, body ? { body } : {}); return { ...r, n: c.n, sql: c.sql }; };
  return { t, owner, florist, flower, c, trips };
}

test('the frequent reads make one trip to the database, and only SELECTs run before the session is confirmed', async () => {
  const { t, owner, florist, trips } = await setup();
  await t.call(owner, 'POST', '/api/chat/messages', { body: { ch: 'all', body: 'x' } });
  for (const p of ['bootstrap', 'chat', 'notifications', 'chat/messages?ch=all', 'chat/messages?ch=all&after=0&since=2020-01-01%2000:00:00', 'shifts', 'points']) {
    const r = await trips(florist, 'GET', '/api/' + p);
    assert.equal(r.status, 200, p); assert.equal(r.n, 1, p);
    for (const q of r.sql.flat()) assert.match(q, /^\s*SELECT\b/, p);
  }
});

test('a sale is saved in three trips; the others are told in the background', async () => {
  const { t, florist, flower, trips } = await setup(), sale = { date: '2026-12-24', price: 50, status: 'delivered', items: [{ flowerId: flower, qty: 3 }] };
  const background = async r => r.sql.filter(b => b.some(q => /push_subs|FROM users WHERE active = 1 AND id !=|INSERT INTO notifications/.test(q))).length;
  const made = await trips(florist, 'POST', '/api/orders', sale); assert.equal(made.status, 201); assert.ok(made.n - await background(made) <= 3, String(made.n));
  const id = made.body.order.id; assert.equal(made.body.order.items[0].qty, 3); assert.equal(made.body.order.cb, florist.id);
  for (const [m, body] of [['PATCH', { status: 'cancelled' }], ['PUT', { ...sale, price: 60 }]]) { const r = await trips(florist, m, `/api/orders/${id}`, body); assert.equal(r.status, 200); assert.ok(r.n - await background(r) <= 3, `${m} ${r.n}`); }
  assert.equal((await t.db.prepare(`SELECT COUNT(*) AS n FROM notifications WHERE link = ?`).bind(`order:${id}`).first()).n, 3);
});

test('a revoked session gets no data from the shared trip; the page shell needs no database and holds none', async () => {
  const { t, owner, florist, trips } = await setup();
  await t.db.prepare('UPDATE users SET active = 0 WHERE id = ?').bind(florist.id).run();
  for (const p of ['bootstrap', 'chat', 'notifications', 'chat/messages?ch=all', 'stock']) { const r = await trips(florist, 'GET', '/api/' + p); assert.equal(r.status, 401, p); assert.deepEqual(Object.keys(r.body), ['error'], p); }
  const page = await trips(owner, 'GET', '/'); assert.equal(page.n, 0); assert.notEqual(page.status, 302);
  assert.equal((await trips(null, 'GET', '/')).headers.get('location'), '/login');
  assert.equal((await trips({ cookie: owner.cookie.slice(0, -3) + 'xyz' }, 'GET', '/')).headers.get('location'), '/login');
});
