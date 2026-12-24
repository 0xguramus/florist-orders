// saveFile (app.js): iPhone-ზე გაზიარების ფანჯარა, სხვაგან ჩვეულებრივი ჩამოტვირთვა; აპი არასოდეს გადადის ფაილის გვერდზე
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const js = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const code = js.slice(js.indexOf('/* ---------- ფაილის შენახვა'), js.indexOf("$('#btn-csv').onclick"));
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148', PC = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0.0.0';
const BYTES = new Uint8Array([1, 2, 3, 4]), PHOTO = { name: 'a.jpeg', type: 'image/jpeg', size: 4, url: '/f', dl: '/f?download=1' };
const full = () => new Response(BYTES, { headers: { 'content-length': '4' } }), err = n => Object.assign(new Error(n), { name: n });

function phone({ ua = IPHONE, standalone = true, share = true, active = true, net = full, answers = [] } = {}) {
  const els = {}, shared = [], links = [], calls = [];
  const $ = s => els[s] ||= { textContent: '', hidden: false, open: false, on: {}, removeAttribute() {}, addEventListener(t, f) { this.on[t] = f; }, showModal() { this.open = true; }, close() { this.open = false; this.on.close?.(); } };
  const navigator = { userAgent: ua, platform: '', maxTouchPoints: 5, standalone, userActivation: { get isActive() { return active; } } };
  if (share) Object.assign(navigator, { canShare: d => d.files.length === 1, share: async d => { shared.push(d); const e = answers.shift(); if (e) throw err(e); } });
  const ctx = { $, navigator, matchMedia: () => ({ matches: standalone }), EXT_TYPES: { jpg: 'image/jpeg', jpeg: 'image/jpeg' }, fmtSize: b => b + ' B', location: { host: 'x.example' }, File, Blob, AbortController, Response,
    ApiError: class extends Error { constructor(m, s) { super(m); this.status = s; } }, clearCache: async () => {}, setTimeout, clearTimeout, URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} },
    fetch: async (u, o) => { calls.push([u, o.cache]); return net(calls.length); }, document: { createElement: () => ({ click() { links.push([this.href, this.download]); }, remove() {} }), body: { appendChild() {} } } };
  vm.runInNewContext(code + '\nglobalThis.api = { saveFile, SV };', ctx);
  return { ...ctx.api, $, shared, links, calls, setActive: v => { active = v; }, wait: async f => { for (let i = 0; i < 200 && !f(); i++) await new Promise(r => setTimeout(r, 5)); assert.ok(f()); } };
}

test('iPhone: the original file goes to the share window, nothing else is opened', async () => {
  const p = phone(); p.saveFile(PHOTO); await p.wait(() => p.shared.length);
  assert.deepEqual(Object.keys(p.shared[0]), ['files']); const f = p.shared[0].files[0];   // ტექსტი რომ ახლდეს, Save Image შეიძლება აღარ გამოჩნდეს
  assert.equal(f.name, 'a.jpeg'); assert.equal(f.type, 'image/jpeg'); assert.deepEqual(new Uint8Array(await f.arrayBuffer()), BYTES);
  assert.deepEqual(p.links, []); assert.equal(p.$('#dlg-save').open, false); assert.deepEqual(p.calls, [['/f', 'default']]);
  p.saveFile({ ...PHOTO, name: 'უსახელო' }); await p.wait(() => p.shared.length === 2); assert.equal(p.shared[1].files[0].name, 'უსახელო.jpg');
});

test('iPhone: an expired tap asks for a second one; closing the share window is not an error', async () => {
  for (const o of [{ active: false }, { answers: ['NotAllowedError', 'AbortError'] }]) {
    const p = phone(o); p.saveFile(PHOTO); await p.wait(() => p.SV.state === 'ready'); assert.ok(p.$('#dlg-save').open); assert.equal(p.$('#sv-go').textContent, 'შენახვა');
    const n = p.shared.length; p.setActive(true); p.$('#sv-go').onclick(); await p.wait(() => !p.$('#dlg-save').open); assert.equal(p.shared.length, n + 1); assert.equal(p.SV.file, null);
  }
  const p = phone({ active: false, answers: ['NotAllowedError'] }); p.saveFile(PHOTO); await p.wait(() => p.SV.state === 'ready'); p.$('#sv-go').onclick(); await p.wait(() => p.SV.state === 'bad'); assert.ok(p.$('#sv-msg').textContent);
});

test('iPhone: half a file is never saved; a broken download can be repeated', async () => {
  const half = () => new Response(BYTES.slice(0, 2)), a = phone({ net: n => n === 1 ? half() : full() }); a.saveFile(PHOTO); await a.wait(() => a.shared.length); assert.equal(a.shared[0].files[0].size, 4); assert.deepEqual(a.calls.map(c => c[1]), ['default', 'reload']);
  const p = phone({ net: n => { if (n === 1) throw new TypeError('net'); return full(); } }); p.saveFile(PHOTO); await p.wait(() => p.SV.state === 'bad'); assert.equal(p.shared.length, 0);
  p.$('#sv-go').onclick(); await p.wait(() => p.shared.length); await p.wait(() => !p.$('#dlg-save').open);
  const g = phone({ net: () => new Response('{"error":"აღარ არის"}', { status: 404 }) }); g.saveFile(PHOTO); await g.wait(() => g.SV.state === 'bad'); assert.equal(g.$('#sv-msg').textContent, 'აღარ არის');
});

test('iPhone app without a way to share, or a huge video: it explains and stays', () => {
  for (const [o, f, re] of [[{ share: false }, PHOTO, /iOS/], [{}, { ...PHOTO, type: 'video/mp4', size: 3e8 }, /დიდია/]]) { const p = phone(o); p.saveFile(f); assert.equal(p.SV.state, 'no'); assert.match(p.$('#sv-msg').textContent, re); assert.ok(p.$('#sv-go').hidden); assert.deepEqual(p.links, []); assert.deepEqual(p.calls, []); }
});

test('computers and Android keep the ordinary download', () => {
  const p = phone({ ua: PC, standalone: false }); p.saveFile(PHOTO); assert.deepEqual(p.links, [['/f?download=1', 'a.jpeg']]);
  p.saveFile({ name: 'a.csv', type: 'text/csv', blob: new Blob(['x']) }); assert.deepEqual(p.links[1], ['blob:x', 'a.csv']); assert.equal(p.shared.length, 0);
});

test('every download in the app goes through saveFile', () => {
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.doesNotMatch(html + js, /<a\b[^>]*\sdownload[\s>=]/); assert.equal(js.match(/\.download = /g).length, 1);
});
