// ტელეფონის მხარე ბრაუზერის გარეშე: push.js (ჩართვა, შეთავაზება, გასვლა) და sw.js (ჩვენება, დაჭერა).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const read = f => readFileSync(new URL('../public/' + f, import.meta.url), 'utf8');
const code = read('push.js'), sw = read('sw.js'), html = read('index.html');
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1';
const tickle = async () => { for (let i = 0; i < 30; i++) await null; await new Promise(r => setImmediate(r)); };

async function page({ standalone = true, supported = true, permission = 'default', answer = 'granted', key = 'BAAA', store = {}, now = 1e12, search = '', has = false } = {}) {
  const el = () => { const h = {}; return { hidden: true, open: false, innerHTML: '', textContent: '', h, addEventListener: (t, f) => { h[t] = f; }, showModal() { this.open = true; }, close() { if (this.open) { this.open = false; h.close?.(); } } }; };
  const els = Object.fromEntries(['#dlg-push', '#push-body', '#btn-push', '#nt-push', '#push-state', '#dlg-more', '#dlg-notif'].map(k => [k, el()]));
  const calls = [], ticks = new Set(), msg = {};
  const mk = () => ({ endpoint: 'https://web.push.apple.com/1', options: {}, toJSON: () => ({ endpoint: 'https://web.push.apple.com/1', keys: { p256dh: 'p', auth: 'a' } }), unsubscribe: async () => { calls.push('unsubscribe'); cur = null; } });
  let cur = has ? mk() : null;
  const reg = { pushManager: { getSubscription: async () => cur, subscribe: async o => { assert.equal(o.userVisibleOnly, true); calls.push('subscribe'); cur = mk(); return cur; } } };
  const Notification = { permission, requestPermission: async () => { calls.push('ask'); return (Notification.permission = answer); } };
  const ctx = {
    $: s => els[s], booted: true, toast: m => calls.push(m), URLSearchParams, atob, btoa, Uint8Array, JSON, Date: { now: () => now }, ApiError: class extends Error {},
    NT: { items: [], unread: 0 }, openFromPush: (l, id) => calls.push(['open', l, id]), loadNotifs: () => calls.push('loadNotifs'), loadChatList() {}, pollThread() {}, maybeSync() {},
    apiRaw: async (p, m, b) => { if (m === 'GET') return { key }; calls.push([m, b.endpoint]); return {}; },
    fetch: async (u, o) => { calls.push([o.method, u]); }, location: { search, pathname: '/' }, history: { state: null, replaceState: (...a) => calls.push(['url', a[2]]) },
    matchMedia: () => ({ matches: standalone }), localStorage: { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = v; } },
    navigator: { userAgent: IPHONE, platform: 'iPhone', maxTouchPoints: 5, standalone, serviceWorker: { ready: Promise.resolve(reg), addEventListener: (t, f) => { msg[t] = f; } } },
    document: { visibilityState: 'visible', body: { dataset: { view: 'orders' } }, querySelector: () => null },
    setInterval: f => { ticks.add(f); return f; }, clearInterval: f => ticks.delete(f),
  };
  ctx.window = supported ? { PushManager: 1, Notification } : {};
  if (supported) ctx.Notification = Notification;
  vm.runInNewContext(code, ctx);
  const tick = async () => { [...ticks].forEach(f => f()); await tickle(); };
  await tick();
  return { els, calls, store, tick, msg, win: ctx.window, press: async a => { els['#push-body'].h.click({ target: { closest: () => ({ dataset: { push: a } }) } }); await tickle(); } };
}

test('opened from the home screen it offers once, asks only on the tap, and registers the phone', async () => {
  const p = await page(); assert.deepEqual(p.calls, []);
  await p.tick(); assert.ok(p.els['#dlg-push'].open); assert.match(p.els['#push-body'].innerHTML, /data-push="on"[\s\S]*data-push="later"/);
  await p.press('on');
  assert.deepEqual(p.calls, ['ask', 'subscribe', ['POST', 'https://web.push.apple.com/1'], 'შეტყობინებები ჩართულია.']);
  assert.ok(!p.els['#dlg-push'].open); assert.equal(p.els['#push-state'].textContent, 'ჩართულია'); assert.ok(p.els['#nt-push'].hidden);
  assert.equal(JSON.parse(p.store['ft:push']).n, undefined);
});

