// საერთო /api/media/:id მისამართი დავალებისა და ჩეკლისტის ფოტოებს არ უნდა აჩენდეს და არ უნდა ცვლიდეს.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, JPEG } from './helpers/app.js';

const up = (t, who, path) => t.call(who, 'POST', `${path}?name=a.jpg&type=image%2Fjpeg&w=10&h=10`, { body: JPEG, headers: { 'content-type': 'image/jpeg' } });

async function setup() {
  const t = await makeApp();
  const owner = await t.user('owner'), mgr = await t.user('manager'), a = await t.user('florist'), b = await t.user('florist');
  // ფლორისტი A-ს დავალება, A ტვირთავს დამადასტურებელ ფოტოს
  const task = (await t.call(a, 'POST', '/api/tasks', { body: { title: 'ვიტრინა' } })).body.task;
  const tp = await up(t, a, `/api/tasks/${task.id}/photos`);
  assert.equal(tp.status, 201, JSON.stringify(tp.body));
  // ჩეკლისტის ფოტო (დღევანდელი გაშვება იქმნება პირველ ნახვაზე)
  const runs = (await t.call(a, 'GET', '/api/checklists')).body.runs;
  const item = runs.flatMap(r => r.items)[0];
  const cp = await up(t, a, `/api/checklists/items/${item.id}/photos`);
  assert.equal(cp.status, 201, JSON.stringify(cp.body));
  // ჩვეულებრივი საცავის ფოტო
  const g = await up(t, a, '/api/media');
  assert.equal(g.status, 201, JSON.stringify(g.body));
  return { t, db: t.db, owner, mgr, a, b, task, taskPhoto: tp.body.photo.id, clPhoto: cp.body.photo.id, gallery: g.body.item.id, itemId: item.id };
}

test('task and checklist photos are hidden from the shared media address', async () => {
  const s = await setup();
  for (const who of [s.a, s.b, s.mgr, s.owner]) for (const id of [s.taskPhoto, s.clPhoto]) {
    assert.equal((await s.t.call(who, 'GET', `/api/media/${id}/file`, { json: false })).status, 404);
    assert.equal((await s.t.call(who, 'GET', `/api/media/${id}/thumb`, { json: false })).status, 404);
  }
  // საკუთარი მისამართით კვლავ ჩანს
  assert.equal((await s.t.call(s.a, 'GET', `/api/tasks/${s.task.id}/photos/${s.taskPhoto}`, { json: false })).status, 200);
  // გალერეის ფაილი ჩვეულებრივ ჩანს
  const f = await s.t.call(s.b, 'GET', `/api/media/${s.gallery}/file`, { json: false });
  assert.equal(f.status, 200);
  assert.equal(new Uint8Array(await f.res.arrayBuffer()).length, JPEG.length);
});

test('proof photo cannot be deleted or edited through /api/media/:id', async () => {
  const s = await setup();
  // ამოცანა შესრულდა — ფლორისტს ფოტოს წაშლა თავისი მისამართით აღარ შეუძლია…
  const done = await s.t.call(s.a, 'PATCH', `/api/tasks/${s.task.id}`, { body: { status: 'done' } });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.notEqual((await s.t.call(s.a, 'DELETE', `/api/tasks/${s.task.id}/photos/${s.taskPhoto}`)).status, 200);
  // …და არც საერთო მისამართით (ადრე ეს გზა ღია იყო)
  assert.equal((await s.t.call(s.a, 'DELETE', `/api/media/${s.taskPhoto}`)).status, 404);
  assert.equal((await s.t.call(s.owner, 'DELETE', `/api/media/${s.clPhoto}`)).status, 404);
  assert.equal((await s.t.call(s.a, 'PATCH', `/api/media/${s.taskPhoto}`, { body: { note: 'x' } })).status, 404);
  assert.equal((await s.t.call(s.a, 'PUT', `/api/media/${s.taskPhoto}/thumb`, { body: JPEG })).status, 404);
  const n = await s.db.prepare('SELECT COUNT(*) n FROM media WHERE id IN (?, ?)').bind(s.taskPhoto, s.clPhoto).first('n');
  assert.equal(n, 2);
  assert.equal(s.t.r2.keys('m/').length, 3);
});

test('gallery list leaves out task and checklist photos', async () => {
  const s = await setup();
  const r = await s.t.call(s.b, 'GET', '/api/media');
  assert.deepEqual(r.body.items.map(i => i.id), [s.gallery]);
  assert.equal(r.body.stats.photos, 1);
});

test('only the uploader or a manager can replace a gallery thumbnail', async () => {
  const s = await setup();
  assert.equal((await s.t.call(s.b, 'PUT', `/api/media/${s.gallery}/thumb`, { body: JPEG })).status, 403);
  assert.equal((await s.t.call(s.a, 'PUT', `/api/media/${s.gallery}/thumb`, { body: JPEG })).status, 200);
  assert.equal((await s.t.call(s.mgr, 'PUT', `/api/media/${s.gallery}/thumb`, { body: JPEG })).status, 200);
  assert.equal((await s.t.call(s.a, 'GET', `/api/media/${s.gallery}/thumb`, { json: false })).status, 200);
  assert.equal(s.t.r2.keys('t/').length, 1, 'old thumbnail is removed');
});

test('gallery delete rules are unchanged: florist only own, manager any', async () => {
  const s = await setup();
  assert.equal((await s.t.call(s.b, 'DELETE', `/api/media/${s.gallery}`)).status, 403);
  assert.equal((await s.t.call(s.mgr, 'DELETE', `/api/media/${s.gallery}`)).status, 200);
  assert.equal((await s.t.call(s.a, 'GET', `/api/media/${s.gallery}/file`, { json: false })).status, 404);
});
