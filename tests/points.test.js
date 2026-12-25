// ფლორისტების ქულები: წესები (compute), უფლებები, ფოტოები, მოხსნა, თვის დამტკიცება. სანამ Boss არ ჩართავს, აპი უცვლელია.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, JPEG } from './helpers/app.js';
import { compute, loadMonth, monthStmts } from '../functions/_lib/points.js';
import { parseCfg, priceOf, saveCfg } from '../functions/_lib/points-cfg.js';
import { ensureRuns } from '../functions/_lib/checklists.js';

const tb = (d, hm) => new Date(`${d}T${hm}:00+04:00`).toISOString().slice(0, 19).replace('T', ' ');   // თბილისის დრო → D1 datetime
const at = (d, hm) => Date.parse(`${d}T${hm}:00+04:00`);
const today = () => new Date(Date.now() + 4 * 3600e3).toISOString().slice(0, 10);
const plus = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const D = '2027-01-20', M = '2027-01', EVE = at(D, '23:59');

// ორი ფლორისტი, გახსნა (12:30) და დახურვა (23:10); თანხა 18 იანვრიდან
async function setup({ start = '2027-01-04' } = {}) {
  const t = await makeApp(), boss = await t.user('owner'), m = await t.user('florist', { name: 'M' }), k = await t.user('florist', { name: 'K' }), q = (s, ...b) => t.db.prepare(s).bind(...b);
  if (start) await saveCfg(t.db, { start, prices: [{ from: start.slice(0, 7), tetri: 50 }] });
  const shift = async (u, d, a, z, { by = boss, made = [d, '09:00'] } = {}) => (await q(`INSERT INTO shifts (user_id, shop, date, start_time, end_time, created_by, created_at, updated_at) VALUES (?, 'mono', ?, ?, ?, ?, ?, ?) RETURNING id`, u.id, d, a, z, by.id, tb(...made), tb(...made)).first()).id;
  // ticks: [[ვინ, დრო], …] — თითო პუნქტი; null — მოუნიშნავი
  const run = async (d, name, due, ticks) => {
    const id = (await q(`INSERT INTO checklist_runs (date, shop, name, due_time, roles) VALUES (?, 'mono', ?, ?, 'owner,florist') RETURNING id`, d, name, due).first()).id, items = [];
    for (const x of ticks) {
      const w = x && (Array.isArray(x[1]) ? x[1] : [d, x[1]]);
      const i = (await q('INSERT INTO checklist_run_items (run_id, position, text, checked, checked_by, checked_at) VALUES (?, 1, ?, ?, ?, ?) RETURNING id', id, 'x', x ? 1 : 0, x ? x[0].id : null, x ? tb(...w) : null).first()).id; items.push(i);
      if (x) await q(`INSERT INTO checklist_log (run_id, item_id, action, user_id, at) VALUES (?, ?, 'check', ?, ?)`, id, i, x[0].id, tb(...w)).run();
    }
    return { id, items };
  };
  const task = async (by, to, due, done) => (await q(`INSERT INTO tasks (title, assignee_id, due_at, status, created_by, completed_by, completed_at) VALUES ('t', ?, ?, ?, ?, ?, ?) RETURNING id`, to.id, due && new Date(at(...due)).toISOString(), done ? 'done' : 'todo', by.id, done ? to.id : null, done ? tb(...done) : null).first()).id;
  const get = async (now = EVE, month = M) => { const c = await loadMonth(t.db, month, now); return { ...c, of: u => c.users.find(x => x.id === u.id), day: (u, d = D) => c.users.find(x => x.id === u.id).days.find(x => x.date === d) }; };
  return { t, boss, m, k, q, shift, run, task, get };
}
const pts = d => d.items.map(i => i.pts);

test('a day gives at most 10: the lists of the shift share 6, whoever ticked; a short and a long shift can earn the same', async () => {
  const { m, k, shift, run, get } = await setup();
  await shift(m, D, '12:00', '22:50'); await shift(k, D, '12:00', '18:00');
  await run(D, 'გახსნა', '12:30', [[k, '12:10'], [k, '12:30']]); await run(D, 'დახურვა', '23:10', [[m, '22:55'], [m, '23:10']]);
  const c = await get();
  assert.deepEqual(pts(c.day(m)), [3, 3]); assert.deepEqual(pts(c.day(k)), [6]); assert.equal(c.day(m).total, c.day(k).total);
  assert.equal(c.of(m).paid.lists, 6); assert.equal(c.of(m).trial.points, 0);
});

