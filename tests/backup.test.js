import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gunzipSync } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { makeApp } from './helpers/app.js';
import { maybeDailyBackup, runBackup, _resetMemo, KEEP } from '../functions/_lib/backup.js';
import { toSql } from '../scripts/backup-to-sql.mjs';

const DAY = 24 * 3600e3;
const at = s => Date.parse(s);   // UTC

test('first signed-in request of the day makes one daily backup in the background', async () => {
  _resetMemo();
  const t = await makeApp();
  const owner = await t.user('owner'), f = await t.user('florist');
  await Promise.all([t.call(owner, 'GET', '/api/bootstrap'), t.call(f, 'GET', '/api/bootstrap'), t.call(f, 'GET', '/api/media')]);
  await t.settle();
  const keys = t.r2.keys('backup/');
  assert.equal(keys.length, 1);
  assert.match(keys[0], /^backup\/daily\/\d{4}-\d{2}-\d{2}\.json\.gz$/);
  // ასლი იხსნება და ბაზის ცხრილებს შეიცავს
  const dump = JSON.parse(gunzipSync(await (await t.r2.get(keys[0])).arrayBuffer()).toString());
  assert.equal(dump.format, 'flowtracker-backup/1');
  assert.ok(dump.counts.users >= 2);
  assert.ok(dump.data.users.every(u => 'pw_hash' in u));
  assert.equal(dump.data.login_failures, undefined);
  // ხელახლა იმავე დღეს — ახალი ასლი არ კეთდება
  _resetMemo();
  await t.call(f, 'GET', '/api/bootstrap'); await t.settle();
  assert.equal(t.r2.keys('backup/').length, 1);
});

test('requests without a session do not trigger a backup', async () => {
  _resetMemo();
  const t = await makeApp();
  await t.call(null, 'GET', '/api/bootstrap'); await t.settle();
  assert.equal(t.r2.keys('backup/').length, 0);
});

test('a new Tbilisi day gets a new backup; day changes at 20:00 UTC', async () => {
  _resetMemo();
  const t = await makeApp();
  assert.ok((await maybeDailyBackup(t.env, at('2026-03-01T19:59:00Z'))).ok);   // თბილისში 23:59, 1 მარტი
  assert.equal(await maybeDailyBackup(t.env, at('2026-03-01T19:59:30Z')), null);
  assert.ok((await maybeDailyBackup(t.env, at('2026-03-01T20:00:00Z'))).ok);   // თბილისში უკვე 2 მარტია
  assert.deepEqual(t.r2.keys('backup/').sort(), ['backup/daily/2026-03-01.json.gz', 'backup/daily/2026-03-02.json.gz', 'backup/monthly/2026-03.json.gz']);
});

test('two isolates racing on the same day produce one backup', async () => {
  const t = await makeApp();
  _resetMemo(); const p1 = maybeDailyBackup(t.env, at('2026-05-05T08:00:00Z'));
  _resetMemo(); const p2 = maybeDailyBackup(t.env, at('2026-05-05T08:00:01Z'));
  const r = await Promise.all([p1, p2]);
  assert.equal(r.filter(Boolean).length, 1);
});

test('old backups are pruned: 30 daily, 12 monthly, 10 manual', async () => {
  const t = await makeApp();
  const start = at('2026-01-01T06:00:00Z');
  for (let i = 0; i < 40; i++) await runBackup(t.env, 'daily', start + i * DAY);
  for (let i = 0; i < 12; i++) await runBackup(t.env, 'manual', start + i * 60e3);
  assert.equal(t.r2.keys('backup/daily/').length, KEEP['backup/daily/']);
  assert.equal(t.r2.keys('backup/manual/').length, 10);
  assert.deepEqual(t.r2.keys('backup/monthly/').sort(), ['backup/monthly/2026-01.json.gz', 'backup/monthly/2026-02.json.gz']);
  assert.ok(!t.r2.keys('backup/daily/').includes('backup/daily/2026-01-01.json.gz'), 'oldest daily removed');
  assert.ok(t.r2.keys('backup/daily/').includes('backup/daily/2026-02-09.json.gz'), 'newest daily kept');
});

test('only the owner can list, create and download backups', async () => {
  _resetMemo();
  const t = await makeApp();
  const owner = await t.user('owner'), mgr = await t.user('manager'), f = await t.user('florist'), c = await t.user('courier');
  for (const who of [mgr, f, c]) {
    assert.equal((await t.call(who, 'GET', '/api/backups')).status, 403);
    assert.equal((await t.call(who, 'POST', '/api/backups')).status, 403);
    assert.equal((await t.call(who, 'GET', '/api/backups/file?key=backup/daily/2026-01-01.json.gz')).status, 403);
  }
  const made = await t.call(owner, 'POST', '/api/backups');
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.equal(made.body.status.ok, true);
  assert.equal(made.body.status.kind, 'manual');
  await t.settle();
  const list = await t.call(owner, 'GET', '/api/backups');
  assert.equal(list.status, 200);
  const manual = list.body.items.find(i => i.kind === 'manual');
  assert.ok(manual && manual.size > 0 && manual.rows > 0);
  const dl = await t.call(owner, 'GET', '/api/backups/file?key=' + encodeURIComponent(manual.key), { json: false });
  assert.equal(dl.status, 200);
  assert.match(dl.headers.get('content-disposition'), /attachment/);
  // backup/-ის გარეთ არაფერი ჩამოიტვირთება (მაგ. ფოტოები)
  for (const bad of ['m/202601/x.jpg', 'backup/../m/x', 'backup/daily/../../x.json.gz', '']) {
    assert.equal((await t.call(owner, 'GET', '/api/backups/file?key=' + encodeURIComponent(bad))).status, 400, bad);
  }
});

test('a failed backup is recorded in the status instead of breaking requests', async () => {
  _resetMemo();
  const t = await makeApp();
  const owner = await t.user('owner');
  t.r2.put = async () => { throw new Error('R2 down'); };
  const r = await t.call(owner, 'GET', '/api/bootstrap');
  assert.equal(r.status, 200);
  await t.settle();
  const s = (await t.call(owner, 'GET', '/api/backups')).body.status;
  assert.equal(s.ok, false);
  assert.match(s.error, /R2 down/);
});

test('backup file turns back into SQL that rebuilds the same data', async () => {
  _resetMemo();
  const t = await makeApp();
  const owner = await t.user('owner');
  await t.call(owner, 'POST', '/api/orders', { body: { number: '1042', date: '2026-12-12', price: 120, note: "ვარდები 'წითელი'", items: [] } });
  const st = await runBackup(t.env, 'manual');
  const dump = JSON.parse(gunzipSync(await (await t.r2.get(st.key)).arrayBuffer()).toString());
  const db = new DatabaseSync(':memory:');
  db.exec(toSql(dump));
  for (const [name, n] of Object.entries(dump.counts)) assert.equal(db.prepare(`SELECT COUNT(*) n FROM "${name}"`).get().n, n, name);
  assert.equal(db.prepare(`SELECT note FROM orders WHERE number = '1042'`).get()?.note, dump.data.orders.find(o => o.number === '1042')?.note);
  assert.throws(() => toSql({ format: 'other' }));
});
