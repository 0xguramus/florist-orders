// შეკვეთის სრული ბარათი (v12): მომხმარებელი, მიმღები, მიტანა, ფანჯარა, გადახდა, ბარათის ტექსტი.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp } from './helpers/app.js';

async function setup() {
  const t = await makeApp();
  const owner = await t.user('owner'), florist = await t.user('florist');
  const flower = (await t.call(owner, 'GET', '/api/flowers')).body.flowers?.[0] ?? (await t.db.prepare('SELECT id FROM flowers LIMIT 1').first());
  return { t, owner, florist, fid: flower.id };
}
const base = (fid, extra = {}) => ({ date: '2026-12-12', items: [{ flowerId: fid, qty: 5 }], ...extra });
const FULL = {
  customerName: 'თამარ  ბერიძე', customerPhone: '+995 555 12 34 56', recipientName: 'ნინო', recipientPhone: '599-11-22-33',
  delivery: 'delivery', address: 'ვაჟა-ფშაველას 12, ბინა 4', dueAt: '2026-12-12T10:00:00Z', dueEnd: '2026-12-12T12:00:00Z', paid: true, cardText: 'გილოცავ!\nშენი თ.',
};

test('create and read back all card fields', async () => {
  const { t, owner, florist, fid } = await setup();
  const r = await t.call(florist, 'POST', '/api/orders', { body: base(fid, { ...FULL, status: 'ready' }) });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const o = r.body.order;
  assert.equal(o.customerName, 'თამარ ბერიძე');
  assert.equal(o.customerPhone, '+995 555 12 34 56');
  assert.equal(o.recipientName, 'ნინო');
  assert.equal(o.delivery, 'delivery');
  assert.equal(o.address, 'ვაჟა-ფშაველას 12, ბინა 4');
  assert.equal(o.dueEnd, '2026-12-12T12:00:00.000Z');
  assert.equal(o.paid, true);
  assert.equal(o.cardText, 'გილოცავ!\nშენი თ.');
  const own = (await t.call(owner, 'GET', `/api/orders/${o.id}`)).body.order;
  assert.equal(own.customerPhone, '+995 555 12 34 56');
});

test('old orders and old clients: fields default to empty, PUT without them keeps them', async () => {
  const { t, owner, fid } = await setup();
  const plain = (await t.call(owner, 'POST', '/api/orders', { body: base(fid) })).body.order;
  assert.equal(plain.paid, null);
  assert.equal(plain.delivery, null);
  assert.equal(plain.address, '');
  const o = (await t.call(owner, 'POST', '/api/orders', { body: base(fid, FULL) })).body.order;
  const p = await t.call(owner, 'PUT', `/api/orders/${o.id}`, { body: base(fid, { note: 'შეცვლილი', dueAt: FULL.dueAt }) });
  assert.equal(p.status, 200, JSON.stringify(p.body));
  assert.equal(p.body.order.note, 'შეცვლილი');
  assert.equal(p.body.order.customerName, 'თამარ ბერიძე');
  assert.equal(p.body.order.cardText, FULL.cardText);
  assert.equal(p.body.order.dueEnd, '2026-12-12T12:00:00.000Z');
  // ცარიელი სტრიქონით ველი სუფთავდება
  const c = await t.call(owner, 'PUT', `/api/orders/${o.id}`, { body: base(fid, { address: '', paid: null, dueAt: FULL.dueAt }) });
  assert.equal(c.body.order.address, '');
  assert.equal(c.body.order.paid, null);
});

test('validation: phone, delivery type, window, lengths', async () => {
  const { t, owner, fid } = await setup();
  const post = b => t.call(owner, 'POST', '/api/orders', { body: base(fid, b) });
  assert.equal((await post({ customerPhone: 'call me' })).status, 400);
  assert.equal((await post({ delivery: 'drone' })).status, 400);
  assert.equal((await post({ paid: 'yes' })).status, 400);
  assert.equal((await post({ dueEnd: '2026-12-12T12:00:00Z' })).status, 400);                                    // დაწყების გარეშე
  assert.equal((await post({ dueAt: '2026-12-12T12:00:00Z', dueEnd: '2026-12-12T11:00:00Z' })).status, 400);       // ადრე
  assert.equal((await post({ dueAt: '2026-12-12T12:00:00Z', dueEnd: '2026-12-14T11:00:00Z' })).status, 400);       // > 24 სთ
  assert.equal((await post({ cardText: 'x'.repeat(501) })).status, 400);
  assert.equal((await post({ address: 'ა'.repeat(300) })).status, 201);
});

test('moving the delivery time drops an old window end; paid via PATCH goes to history', async () => {
  const { t, owner, florist, fid } = await setup();
  const o = (await t.call(owner, 'POST', '/api/orders', { body: base(fid, FULL) })).body.order;
  const m = await t.call(owner, 'PATCH', `/api/orders/${o.id}`, { body: { dueAt: '2026-12-13T09:00:00Z' } });
  assert.equal(m.status, 200, JSON.stringify(m.body));
  assert.equal(m.body.order.dueEnd, null);
  const p = await t.call(florist, 'PATCH', `/api/orders/${o.id}`, { body: { paid: false } });
  assert.equal(p.status, 200, JSON.stringify(p.body));
  assert.equal(p.body.order.paid, false);
  assert.equal((await t.call(florist, 'PATCH', `/api/orders/${o.id}`, { body: { address: 'x' } })).status, 400);
  const h = (await t.call(owner, 'GET', `/api/orders/${o.id}/history`)).body;
  const paid = (h.history || h.items || h).filter(x => x.kind === 'paid');
  assert.equal(paid.length, 1);
  assert.equal(paid[0].from, '1');
  assert.equal(paid[0].to, '0');
});