test('late, unfinished and Boss-ticked lists; the deadline is the one the list was made with', async () => {
  const { t, boss, m, shift, run, get, q } = await setup();
  await shift(m, D, '12:00', '18:00'); const { id, items } = await run(D, 'გახსნა', '12:30', [[m, '12:10'], [m, '12:31']]);
  assert.deepEqual(pts((await get()).day(m)), [1]);
  await q('UPDATE checklist_run_items SET checked = 0 WHERE id = ?', items[1]).run();
  assert.equal((await get(at(D, '12:00'))).day(m).items[0].state, 'open'); assert.equal((await get()).day(m).items[0].state, 'overdue');
  assert.equal((await get(at(plus(D, 1), '10:00'))).day(m).items[0].state, 'missed');
  await q('UPDATE checklist_run_items SET checked = 1, checked_by = ? WHERE run_id = ?', boss.id, id).run();
  assert.deepEqual((await get()).day(m).items.map(i => [i.pts, i.state]), [[0, 'boss']]);
  assert.ok(t);
});

test('a mistaken untick put right within 10 minutes keeps its time; a later one does not', async () => {
  const { m, shift, run, get, q } = await setup();
  await shift(m, D, '12:00', '18:00'); const { id, items: [i] } = await run(D, 'გახსნა', '12:30', [[m, '12:10']]);
  const log = (a, hm) => q('INSERT INTO checklist_log (run_id, item_id, action, user_id, at) VALUES (?, ?, ?, ?, ?)', id, i, a, m.id, tb(D, hm)).run();
  await log('uncheck', '15:00'); await log('check', '15:05'); assert.deepEqual(pts((await get()).day(m)), [6]);
  await log('uncheck', '16:00'); await log('check', '16:30'); assert.deepEqual(pts((await get()).day(m)), [1]);
});

test('no shift, no list points; a shift a florist writes or changes after the day waits for Boss, one from Boss does not', async () => {
  const { t, boss, m, k, shift, run, get } = await setup();
  await run(D, 'გახსნა', '12:30', [[k, '12:10']]);
  let c = await get(); assert.equal(c.of(k).days.length, 0);
  const sid = await shift(k, D, '12:00', '18:00', { by: k, made: [plus(D, 1), '10:00'] }); await shift(m, D, '12:00', '18:00', { made: [plus(D, 1), '10:00'] });
  c = await get(); assert.deepEqual(c.pending.map(p => p.id), [sid]); assert.equal(c.day(k).total, 0); assert.equal(c.day(m).total, 6);
  await t.db.prepare(`INSERT INTO point_marks (user_id, kind, ref, mark, date, created_at) VALUES (?, 'shift', ?, 'ok', ?, ?)`).bind(k.id, sid, D, tb(plus(D, 1), '11:00')).run();
  c = await get(); assert.equal(c.pending.length, 0); assert.equal(c.day(k).total, 6);
  await t.db.prepare('UPDATE shifts SET updated_at = ?, updated_by = ? WHERE id = ?').bind(tb(plus(D, 1), '12:00'), k.id, sid).run();   // თანხმობის მერე ისევ შეცვალა
  assert.equal((await get()).pending.length, 1); assert.ok(boss);
});

test('tasks: only from Boss, with a deadline, on top of the ten; own tasks and tasks without a deadline give nothing', async () => {
  const { boss, m, k, task, get } = await setup();
  await task(boss, m, [D, '18:00'], [D, '17:59']); await task(boss, m, [D, '18:00'], [D, '18:30']); await task(m, m, [D, '18:00'], [D, '12:00']); await task(boss, m, null, [D, '12:00']); await task(k, k, [D, '18:00'], [D, '12:00']);
  await task(boss, k, [D, '23:59']);
  const c = await get(at(D, '20:00'));
  assert.deepEqual(pts(c.day(m)), [5, 1]); assert.equal(c.day(m).base, 0); assert.deepEqual(c.day(k).items.map(i => i.state), ['open']);
  assert.equal((await get(at('2027-02-03', '10:00'))).day(k), undefined);   // ღია დავალება გასულ თვეში არ ჩანს
});