test('"later" hides the offer for 7 days, three times at most', async () => {
  const store = {}, DAY = 864e5; let now = 1e12;
  const visit = async () => { const p = await page({ store, now }); await p.tick(); const s = p.els['#dlg-push'].open; if (s) await p.press('later'); return s; };
  assert.ok(await visit()); now += 6 * DAY; assert.ok(!await visit()); now += 2 * DAY; assert.ok(await visit());
  now += 8 * DAY; assert.ok(await visit()); now += 99 * DAY; assert.ok(!await visit());
});

test('in Safari it points to installing first; a refusal shows where to allow it; without a server key it is hidden', async () => {
  let p = await page({ standalone: false, supported: false }); await p.tick(); assert.ok(!p.els['#dlg-push'].open);
  p.win.openPush(); assert.match(p.els['#push-body'].innerHTML, /data-push="install"/); assert.ok(!p.els['#nt-push'].hidden);
  p = await page({ answer: 'denied' }); await p.tick(); await p.press('on');
  assert.deepEqual(p.calls, ['ask']); assert.match(p.els['#push-body'].innerHTML, /Allow Notifications/);
  p = await page({ key: null }); await p.tick(); assert.ok(p.els['#btn-push'].hidden && !p.els['#dlg-push'].open);
});

test('every opening renews an allowed phone; turning off lasts; signing out forgets the phone', async () => {
  let p = await page({ permission: 'granted', has: true }); assert.deepEqual(p.calls, [['POST', 'https://web.push.apple.com/1']]);
  await p.win.pushOff(); assert.deepEqual(p.calls.slice(1), [['DELETE', '/api/push'], 'unsubscribe']);
  p = await page({ permission: 'granted', has: true }); p.win.openPush(); await p.press('off');
  const q = await page({ permission: 'granted', store: p.store }); await q.tick(); assert.deepEqual(q.calls, []); assert.ok(!q.els['#dlg-push'].open);
});

test('opened by a notification it goes to the right place and cleans the address', async () => {
  const p = await page({ search: '?n=order%3A12&nid=7', permission: 'granted', has: true });
  assert.deepEqual(p.calls.slice(0, 2), [['url', '/'], ['open', 'order:12', 7]]);
  p.msg.message({ data: { type: 'open', link: 'shift:2026-12-25', id: 9 } }); assert.deepEqual(p.calls.at(-1), ['open', 'shift:2026-12-25', 9]);
});

test('service worker: always shows something, sets the badge; a tap focuses the open app or opens it', async () => {
  const h = {}, shown = [], posted = [], opened = []; let badge, wins = [{ url: 'https://x.example/', focus: async () => {}, postMessage: m => posted.push(m) }];
  const self = { addEventListener: (t, f) => { h[t] = f; }, skipWaiting() {}, location: { origin: 'https://x.example' }, registration: { showNotification: async (t, o) => { shown.push([t, o]); } },
    navigator: { setAppBadge: async n => { badge = n; } }, clients: { matchAll: async () => wins, openWindow: async u => { opened.push(u); }, claim() {} } };
  vm.runInNewContext(sw, { self, caches: {}, URL, URLSearchParams, Number });
  const fire = async (t, e) => { let p; h[t]({ ...e, waitUntil: x => { p = x; } }); await p; };
  await fire('push', { data: { json: () => ({ web_push: 8030, notification: { title: 'ახალი გაყიდვა', body: 'ნინო: 3 × ვარდი', tag: 'n5', app_badge: '2', data: { link: 'order:1', id: 5 } } }) } });
  assert.equal(shown[0][0], 'ახალი გაყიდვა'); assert.equal(shown[0][1].tag, 'n5'); assert.equal(badge, 2); assert.equal(posted[0].type, 'push');
  await fire('push', { data: { json() { throw new Error('x'); } } }); assert.equal(shown[1][0], 'FLOWTRACKER');
  const notification = { data: { link: 'order:1', id: 5 }, close() {} };
  await fire('notificationclick', { notification }); assert.deepEqual({ ...posted.at(-1) }, { type: 'open', link: 'order:1', id: 5 });
  wins = []; await fire('notificationclick', { notification }); assert.deepEqual(opened, ['/?n=order%3A1&nid=5']);
});

test('every #id used by push.js is on the page', () => {
  for (const [, id] of code.matchAll(/\$\('#([\w-]+)'\)/g)) assert.ok(html.includes(`id="${id}"`), id);
});
