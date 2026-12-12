// აქტივობის ჟურნალი (ნაწილი 7): არსებული ჩანაწერებიდან აწყობილი დღის სია, მხოლოდ მფლობელი/მენეჯერი.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp } from './helpers/app.js';
import { dayRange } from '../functions/_lib/activity.js';

const tbilisiToday = () => new Date(Date.now() + 4 * 3600e3).toISOString().slice(0, 10);

test('day range is the Tbilisi day in UTC', () => {
  assert.deepEqual(dayRange('2026-12-12'), { day: '2026-12-12', from: '2026-12-11 20:00:00', to: '2026-12-12 20:00:00' });
  assert.throws(() => dayRange('2026-13-01'));
});

test('owner sees what the team did today, newest first; filters by person; others are refused', async () => {
  const t = await makeApp();
  const owner = await t.user('owner'), florist = await t.user('florist', { name: 'ნინო' }), courier = await t.user('courier');
  const fid = (await t.db.prepare('SELECT id FROM flowers LIMIT 1').first()).id;
  const o = (await t.call(florist, 'POST', '/api/orders', { body: { number: 901, date: tbilisiToday(), items: [{ flowerId: fid, qty: 2 }] } })).body.order;
  await t.call(owner, 'PATCH', `/api/orders/${o.id}`, { body: { status: 'assembling', paid: true } });
  const task = (await t.call(owner, 'POST', '/api/tasks', { body: { title: 'მაცივრის წმენდა', assigneeId: florist.id } })).body.task;
  await t.call(florist, 'POST', `/api/tasks/${task.id}/comments`, { body: { text: 'დავიწყე' } });
  await t.call(florist, 'PATCH', `/api/tasks/${task.id}`, { body: { status: 'done' } });

  const r = await t.call(owner, 'GET', '/api/activity');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.day, tbilisiToday());
  const kinds = r.body.items.map(i => i.kind);
  for (const k of ['order_status', 'order_paid', 'task_created', 'task_comment', 'task_done']) assert.ok(kinds.includes(k), `${k} missing: ${kinds}`);
  const created = r.body.items.find(i => i.kind === 'order_status' && i.text.startsWith('შექმნა'));
  assert.equal(created.by, 'ნინო');
  assert.equal(created.link, `order:${o.id}`);
  assert.match(created.text, /#901/);
  const ats = r.body.items.map(i => i.at);
  assert.deepEqual([...ats].sort().reverse(), ats);

  const mine = (await t.call(owner, 'GET', `/api/activity?user=${florist.id}`)).body.items;
  assert.ok(mine.length > 0 && mine.every(i => i.userId === florist.id));
  assert.equal((await t.call(owner, 'GET', '/api/activity?day=2020-01-01')).body.items.length, 0);
  assert.equal((await t.call(owner, 'GET', '/api/activity?day=bad')).status, 400);
  assert.equal((await t.call(florist, 'GET', '/api/activity')).status, 403);
  assert.equal((await t.call(courier, 'GET', '/api/activity')).status, 403);
});
