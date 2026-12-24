// ფანჯარა „ეკრანზე დაყენება“: რომელ მოწყობილობას რას აჩვენებს და რამდენად ხშირად ამოდის თავისით.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const read = f => readFileSync(new URL('../public/' + f, import.meta.url), 'utf8');
const code = read('install.js'), html = read('index.html');
const IPHONE = v => `Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/${v} Mobile/15E148 Safari/604.1`;
const ANDROID = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36';
const DESKTOP = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

function page({ ua, standalone = false, store = {}, view = 'orders', otherDialog = false, now = 1e12 }) {
  const el = () => { const h = {}; return { hidden: false, open: false, innerHTML: '', h, addEventListener: (t, f) => { h[t] = f; }, showModal() { this.open = true; }, close() { this.open = false; h.close?.(); } }; };
  const els = { '#dlg-install': el(), '#inst-body': el(), '#btn-install': el(), '#dlg-more': el() }, win = {}, ticks = new Set();
  const press = a => els['#inst-body'].h.click({ target: { closest: () => ({ dataset: { inst: a } }) } });
  const ctx = {
    $: s => els[s], booted: true, toast() {}, URL, JSON, location: { origin: 'https://x.example', host: 'x.example' }, Date: { now: () => now },
    navigator: { userAgent: ua, platform: '', maxTouchPoints: 0, standalone }, matchMedia: () => ({ matches: standalone }),
    localStorage: { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = v; } },
    document: { visibilityState: 'visible', body: { dataset: { view } }, querySelector: () => (otherDialog ? {} : null) },
    setInterval: f => { ticks.add(f); return f; }, clearInterval: f => ticks.delete(f),
  };
  ctx.window = { addEventListener: (t, f) => { win[t] = f; } };
  vm.runInNewContext(code, ctx);
  return { els, win, store, press, ctx, tick: () => [...ticks].forEach(f => f()), shown: () => els['#dlg-install'].open, text: () => els['#inst-body'].innerHTML };
}

test('each device gets its own steps', () => {
  const text = o => { const p = page(o); p.ctx.window.openInstall(); return p.text(); };
  assert.match(text({ ua: IPHONE('27.0') }), /i-more"[\s\S]*Share[\s\S]*Add to Home Screen[\s\S]*Open as Web App/);
  assert.doesNotMatch(text({ ua: IPHONE('18.5') }), /i-more"|Open as Web App/);
  assert.match(text({ ua: IPHONE('27.0').replace('Version/27.0', 'CriOS/143.0') }), /მენიუში/);
  assert.match(text({ ua: IPHONE('27.0').replace(/Version\/\S+ /, '').replace(/ Safari\S+/, ' [FBAN/MessengerForiOS]') }), /გახსენით Safari/);
  assert.match(text({ ua: ANDROID }), /Install app/);
  assert.match(text({ ua: DESKTOP }), /ტელეფონით გახსენით/);
});

test('it never shows, and leaves the menu, when opened from the home screen', () => {
  const p = page({ ua: IPHONE('27.0'), standalone: true }); p.tick();
  assert.ok(!p.shown()); assert.ok(p.els['#btn-install'].hidden);
});

test('it waits for the sales list and for other dialogs, and skips computers', () => {
  for (const o of [{ view: 'new' }, { otherDialog: true }, { ua: DESKTOP }]) { const p = page({ ua: IPHONE('27.0'), ...o }); p.tick(); assert.ok(!p.shown(), JSON.stringify(o)); }
});

test('"later" hides it for 7 days, three times at most; "already installed" ends it', () => {
  const store = {}, DAY = 864e5; let now = 1e12;
  const visit = act => { const p = page({ ua: IPHONE('27.0'), store, now }); p.tick(); const s = p.shown(); if (s) act(p); return s; };
  const later = p => p.press('later');
  assert.ok(visit(later)); now += 6 * DAY; assert.ok(!visit(later)); now += 2 * DAY; assert.ok(visit(p => p.els['#dlg-install'].close()));
  now += 8 * DAY; assert.ok(visit(later)); now += 99 * DAY; assert.ok(!visit(later));
  const s2 = {}, p = page({ ua: IPHONE('27.0'), store: s2 }); p.tick(); p.press('have');
  assert.equal(JSON.parse(s2['ft:install']).installed, true); assert.equal(JSON.parse(s2['ft:install']).n, undefined);
});

test('opening it from the menu does not count as a reminder', () => {
  const p = page({ ua: DESKTOP }); p.els['#btn-install'].h.click(); assert.ok(p.shown()); p.els['#dlg-install'].close(); assert.deepEqual(p.store, {});
});

test('Android shows the button only when the browser offers the install, and the button uses it', async () => {
  const p = page({ ua: ANDROID }); p.tick(); assert.ok(!p.shown());
  let asked = 0; p.win.beforeinstallprompt({ preventDefault() {}, prompt() { asked++; }, userChoice: Promise.resolve({ outcome: 'accepted' }) });
  p.tick(); assert.ok(p.shown()); assert.match(p.text(), /data-inst="go"/);
  await p.press('go'); assert.equal(asked, 1); assert.equal(JSON.parse(p.store['ft:install']).installed, true);
});

test('every #id and icon used by install.js is on the page', () => {
  for (const [, id] of code.matchAll(/\$\('#([\w-]+)'\)/g)) assert.ok(html.includes(`id="${id}"`), id);
  for (const [, id] of code.matchAll(/'(i-[\w-]+)'/g)) assert.ok(html.includes(`symbol id="${id}"`), id);
});
