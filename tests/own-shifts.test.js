// ფლორისტი საკუთარ ცვლებს თვითონ წერს, ცვლის და შლის; სხვისას ვერ ეხება. მფლობელი ყველასას მართავს.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp } from './helpers/app.js';

const DAY = '2027-01-05';
async function setup() {
  const t = await makeApp();
  const owner = await t.user('owner'), florist = await t.user('florist'), other = await t.user('florist');
  const body = (who, x = {}) => ({ userId: who.id, date: DAY, start: '09:00', end: '15:00', note: '', ...x });
  const add = (as, who, x) => t.call(as, 'POST', '/api/shifts', { body: body(who, x) });
  const list = async (as = owner) => (await t.call(as, 'GET', `/api/shifts?from=${DAY}&to=2027-01-20`)).body.shifts;
  return { t, owner, florist, other, body, add, list };
}

test('a florist adds, edits and deletes their own shift; everyone sees it', async () => {
  const { t, owner, florist, other, body, add, list } = await setup();
  const r = await add(florist, florist);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const id = r.body.shift.id;
  for (const who of [owner, florist, other]) assert.deepEqual((await list(who)).map(s => [s.id, s.userId]), [[id, florist.id]]);
  const p = await t.call(florist, 'PUT', `/api/shifts/${id}`, { body: body(florist, { start: '12:00', end: '21:00' }) });
  assert.equal(p.status, 200); assert.equal(p.body.shift.start, '12:00');
  assert.equal((await t.call(florist, 'DELETE', `/api/shifts/${id}`)).status, 200);
  assert.equal((await list()).length, 0);
});

test('a shift the owner entered for a florist is the florist\'s own', async () => {
  const { t, owner, florist, body, add } = await setup();
  const { id } = (await add(owner, florist)).body.shift;
  assert.equal((await t.call(florist, 'PUT', `/api/shifts/${id}`, { body: body(florist, { end: '16:00' }) })).status, 200);
  assert.equal((await t.call(florist, 'DELETE', `/api/shifts/${id}`)).status, 200);
});

test('a florist cannot touch anyone else\'s shifts, whoever entered them', async () => {
  const { t, owner, florist, other, body, add, list } = await setup();
  assert.equal((await add(florist, other)).status, 403);
  assert.equal((await add(florist, owner)).status, 403);
  assert.equal((await add(florist, { id: 99999 })).status, 403);
  assert.equal((await t.call(florist, 'POST', '/api/shifts/repeat', { body: { ...body(other), weekdays: [2], from: DAY, to: DAY } })).status, 403);
  const mine = (await add(florist, florist)).body.shift.id;
  for (const s of [(await add(other, other)).body.shift, (await add(owner, owner)).body.shift]) {
    assert.equal((await t.call(florist, 'PUT', `/api/shifts/${s.id}`, { body: body({ id: s.userId }) })).status, 403);
    assert.equal((await t.call(florist, 'PUT', `/api/shifts/${s.id}`, { body: body(florist) })).status, 403);       // თავის თავზე გადმოწერა
    assert.equal((await t.call(florist, 'DELETE', `/api/shifts/${s.id}`)).status, 403);
  }
  assert.equal((await t.call(florist, 'PUT', `/api/shifts/${mine}`, { body: body(other) })).status, 403);           // სხვისთვის გადაბარება
  assert.equal((await t.call(florist, 'DELETE', '/api/shifts/99999')).status, 404);
  assert.deepEqual((await list()).map(s => s.userId).sort(), [owner.id, florist.id, other.id].sort());
});

test('several days at once: a florist for themselves; week copy and presets stay with the owner', async () => {
  const { t, owner, florist, list } = await setup();
  const r = await t.call(florist, 'POST', '/api/shifts/repeat', { body: { userId: florist.id, weekdays: [2, 3, 4], from: DAY, to: '2027-01-10', start: '09:00', end: '15:00' } });
  assert.equal(r.status, 201); assert.equal(r.body.created.length, 3);
  assert.ok((await list()).every(s => s.userId === florist.id));
  assert.equal((await t.call(florist, 'POST', '/api/shifts/copy-week', { body: { from: DAY, to: '2027-01-12' } })).status, 403);
  assert.equal((await t.call(florist, 'POST', '/api/shifts/presets', { body: { name: 'x', start: '09:00', end: '10:00' } })).status, 403);
  assert.equal((await t.call(owner, 'POST', '/api/shifts/copy-week', { body: { from: DAY, to: '2027-01-12' } })).body.created.length, 3);
});

test('the owner still manages everyone, and sees in the activity log who changed a shift', async () => {
  const { t, owner, florist, other, body, add } = await setup();
  const { id } = (await add(florist, florist)).body.shift;
  assert.equal((await t.call(null, 'POST', '/api/shifts', { body: body(florist) })).status, 401);
  const today = new Date(Date.now() + 4 * 3600e3).toISOString().slice(0, 10);
  const log = (await t.call(owner, 'GET', `/api/activity?day=${today}&user=${florist.id}`)).body;
  assert.match(JSON.stringify(log), /09:00–15:00/);
  assert.equal((await t.call(owner, 'PUT', `/api/shifts/${id}`, { body: body(other) })).body.shift.userId, other.id);
  assert.equal((await t.call(owner, 'DELETE', `/api/shifts/${id}`)).status, 200);
});
