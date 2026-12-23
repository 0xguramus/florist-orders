// FlowApp-ის ყვავილები და მარაგი: მხოლოდ კითხვა, სია თავისით მიჰყვება FlowApp-ს, ძველი ჩანაწერები უცვლელია, გათიშული FlowApp.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeApp } from './helpers/app.js';
import { FakeD1 } from './helpers/fake-d1.js';
import { STOCK_SQL, BOUQUET_SQL } from '../functions/_lib/stock.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
// FlowApp-ის ცხრილების ის ნაწილი, რომელსაც ვკითხულობთ (+ ღირებულების სვეტი, რომელიც გარეთ არ უნდა გავიდეს)
async function flowapp() {
  const db = new FakeD1();
  await db.exec(`CREATE TABLE products (id TEXT PRIMARY KEY, name TEXT, type TEXT, base_unit TEXT, active INTEGER, default_price_tetri INTEGER, deleted_at TEXT);
    CREATE TABLE batches (id TEXT PRIMARY KEY, product_id TEXT, qty_remaining_x10 INTEGER, landed_total_tetri INTEGER, deleted_at TEXT);
    CREATE TABLE allocations (id INTEGER PRIMARY KEY, product_id TEXT, qty_x10 INTEGER, cost_tetri INTEGER, estimated INTEGER);
    CREATE TABLE recipes (id TEXT PRIMARY KEY, name TEXT, default_price_tetri INTEGER, active INTEGER, deleted_at TEXT);
    CREATE TABLE recipe_lines (id TEXT PRIMARY KEY, recipe_id TEXT, product_id TEXT, qty_x10 INTEGER);
    INSERT INTO products VALUES ('p-red','Red 🇪🇨','flower','ღერო',1,777,NULL),('p-red-am','Red 🇦🇲','flower','ღერო',1,777,NULL),('p-spray','Spray 🇦🇲','flower','ღერო',1,777,NULL),
      ('p-expl','Explorer 🇪🇨','flower','ღერო',1,777,NULL),('p-lily','Lilies 🪷','flower','ღერო',1,777,NULL),('p-old','Old','flower','ღერო',0,777,NULL),('p-del','Gone','flower','ღერო',1,777,'x'),('p-box','ყუთი','material','ცალი',1,777,NULL),('p-srv','მიტანა','service','ცალი',1,777,NULL);
    INSERT INTO recipes VALUES ('r1','Classic (10)',777,1,NULL),('r2','Off',777,1,NULL),('r3','Deleted',777,1,'x');
    INSERT INTO recipe_lines VALUES ('l1','r1','p-expl',100),('l2','r1','p-spray',20),('l3','r2','p-old',50),('l4','r3','p-expl',50);
    INSERT INTO batches VALUES ('b1','p-red',120,999,NULL),('b2','p-red',35,999,NULL),('b3','p-red',500,999,'x'),('b4','p-spray',240,999,NULL),('b5','p-expl',500,999,NULL),('b6','p-old',50,999,NULL),('b7','p-box',50,999,NULL);
    INSERT INTO allocations VALUES (1,'p-spray',20,999,1),(2,'p-spray',100,999,0),(3,'p-red-am',30,999,1);`);
  return db;
}
const setup = async () => {
  const STOCK_DB = await flowapp(), t = await makeApp({ STOCK_DB }), owner = await t.user('owner'), florist = await t.user('florist');
  const stock = async (who = florist) => (await t.call(who, 'GET', '/api/stock')).body;
  const list = async (who = florist) => (await t.call(who, 'GET', '/api/bootstrap')).body.flowers.map(f => f.name).sort();
  return { t, owner, florist, stock, list, fa: q => STOCK_DB.exec(q) };
};
const byName = r => Object.fromEntries(r.items.map(p => [p.name, p]));

test('same positions and quantities as FlowApp: active, no services, live batches minus sales without a batch, never below zero', async () => {
  const { stock } = await setup();
  const q = Object.fromEntries((await stock()).items.map(p => [p.name, p.qty]));
  assert.deepEqual(q, { 'Red 🇪🇨': 15.5, 'Red 🇦🇲': 0, 'Spray 🇦🇲': 22, 'Explorer 🇪🇨': 50, 'Lilies 🪷': 0, 'ყუთი': 5 });
});

test('no costs or prices leave the server; signed-out people get nothing', async () => {
  const { t, stock } = await setup();
  const r = await stock();
  assert.deepEqual(Object.keys(r).sort(), ['at', 'bouquets', 'connected', 'items']);
  for (const p of r.items) assert.deepEqual(Object.keys(p).sort(), ['flowerId', 'name', 'qty', 'unit']);
  assert.ok(!/999|777|tetri/.test(JSON.stringify({ ...r, at: '' })));
  assert.equal((await t.call(null, 'GET', '/api/stock')).status, 401);
});

test('the pick list is FlowApp’s: names as they are there, our old list is no longer offered but stays in the database', async () => {
  const { t, stock, list } = await setup();
  assert.ok((await list()).includes('ვარდი წითელი'));          // FlowApp-ის პირველ წაკითხვამდე ძველი სია ჩანს
  await stock();
  assert.deepEqual(await list(), ['Explorer 🇪🇨', 'Lilies 🪷', 'Red 🇦🇲', 'Red 🇪🇨', 'Spray 🇦🇲', 'ყუთი'].sort());
  assert.equal((await t.db.prepare(`SELECT active FROM flowers WHERE name = 'ვარდი წითელი'`).first()).active, 1);
});