test('trial days are shown but never become money; days before the start do not exist; months stay apart', async () => {
  const { m, shift, run, get } = await setup();
  for (const d of ['2027-01-03', '2027-01-04', '2027-01-17', '2027-01-18']) { await shift(m, d, '12:00', '18:00'); await run(d, 'გახსნა', '12:30', [[m, '12:10']]); }
  const c = await get(at('2027-01-31', '12:00')), u = c.of(m);
  assert.deepEqual(u.days.map(d => [d.date, d.trial]), [['2027-01-18', false], ['2027-01-17', true], ['2027-01-04', true]]);
  assert.equal(u.trial.points, 12); assert.equal(u.paid.points, 6);
  assert.equal((await get(at('2027-02-02', '12:00'), '2027-02')).of(m).days.length, 0);
});

test('nothing changes while points are off: no extra photo items, no menu data, no counting', async () => {
  const { t, boss, m } = await setup({ start: null }), b = (await t.call(m, 'GET', '/api/bootstrap')).body;
  assert.equal(b.points, null); assert.ok(b.checklists.runs.length); assert.ok(b.checklists.runs.every(r => r.items.every(i => !i.spot)));
  assert.deepEqual((await t.call(boss, 'GET', '/api/points')).body, { on: false });
  assert.equal((await t.call(m, 'POST', '/api/points/photos?bouquet=A&name=a.jpg&type=image/jpeg', { body: JPEG })).status, 409);
});

test('once on, each new list asks for one photo picked at random; existing lists stay as they were', async () => {
  const { t } = await setup({ start: '2027-02-01' });
  await ensureRuns(t.db, '2027-01-31'); await ensureRuns(t.db, '2027-02-01'); await ensureRuns(t.db, '2027-02-01');
  const n = async d => (await t.db.prepare('SELECT r.id, SUM(i.spot) AS s, SUM(i.photo_required) AS p FROM checklist_runs r JOIN checklist_run_items i ON i.run_id = r.id WHERE r.date = ? GROUP BY r.id ORDER BY r.id').bind(d).all()).results.map(x => [x.s, x.p]);
  assert.deepEqual(await n('2027-01-31'), [[0, 1], [0, 1]]); assert.deepEqual(await n('2027-02-01'), [[1, 2], [1, 2]]);
});

test('settings: only Boss; the start moves only before it comes; a new price waits for the next month once money counts', async () => {
  const { t, boss, m } = await setup({ start: null }), put = (who, body) => t.call(who, 'PUT', '/api/points/settings', { body }), now = today();
  assert.equal((await put(m, { start: plus(now, 1) })).status, 403);
  for (const start of [plus(now, -1), plus(now, 91), 'x']) assert.equal((await put(boss, { start })).status, 400);
  assert.equal((await put(boss, { tetri: 60 })).status, 409);
  assert.equal((await put(boss, { start: plus(now, 3), tetri: 40 })).status, 200);
  assert.equal((await t.db.prepare(`SELECT COUNT(*) AS n FROM notifications WHERE kind = 'points' AND user_id = ?`).bind(m.id).first()).n, 1);
  assert.equal((await put(boss, { start: null })).status, 200); assert.equal((await t.call(boss, 'GET', '/api/points')).body.on, false);
  await put(boss, { start: now }); assert.equal((await put(boss, { start: plus(now, 5) })).status, 409); assert.equal((await put(boss, { start: null })).status, 409);
  assert.equal((await put(boss, { tetri: 70 })).status, 200); assert.equal((await t.call(boss, 'GET', '/api/points')).body.price, 70);        // მოსინჯვისას მაშინვე
  await saveCfg(t.db, { start: plus(now, -40), prices: [{ from: plus(now, -40).slice(0, 7), tetri: 50 }] });
  await put(boss, { tetri: 100 }); const r = (await t.call(boss, 'GET', '/api/points')).body;
  assert.equal(r.price, 50); assert.equal(r.prices.at(-1).tetri, 100); assert.ok(r.prices.at(-1).from > now.slice(0, 7));
  for (const tetri of [0, 1.5, 1001, 'x']) assert.equal((await put(boss, { tetri })).status, 400);
  const cfg = parseCfg(JSON.stringify({ start: '2026-12-01', prices: [{ from: '2026-12', tetri: 50 }, { from: '2027-02', tetri: 80 }] }));
  assert.deepEqual(['2026-12', '2027-01', '2027-02', '2027-09'].map(x => priceOf(cfg, x)), [50, 50, 80, 80]);
});

