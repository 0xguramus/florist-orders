// ფლორისტი ახალ დავალებას საკუთარ თავს ან მფლობელს აძლევს; სხვა უფლებები უცვლელია.
import test from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { makeApp } from './helpers/app.js';

async function setup() {
  const t = await makeApp();
  const owner = await t.user('owner'), florist = await t.user('florist'), other = await t.user('florist');
  const add = (who, body) => t.call(who, 'POST', '/api/tasks', { body: { title: 'ვარდების შეკვეთა', ...body } });
  const bell = async who => (await t.call(who, 'GET', '/api/notifications')).body;
  return { t, owner, florist, other, add, bell };
}

test('a florist gives a new task to the owner: it is the owner\'s, the owner is notified, the florist still sees it', async () => {
  const { t, owner, florist, add, bell } = await setup();
  const r = await add(florist, { assigneeId: owner.id });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.task.assigneeId, owner.id);
  const n = await bell(owner);
  assert.equal(n.unread, 1);
  assert.equal(n.items[0].kind, 'task_assigned');
  assert.equal(n.items[0].link, `task:${r.body.task.id}`);
  assert.equal((await bell(florist)).items.length, 0);
  for (const who of [owner, florist]) {
    const b = (await t.call(who, 'GET', '/api/bootstrap')).body;
    assert.equal(b.tasks.find(x => x.id === r.body.task.id)?.assigneeId, owner.id);
    assert.ok(b.team.some(m => m.id === owner.id && m.role === 'owner'));
  }
  assert.equal((await t.call(owner, 'PATCH', `/api/tasks/${r.body.task.id}`, { body: { status: 'done' } })).status, 200);
  assert.equal((await bell(florist)).items[0].kind, 'task_done');
});

test('everything else a florist could not do stays refused', async () => {
  const { t, owner, florist, other, add } = await setup();
  assert.equal((await add(florist, {})).body.task.assigneeId, florist.id);
  assert.equal((await add(florist, { assigneeId: other.id })).status, 403);
  assert.equal((await add(florist, { assigneeId: null })).status, 403);
  assert.equal((await add(florist, { assigneeId: 99999 })).status, 400);
  const own = (await add(florist, {})).body.task;
  assert.equal((await t.call(florist, 'PUT', `/api/tasks/${own.id}`, { body: { assigneeId: owner.id } })).status, 403);
  assert.equal((await t.call(florist, 'PATCH', `/api/tasks/${own.id}`, { body: { assigneeId: owner.id } })).status, 403);
  const given = (await add(florist, { assigneeId: owner.id })).body.task;
  assert.equal((await t.call(florist, 'PATCH', `/api/tasks/${given.id}`, { body: { status: 'done' } })).status, 403);
  assert.equal((await t.call(other, 'DELETE', `/api/tasks/${given.id}`)).status, 403);
  assert.equal((await t.call(florist, 'DELETE', `/api/tasks/${given.id}`)).status, 200);
});

test('people see „Boss“, never the old word: account name, refusals and the app\'s own texts', async () => {
  const { t, owner, florist, other, add } = await setup();
  assert.equal((await t.call(owner, 'GET', '/api/me')).body.me.name, 'Boss');
  assert.match((await add(florist, { assigneeId: other.id })).body.error, /Boss-ს/);
  const strip = s => s.replace(/\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->/g, '').replace(/(^|\s)\/\/.*$/gm, '');
  for (const f of ['app.js', 'index.html', 'login.html', 'install.js']) assert.doesNotMatch(strip(readFileSync(new URL(`../public/${f}`, import.meta.url), 'utf8')), /მფლობელ/, f);
});
