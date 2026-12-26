// განახლება, რომელიც შუაში გაწყდა, სხვა მოთხოვნებს სამუდამოდ აღარ აჩერებს. ცალკე ფაილია: სქემის მდგომარეობა პროცესზე ერთია.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeD1 } from './helpers/fake-d1.js';

test('a request cut off in the middle of a schema change does not block the next ones, and the change is finished', async () => {
  const { ensureSchema, schemaKnown, SCHEMA_VERSION } = await import('../functions/_lib/db.js');
  const db = new FakeD1(), kept = [];
  // პირველი მოთხოვნა ცხრილებს ქმნის და მერე „კვდება“: მისი შემდეგი მიმართვა ბაზასთან აღარასოდეს ბრუნდება
  let batches = 0; const dead = { prepare: q => db.prepare(q), batch: s => ++batches === 1 ? db.batch(s) : new Promise(() => {}) };
  const first = ensureSchema({ DB: dead, APP_PASSWORD: 'owner-pass-123' }, p => kept.push(p), 60);
  await new Promise(r => setTimeout(r, 10));
  assert.equal(schemaKnown(), false); assert.equal(kept.length, 1);
  const env = { DB: db, APP_PASSWORD: 'owner-pass-123' };
  await Promise.all([1, 2, 3].map(() => ensureSchema(env, undefined, 60)));
  assert.equal(schemaKnown(), true);
  assert.equal(await db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").first('value'), SCHEMA_VERSION);
  assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'owner'").first('n'), 1);
  assert.equal(await db.prepare('SELECT COUNT(*) AS n FROM checklist_templates').first('n'), 2);
  void first;
});

test('requests that arrive together share one change', async () => {
  const { ensureSchema } = await import('../functions/_lib/db.js?again');
  const db = new FakeD1(); let schema = 0;
  const env = { DB: { prepare: q => db.prepare(q), batch: async s => { if (s.length > 20) schema++; await new Promise(r => setTimeout(r, 5)); return db.batch(s); } }, APP_PASSWORD: 'owner-pass-123' };
  await Promise.all([1, 2, 3, 4].map(() => ensureSchema(env)));
  assert.equal(schema, 1);
});