async function live() {   // ნამდვილი დღევანდელი დღე, მთელი დღის ცვლით
  const x = await setup({ start: null }), now = today();
  await saveCfg(x.t.db, { start: plus(now, -20), prices: [{ from: plus(now, -20).slice(0, 7), tetri: 50 }] });
  await x.shift(x.m, now, '00:00', '23:59'); await x.shift(x.k, now, '00:00', '23:59');
  const up = (who, n, bouquet = 'Misty') => x.t.call(who, 'POST', `/api/points/photos?bouquet=${encodeURIComponent(bouquet)}&name=a.jpg&type=image/jpeg`, { body: new Uint8Array([...JPEG, n]) });
  const mine = async who => (await x.t.call(who, 'GET', '/api/points')).body;
  return { ...x, now, up, mine };
}

test('bouquet photos: two a day, never the same one twice, seen only by their florist and Boss, outside the shared storage', async () => {
  const { t, boss, m, k, up, mine } = await live();
  const a = await up(m, 1); assert.equal(a.status, 201, JSON.stringify(a.body)); const id = a.body.photo.id, pid = (await mine(m)).users[0].days[0].items.find(i => i.kind === 'photo').ref;
  assert.equal((await up(k, 1)).status, 409); assert.equal((await up(m, 2, '  ')).status, 400); assert.equal((await up(m, 2)).status, 201);
  assert.equal((await up(m, 3)).status, 409); assert.equal((await up(boss, 4)).status, 403);
  for (const [who, s] of [[m, 200], [boss, 200], [k, 404]]) assert.equal((await t.call(who, 'GET', `/api/points/photos/${pid}`)).status, s);
  assert.equal((await t.call(k, 'DELETE', `/api/points/photos/${pid}`)).status, 404);
  assert.equal((await t.call(boss, 'GET', '/api/media')).body.items.length, 0); assert.equal((await t.call(boss, 'GET', `/api/media/${id}/file`)).status, 404);
  assert.equal((await t.db.prepare(`SELECT group_concat(DISTINCT user_id) AS u FROM notifications WHERE kind = 'points'`).first()).u, String(boss.id));   // მეორე ფლორისტს არ ეცნობება
  const before = t.r2.store?.size; assert.equal((await t.call(m, 'DELETE', `/api/points/photos/${pid}`)).status, 200); if (before) assert.ok(t.r2.store.size < before);
  assert.equal((await up(m, 1)).status, 201);
});

test('a florist gets only their own points, not even the other\'s name; Boss gets both', async () => {
  const { t, boss, m, k, up, mine } = await live(); await up(m, 1); await up(k, 2);
  const r = await mine(m); assert.deepEqual(r.users.map(u => u.id), [m.id]); assert.equal(r.pending, undefined); assert.doesNotMatch(JSON.stringify(r), /"K"/);
  assert.deepEqual((await mine(boss)).users.map(u => u.id), [m.id, k.id]);
  for (const [me, p, body] of [['POST', 'marks', {}], ['DELETE', 'marks/1'], ['POST', 'months', {}], ['DELETE', 'months/2027-01'], ['PUT', 'settings', {}]]) assert.equal((await t.call(m, me, `/api/points/${p}`, { body })).status, 403, p);
  assert.equal((await t.call(null, 'GET', '/api/points')).status, 401); assert.equal((await t.call(m, 'GET', '/api/points?month=2027-13')).status, 400);
});