test('added, renamed, switched off and back on in FlowApp: the list follows by itself and ids do not change', async () => {
  const { t, stock, list, fa } = await setup();
  const id = byName(await stock())['Red 🇪🇨'].flowerId;
  await fa(`INSERT INTO products VALUES ('p-new','Tulips 🇳🇱','flower','ღერო',1,777,NULL); INSERT INTO batches VALUES ('b9','p-new',300,999,NULL); UPDATE products SET name = 'Freedom 🇪🇨' WHERE id = 'p-red'; UPDATE products SET active = 0 WHERE id = 'p-lily'`);
  const r = byName(await stock());
  assert.equal(r['Tulips 🇳🇱'].qty, 30); assert.equal(r['Freedom 🇪🇨'].flowerId, id);
  let l = await list();
  assert.ok(l.includes('Tulips 🇳🇱') && l.includes('Freedom 🇪🇨') && !l.includes('Red 🇪🇨') && !l.includes('Lilies 🪷'));
  await fa(`UPDATE products SET active = 1 WHERE id = 'p-lily'`); await stock();
  assert.ok((await list()).includes('Lilies 🪷'));
  const n = async () => (await t.db.prepare('SELECT COUNT(*) n FROM flowers').first()).n, before = await n();
  await stock(); await Promise.all([stock(), stock()]);
  assert.equal(await n(), before);                                // განმეორებითი კითხვა დუბლს არ ქმნის
});

test('two FlowApp products with one name, and a name we already had', async () => {
  const { t, stock, fa } = await setup();
  const old = await t.db.prepare(`SELECT id FROM flowers WHERE name = 'ტულიფანი'`).first();
  await fa(`INSERT INTO products VALUES ('p-a','Pink','flower','ღერო',1,1,NULL),('p-b','Pink','flower','ღერო',1,1,NULL),('p-t','ტულიფანი','flower','ღერო',1,1,NULL)`);
  const r = await stock(), pink = r.items.filter(p => p.name === 'Pink');
  assert.equal(new Set(pink.map(p => p.flowerId)).size, 2);
  assert.equal(byName(r)['ტულიფანი'].flowerId, old.id);
});

test('old records keep the name they were saved with; a sale here changes nothing in FlowApp', async () => {
  const { t, florist, stock, fa } = await setup();
  const old = await t.db.prepare(`SELECT id FROM flowers WHERE name = 'ვარდი თეთრი'`).first();
  const sell = async (flowerId, qty) => (await t.call(florist, 'POST', '/api/orders', { body: { date: '2026-12-23', price: 10, status: 'delivered', items: [{ flowerId, qty }] } })).body.order;
  const a = await sell(old.id, 5), b = await sell(byName(await stock())['Red 🇪🇨'].flowerId, 80);
  await fa(`UPDATE products SET name = 'Freedom 🇪🇨' WHERE id = 'p-red'`);
  assert.equal(byName(await stock())['Freedom 🇪🇨'].qty, 15.5);
  const got = (await t.call(florist, 'GET', '/api/orders')).body.orders, name = o => got.find(x => x.id === o.id).items[0].name;
  assert.equal(name(a), 'ვარდი თეთრი'); assert.equal(name(b), 'Red 🇪🇨');
});

test('bouquets come as their flowers; deleted ones and ones with a switched-off flower do not', async () => {
  const { stock } = await setup();
  const r = await stock(), id = n => byName(r)[n].flowerId;
  assert.deepEqual(r.bouquets, [{ id: 'r1', name: 'Classic (10)', items: [{ flowerId: id('Explorer 🇪🇨'), qty: 10 }, { flowerId: id('Spray 🇦🇲'), qty: 2 }] }]);
});

test('the list cannot be edited here while it comes from FlowApp', async () => {
  const { t, owner, stock } = await setup();
  const id = (await stock()).items[0].flowerId;
  assert.equal((await t.call(owner, 'POST', '/api/flowers', { body: { name: 'x' } })).status, 409);
  assert.equal((await t.call(owner, 'PUT', `/api/flowers/${id}`, { body: { name: 'x' } })).status, 409);
  assert.equal((await t.call(owner, 'DELETE', `/api/flowers/${id}`)).status, 409);
});

test('no connection: the app keeps working and says so', async () => {
  const off = await makeApp(), o = await off.user('owner');
  assert.equal((await off.call(o, 'POST', '/api/flowers', { body: { name: 'ახალი' } })).status, 201);
  assert.deepEqual((await off.call(o, 'GET', '/api/stock')).body, { connected: false, items: [], bouquets: [] });
  const t = await makeApp({ STOCK_DB: { prepare() { throw new Error('down'); } } }), owner = await t.user('owner');
  const quiet = console.error; console.error = () => {};
  try { assert.equal((await t.call(owner, 'GET', '/api/stock')).status, 503); } finally { console.error = quiet; }
  assert.equal((await t.call(owner, 'GET', '/api/bootstrap')).status, 200);
});

test('FlowApp is touched in one place, only by these SELECTs', () => {
  const walk = d => readdirSync(d).flatMap(n => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : [p]; });
  const src = Object.fromEntries(walk(join(ROOT, 'functions')).map(f => [f.slice(ROOT.length + 1), readFileSync(f, 'utf8')]).filter(([, s]) => /STOCK_DB/.test(s)));
  assert.deepEqual(Object.keys(src).sort(), ['functions/_lib/stock.js', 'functions/api/bootstrap.js', 'functions/api/stock.js']);
  assert.deepEqual(Object.values(src).join('\n').match(/STOCK_DB\s*\.\s*\w+\([^)]*\)/g).sort(), ['STOCK_DB.prepare(BOUQUET_SQL)', 'STOCK_DB.prepare(STOCK_SQL)']);
  for (const q of [STOCK_SQL, BOUQUET_SQL]) { assert.match(q, /^SELECT /); assert.doesNotMatch(q, /\b(INSERT|UPDATE|DELETE|REPLACE|DROP|ALTER|CREATE|PRAGMA)\b|tetri|;/i); }
});
