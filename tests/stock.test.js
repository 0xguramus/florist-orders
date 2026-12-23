// FlowApp-ის მარაგი: მხოლოდ კითხვა, მხოლოდ სახელი და რაოდენობა, სახელით დაკავშირება და გათიშული FlowApp.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeApp } from './helpers/app.js';
import { FakeD1 } from './helpers/fake-d1.js';
import { STOCK_SQL } from '../functions/_lib/stock.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
// FlowApp-ის ცხრილების ის ნაწილი, რომელსაც ვკითხულობთ (+ ღირებულების სვეტი, რომელიც გარეთ არ უნდა გავიდეს)
async function flowapp() {
  const db = new FakeD1();
  await db.exec(`CREATE TABLE products (id TEXT PRIMARY KEY, name TEXT, type TEXT, base_unit TEXT, active INTEGER, default_price_tetri INTEGER, deleted_at TEXT);
    CREATE TABLE batches (id TEXT PRIMARY KEY, product_id TEXT, qty_remaining_x10 INTEGER, landed_total_tetri INTEGER, deleted_at TEXT);
    CREATE TABLE allocations (id INTEGER PRIMARY KEY, product_id TEXT, qty_x10 INTEGER, cost_tetri INTEGER, estimated INTEGER);
    INSERT INTO products VALUES ('p-red','Red 🇪🇨','flower','ღერო',1,777,NULL),('p-red-am','Red 🇦🇲','flower','ღერო',1,777,NULL),('p-spray','Spray 🇦🇲','flower','ღერო',1,777,NULL),
      ('p-expl','Explorer 🇪🇨','flower','ღერო',1,777,NULL),('p-lily','Lilies 🪷','flower','ღერო',1,777,NULL),('p-old','Old','flower','ღერო',0,777,NULL),('p-del','Gone','flower','ღერო',1,777,'x'),('p-box','ყუთი','material','ცალი',1,777,NULL);
    INSERT INTO batches VALUES ('b1','p-red',120,999,NULL),('b2','p-red',35,999,NULL),('b3','p-red',500,999,'x'),('b4','p-spray',240,999,NULL),('b5','p-expl',500,999,NULL),('b6','p-old',50,999,NULL),('b7','p-box',50,999,NULL);
    INSERT INTO allocations VALUES (1,'p-spray',20,999,1),(2,'p-spray',100,999,0),(3,'p-red-am',30,999,1);`);
  return db;
}
const setup = async () => {
  const STOCK_DB = await flowapp(), t = await makeApp({ STOCK_DB }), owner = await t.user('owner'), florist = await t.user('florist');
  const add = async (name, who = owner, extra = {}) => (await t.call(who, 'POST', '/api/flowers', { body: { name, ...extra } })).body.flower.id;
  const stock = async (who = florist) => (await t.call(who, 'GET', '/api/stock')).body;
  return { t, owner, florist, add, stock, STOCK_DB };
};

test('quantities match FlowApp: live batches minus sales that had no batch, never below zero', async () => {
  const { stock } = await setup();
  const q = Object.fromEntries((await stock()).items.map(p => [p.id, p.qty]));
  assert.deepEqual(q, { 'p-red': 15.5, 'p-red-am': 0, 'p-spray': 22, 'p-expl': 50, 'p-lily': 0 });
});

test('only names and quantities leave the server; signed-out people get nothing', async () => {
  const { t, stock } = await setup();
  const r = await stock();
  assert.deepEqual(Object.keys(r).sort(), ['at', 'connected', 'items', 'links']);
  for (const p of r.items) assert.deepEqual(Object.keys(p).sort(), ['id', 'name', 'qty', 'unit']);
  assert.ok(!/999|777|tetri/.test(JSON.stringify(r)));
  assert.equal((await t.call(null, 'GET', '/api/stock')).status, 401);
});

test('flowers are matched by name only when there is exactly one candidate', async () => {
  const { add, stock } = await setup();
  const red = await add('წითელი, ეკვადორი'), redAm = await add('წითელი, სომხეთი'), spray = await add('სპრეი, სომხეთი'), lily = await add('ლილია'), other = await add('ბისვითი, ეკვადორი');
  let { links } = await stock();
  assert.deepEqual(links, { [red]: 'p-red', [redAm]: 'p-red-am', [spray]: 'p-spray', [lily]: 'p-lily' });
  assert.ok(!(other in links));
  const vague = await add('წითელი');   // ორი ქვეყნის წითელია: საეჭვო არცერთს არ უკავშირდება
  ({ links } = await stock());
  assert.ok(!(vague in links));
});

test('the owner can link and unlink by hand, a florist cannot', async () => {
  const { t, owner, florist, add, stock } = await setup();
  const red = await add('წითელი, ეკვადორი');
  const put = (who, body) => t.call(who, 'PUT', `/api/flowers/${red}`, { body });
  assert.equal((await put(florist, { stockId: 'p-expl' })).status, 403);
  assert.equal((await put(owner, { stockId: 'p-expl' })).status, 200);
  assert.equal((await stock()).links[red], 'p-expl');
  assert.equal((await put(owner, { stockId: '' })).status, 200);
  assert.ok(!(red in (await stock()).links));
  assert.equal((await put(owner, { stockId: "x' OR 1" })).status, 400);
  assert.equal((await t.call(owner, 'GET', '/api/flowers')).body.flowers.find(f => f.id === red).name, 'წითელი, ეკვადორი');
});

test('a florist can bring a new FlowApp flower into the list, and sell more than the stock says', async () => {
  const { t, florist, add, stock } = await setup();
  const id = await add('Explorer 🇪🇨', florist, { stockId: 'p-expl' });
  assert.equal((await stock()).links[id], 'p-expl');
  const r = await t.call(florist, 'POST', '/api/orders', { body: { date: '2026-12-23', price: 10, status: 'delivered', items: [{ flowerId: id, qty: 80 }] } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal((await stock()).items.find(p => p.id === 'p-expl').qty, 50);   // flowtracker-ის გაყიდვა FlowApp-ს არ ცვლის
});

test('no connection: the app keeps working and says so', async () => {
  const off = await makeApp(), o = await off.user('owner');
  assert.deepEqual((await off.call(o, 'GET', '/api/stock')).body, { connected: false, items: [], links: {} });
  const t = await makeApp({ STOCK_DB: { prepare() { throw new Error('down'); } } }), owner = await t.user('owner');
  const quiet = console.error; console.error = () => {};
  try { assert.equal((await t.call(owner, 'GET', '/api/stock')).status, 503); } finally { console.error = quiet; }
  assert.equal((await t.call(owner, 'GET', '/api/bootstrap')).status, 200);
});

test('FlowApp is touched in one place, by one SELECT', () => {
  const walk = d => readdirSync(d).flatMap(n => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : [p]; });
  const users = walk(join(ROOT, 'functions')).filter(f => /STOCK_DB/.test(readFileSync(f, 'utf8'))).map(f => f.slice(ROOT.length + 1)).sort();
  assert.deepEqual(users, ['functions/_lib/stock.js', 'functions/api/stock.js']);
  const uses = users.flatMap(f => readFileSync(join(ROOT, f), 'utf8').match(/STOCK_DB\s*\.\s*\w+\([^)]*\)/g) || []);
  assert.deepEqual(uses, ['STOCK_DB.prepare(STOCK_SQL)']);
  assert.match(STOCK_SQL, /^SELECT /); assert.doesNotMatch(STOCK_SQL, /\b(INSERT|UPDATE|DELETE|REPLACE|DROP|ALTER|CREATE|PRAGMA)\b|tetri|;/i);
});
