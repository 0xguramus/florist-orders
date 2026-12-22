import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp } from './helpers/app.js';

const day = () => new Date(Date.now() + 4 * 3600e3).toISOString().slice(0, 10);

test('each checklist runs once a day; an untouched legacy second copy is hidden, a ticked one stays', async () => {
  const t = await makeApp(); const owner = await t.user('owner');
  const get = async () => (await t.call(owner, 'GET', `/api/checklists?date=${day()}`)).body.runs;
  const runs = await get();
  assert.ok(runs.length); assert.equal(new Set(runs.map(r => r.templateId)).size, runs.length);
  const r = await t.db.prepare(`INSERT INTO checklist_runs (template_id, date, shop, name, roles) VALUES (?, ?, 'friends', 'x', 'owner') RETURNING id`).bind(runs[0].templateId, day()).first();
  await t.db.prepare(`INSERT INTO checklist_run_items (run_id, position, text) VALUES (?, 1, 'y')`).bind(r.id).run();
  assert.equal((await get()).length, runs.length);
  await t.db.prepare('UPDATE checklist_run_items SET checked = 1 WHERE run_id = ?').bind(r.id).run();
  assert.equal((await get()).length, runs.length + 1);
});

test('staff, shifts and checklist templates are saved without choosing a shop', async () => {
  const t = await makeApp(); const owner = await t.user('owner');
  const u = await t.call(owner, 'POST', '/api/users', { body: { name: 'ლია', login: 'lia', role: 'florist', password: 'longenough1' } });
  assert.equal(u.status, 201);
  const s = { userId: u.body.user.id, date: day(), start: '09:00', end: '15:00' };
  assert.equal((await t.call(owner, 'POST', '/api/shifts', { body: s })).status, 201);
  assert.equal((await t.call(owner, 'POST', '/api/shifts/repeat', { body: { userId: s.userId, weekdays: [0, 1, 2, 3, 4, 5, 6], from: day(), to: day(), start: '16:00', end: '20:00' } })).status, 201);
  const c = await t.call(owner, 'POST', '/api/checklists/templates', { body: { name: 'ტესტი', weekdays: [1], roles: ['florist'], items: [{ text: 'ა' }] } });
  assert.equal(c.status, 201);
});
