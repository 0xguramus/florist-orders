import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp } from './helpers/app.js';

test('bootstrap works for owner, needs a session', async () => {
  const t = await makeApp();
  assert.equal((await t.call(null, 'GET', '/api/bootstrap')).status, 401);
  const owner = await t.user('owner');
  const r = await t.call(owner, 'GET', '/api/bootstrap');
  assert.equal(r.status, 200, JSON.stringify(r.body));
});

test('an account with a retired role can do nothing', async () => {
  const t = await makeApp();
  const c = await t.user('courier');
  for (const p of ['bootstrap', 'orders', 'media', 'chat', 'me']) assert.equal((await t.call(c, 'GET', `/api/${p}`)).status, 403, p);
});
