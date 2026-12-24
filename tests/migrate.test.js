// სქემის შექმნა პირველივე მოთხოვნაზე. ცალკე ფაილია, რადგან სქემა პროცესზე ერთხელ მოწმდება.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeD1 } from './helpers/fake-d1.js';
import { FakeR2 } from './helpers/fake-r2.js';
import { makeToken, COOKIE } from '../functions/_lib/auth.js';

test('an empty or older database is migrated by the first signed-in request', async () => {
  const { onRequest } = await import('../functions/_middleware.js');
  const env = { DB: new FakeD1(), MEDIA: new FakeR2(), SESSION_SECRET: 's'.repeat(40), APP_PASSWORD: 'owner-pass-123' }, data = {};
  const call = async token => onRequest({ request: new Request('https://shop.test/api/bootstrap', { headers: { cookie: `${COOKIE}=${token}` } }), env, data, params: {}, next: async () => new Response('ok') });
  const res = await call(await makeToken(env.SESSION_SECRET, 1, 1));
  assert.equal(res.status, 200); assert.equal(data.user.login, 'owner');
});
