// ფოტოები: მსუბუქი ვერსია სიებისთვის, ორიგინალი გახსნისას; ტელეფონში ერთხელ ჩატვირთული რჩება (sw.js)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { makeApp, JPEG } from './helpers/app.js';

const SMALL = new Uint8Array([...JPEG.slice(0, 6), 9, 9]), both = new Uint8Array([...JPEG, ...SMALL]);
const up = (t, who, path, body, q = '') => t.call(who, 'POST', `${path}/photos?name=a.jpg&type=image%2Fjpeg&w=10&h=10${q}`, { body, headers: { 'content-type': 'image/jpeg' } });
const bytes = async (t, who, url, headers) => { const r = await t.call(who, 'GET', url, { json: false, headers }); return { status: r.status, type: r.headers.get('content-type'), etag: r.headers.get('etag'), b: [...new Uint8Array(await r.res.arrayBuffer())] }; };

test('chat, task and checklist photos carry a light version; the original stays as sent', async () => {
  const t = await makeApp(), owner = await t.user('owner'), a = await t.user('florist');
  const m = (await t.call(a, 'POST', '/api/chat/messages', { body: { ch: 'all', body: '', withPhotos: true } })).body.message;
  const task = (await t.call(a, 'POST', '/api/tasks', { body: { title: 'x' } })).body.task, item = (await t.call(a, 'GET', '/api/checklists')).body.runs[0].items[0];
  for (const p of [`/api/chat/messages/${m.id}`, `/api/tasks/${task.id}`, `/api/checklists/items/${item.id}`]) {
    const r = await up(t, a, p, both, `&t=${SMALL.length}`); assert.equal(r.status, 201, p); const url = `${p}/photos/${r.body.photo.id}`;
    const full = await bytes(t, owner, url), small = await bytes(t, owner, url + '?s=1');
    assert.deepEqual(full.b, [...JPEG], p); assert.deepEqual(small.b, [...SMALL], p); assert.equal(small.type, 'image/jpeg'); assert.notEqual(full.etag, small.etag);
    const again = await bytes(t, owner, url + '?s=1', { 'if-none-match': `W/${small.etag}` }); assert.equal(again.status, 304); assert.equal(again.b.length, 0);
    assert.equal((await t.db.prepare('SELECT size FROM media WHERE id = ?').bind(r.body.photo.id).first()).size, JPEG.length);
    assert.equal((await t.call(null, 'GET', url + '?s=1')).status, 401);
  }
  assert.equal((await t.call(owner, 'GET', '/api/chat/messages?ch=all')).body.messages[0].photos[0].s, true);
  assert.equal(t.r2.keys('t/').length, 3);
  assert.equal((await t.call(a, 'DELETE', `/api/chat/messages/${m.id}`)).status, 200); assert.equal(t.r2.keys('t/').length, 2); assert.equal(t.r2.keys('m/').length, 2);
});

test('photos without a light version, or with a broken one, still work', async () => {
  const t = await makeApp(), a = await t.user('florist'), m = (await t.call(a, 'POST', '/api/chat/messages', { body: { ch: 'all', body: '', withPhotos: true } })).body.message, p = `/api/chat/messages/${m.id}`;
  const cases = [[JPEG, '', [...JPEG]], [both, '&t=99999', [...both]], [both, '&t=-3', [...both]], [new Uint8Array([...JPEG, 1, 2, 3]), '&t=3', [...JPEG]]];
  for (const [body, q, want] of cases) { const r = await up(t, a, p, body, q); assert.equal(r.status, 201); assert.equal(r.body.photo.s, false); assert.deepEqual((await bytes(t, a, `${p}/photos/${r.body.photo.id}?s=1`)).b, want); }
  assert.equal(t.r2.keys('t/').length, 0);
});

// sw.js მოჩვენებითი ქსელითა და საცავით
function phone(net) {
  const h = {}, stores = new Map(), key = u => typeof u === 'string' ? u : u.url;
  const open = async n => { if (!stores.has(n)) stores.set(n, new Map()); const s = stores.get(n); return { match: async u => s.get(key(u))?.clone(), put: async (u, r) => { s.set(key(u), r); }, keys: async () => [...s.keys()].map(url => ({ url })), delete: async u => s.delete(key(u)) }; };
  const caches = { open, keys: async () => [...stores.keys()], delete: async k => stores.delete(k) };
  const self = { addEventListener: (t, f) => { (h[t] ||= []).push(f); }, skipWaiting() {}, location: { origin: 'https://x.example' }, clients: { claim() {} } };
  const calls = [];
  vm.runInNewContext(readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8').replace('STALL = 9000', 'STALL = 40').replace('600 * (i + 1)', '1'),
    { self, caches, URL, URLSearchParams, Number, Response, Blob, AbortController, setTimeout, clearTimeout, fetch: (u, o) => { calls.push(u); return net(calls.length, o); } });
  const get = path => { let p = null; for (const f of h.fetch) f({ request: { method: 'GET', url: 'https://x.example' + path, headers: new Headers(), mode: 'no-cors' }, respondWith: x => { p = x; } }); return p; };
  const activate = async () => { let p; h.activate[0]({ waitUntil: x => { p = x; } }); await p; };
  return { get, calls, stores, open, activate };
}
const P = '/api/chat/messages/5/photos/7?s=1', good = () => Promise.resolve(new Response(new Uint8Array([1, 2, 3, 4]), { headers: { 'content-length': '4', 'content-type': 'image/jpeg' } }));
const len = async r => (await (await r).arrayBuffer()).byteLength;

test('a loaded photo stays on the phone and outlives an update of the app', async () => {
  const p = phone(good); assert.deepEqual(await Promise.all([len(p.get(P)), len(p.get(P))]), [4, 4]); assert.equal(await len(p.get(P)), 4); assert.equal(p.calls.length, 1);
  await p.open('ft-static-v1'); await p.activate(); assert.deepEqual([...p.stores.keys()], ['ft-photos-v1']); await len(p.get(P)); assert.equal(p.calls.length, 1);
  for (let i = 0; i < 170; i++) await len(p.get(`/api/tasks/1/photos/${i}?s=1`)); assert.equal(p.stores.get('ft-photos-v1').size, 160);
});

test('a download that stops halfway is started again and never kept half', async () => {
  const p = phone((n, { signal }) => n === 1 ? Promise.resolve(new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array([1, 2])); signal.addEventListener('abort', () => c.error(new Error('abort'))); } }), { headers: { 'content-length': '4' } }))
    : n === 2 ? Promise.resolve(new Response(new Uint8Array([1, 2]), { headers: { 'content-length': '4' } })) : good());
  assert.equal(await len(p.get(P)), 4); assert.equal(p.calls.length, 3); assert.equal(await len(p.stores.get('ft-photos-v1').get('https://x.example' + P).clone()), 4);
  const off = phone(() => Promise.reject(new Error('offline'))); await assert.rejects(off.get(P)); assert.equal(off.stores.get('ft-photos-v1').size, 0);
  const gone = phone(() => Promise.resolve(new Response('', { status: 404 }))); assert.equal((await gone.get(P)).status, 404); assert.equal(gone.stores.get('ft-photos-v1').size, 0); assert.equal(gone.calls.length, 1);
});

test('data, originals and videos are never kept on the phone', () => {
  const p = phone(good); for (const u of ['/api/bootstrap', '/api/chat', '/api/chat/messages?ch=all', '/api/media/5/file', '/api/tasks/5/photos', '/api/media/5']) assert.equal(p.get(u), null, u);
});