test('Boss takes a point back with a reason and gives it back; only the florist concerned is told', async () => {
  const { t, boss, m, k, now, up, mine } = await live(); await up(m, 1);
  const ref = (await mine(m)).users[0].days[0].items.find(i => i.kind === 'photo').ref, mark = x => t.call(boss, 'POST', '/api/points/marks', { body: { userId: m.id, kind: 'photo', ref, date: now, reason: 'არ ჩანს', ...x } });
  assert.equal((await mark({ reason: ' ' })).status, 400); assert.equal((await mark({ userId: k.id })).status, 404); assert.equal((await mark({ ref: 999 })).status, 404);
  assert.equal((await mark()).status, 200); assert.equal((await mark()).status, 409);
  let i = (await mine(m)).users[0].days[0].items.find(x => x.ref === ref && x.kind === 'photo'); assert.deepEqual([i.pts, i.state, i.reason, i.lost], [0, 'void', 'არ ჩანს', 2]);
  const told = async () => (await t.db.prepare(`SELECT DISTINCT user_id FROM notifications WHERE kind = 'points' AND actor_id = ?`).bind(boss.id).all()).results.map(r => r.user_id); assert.deepEqual(await told(), [m.id]);
  assert.equal((await t.call(m, 'DELETE', `/api/points/photos/${ref}`)).status, 403);
  await up(m, 2); assert.equal((await up(m, 3)).status, 201);   // მოხსნილის ადგილი თავისუფალია
  assert.equal((await t.call(boss, 'DELETE', `/api/points/marks/${i.markId}`)).status, 200);
  assert.equal((await mine(m)).users[0].days[0].items.filter(x => x.kind === 'photo').reduce((a, x) => a + x.pts, 0), 4);   // დაბრუნების მერეც ორი ითვლება
  const old = plus(now, -4); await t.db.prepare(`INSERT INTO tasks (title, assignee_id, due_at, status, created_by, completed_by, completed_at) VALUES ('o', ?, ?, 'done', ?, ?, ?)`).bind(m.id, new Date(at(old, '20:00')).toISOString(), boss.id, m.id, tb(old, '12:00')).run();
  const tid = (await t.db.prepare(`SELECT id FROM tasks WHERE title = 'o'`).first()).id; assert.equal((await mark({ kind: 'task', ref: tid, date: old })).status, 409);
});

test('the month: approved only when it is over, frozen after that, each florist told without the amount', async () => {
  const { t, boss, m, k, q } = await setup({ start: null }), now = today(), first = now.slice(0, 7) + '-01', d = plus(first, -1), month = d.slice(0, 7);
  await saveCfg(t.db, { start: plus(first, -30), prices: [{ from: plus(first, -30).slice(0, 7), tetri: 50 }] });
  await q(`INSERT INTO tasks (title, assignee_id, due_at, status, created_by, completed_by, completed_at) VALUES ('a', ?, ?, 'done', ?, ?, ?)`, m.id, new Date(at(d, '20:00')).toISOString(), boss.id, m.id, tb(d, '12:00')).run();
  const post = mo => t.call(boss, 'POST', '/api/points/months', { body: { month: mo } }), get = async (who = boss) => (await t.call(who, 'GET', `/api/points?month=${month}`)).body;
  assert.equal((await post(now.slice(0, 7))).status, 409); assert.equal((await get()).canClose, true); assert.equal((await post(month)).status, 200); assert.equal((await post(month)).status, 409);
  await q(`DELETE FROM tasks WHERE title = 'a'`).run(); const r = await get(m);
  assert.equal(r.users[0].amount, 250); assert.equal(r.users[0].paid.points, 5); assert.ok(r.closed);
  const n = (await t.db.prepare(`SELECT user_id, title, body FROM notifications WHERE kind = 'points' ORDER BY user_id`).all()).results; assert.deepEqual(n.map(x => x.user_id), [m.id, k.id]); assert.doesNotMatch(JSON.stringify(n), /₾|250|2\.5/);
  assert.equal((await t.call(boss, 'POST', '/api/points/marks', { body: { userId: m.id, kind: 'task', ref: 1, date: d, reason: 'x' } })).status, 409);
  assert.equal((await t.call(boss, 'DELETE', `/api/points/months/${month}`)).status, 200); assert.equal((await get()).users[0].amount, 0);
});

test('counting only reads: the database is the same before and after, and one trip is enough', async () => {
  const { t, m, up } = await live(); await up(m, 1);
  for (const s of monthStmts({ prepare: sql => ({ sql, bind() { return this; } }) }, M)) assert.match(s.sql, /^\s*SELECT\b/);
  const dump = async () => JSON.stringify(await Promise.all(['orders', 'order_items', 'write_offs', 'shifts', 'tasks', 'checklist_runs', 'checklist_run_items', 'bouquet_photos', 'point_marks'].map(async x => (await t.db.prepare(`SELECT * FROM ${x}`).all()).results)));
  await t.call(m, 'GET', '/api/bootstrap'); const a = await dump(); for (let i = 0; i < 3; i++) await t.call(m, 'GET', '/api/points'); assert.equal(await dump(), a);
  assert.deepEqual(compute([[], [], [], [], [], [], [], [], [], []], M).users, []);
});
