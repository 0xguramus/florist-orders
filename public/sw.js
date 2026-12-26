// FLOWTRACKER service worker. /api/* ყოველთვის ქსელიდან მოდის: მონაცემები აქ არასოდეს ინახება.
// მთავარი გვერდის ჩარჩო (HTML) ყველასთვის ერთნაირია და მონაცემებს არ შეიცავს, ამიტომ ტელეფონში ინახება და აპი ქსელის ლოდინის გარეშე იხსნება.
// ახალი ვერსია: CACHE-ის ნომერი = ?v=N (ტესტი ამოწმებს). install ჯერ ახალ ჩარჩოს და მის ფაილებს ბოლომდე იწერს, მერე ცვლის ძველს;
// გახსნილ გვერდს install.js გადატვირთავს, როცა ეს არაფერს აფუჭებს. გასვლისას ჩარჩოც იშლება (app.js, clearCache).
// გამონაკლისი ფოტოებია (იხ. PHOTOS). საცავის ორიგინალები, ვიდეოები და Range მოთხოვნები არასოდეს იქეშება.
const CACHE = 'ft-static-v51';
async function saveShell() {
  const c = await caches.open(CACHE), res = await fetch('/', { cache: 'no-store', credentials: 'same-origin' });
  if (!res.ok || res.redirected || !/text\/html/.test(res.headers.get('content-type') || '')) return;   // გასულია: შესვლის გვერდს ჩარჩოდ არ ვინახავთ
  const files = new Set([...(await res.clone().text()).matchAll(/(?:src|href)="(\/[^"]+\?v=\d+|\/fonts\/[^"]+)"/g)].map(m => m[1]));
  await Promise.all([...files].map(async f => (await c.match(f)) || c.add(f)));   // ჯერ ფაილები, ბოლოს ჩარჩო: ნახევრად ჩაწერილი ვერსია არ გაიხსნება
  await c.put('/', res);
}
self.addEventListener('install', e => e.waitUntil(saveShell().catch(() => {}).then(() => self.skipWaiting())));
// შესვლის მერე გვერდი გვთხოვს ჩარჩოს შენახვას, თუ ჯერ არ არის
self.addEventListener('message', e => { if (e.data?.type === 'shell') e.waitUntil(caches.open(CACHE).then(async c => { if (!await c.match('/')) await saveShell(); }).catch(() => {})); });
self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE && k !== PHOTOS).map(k => caches.delete(k)))).then(() => self.clients.claim())
));
// ფოტოები (ჩატი, დავალებები, ჩეკლისტები, საცავის მინიატურები): ერთხელ ჩატვირთული ტელეფონში რჩება და აპის გახსნისას თავიდან აღარ იწერება.
// ფოტო არასოდეს იცვლება. ინახება მხოლოდ ბოლომდე მოსული ფაილი; თუ კავშირი შუა გზაში გაიჭედა, მოთხოვნა თავიდან იგზავნება. გასვლისას ყველა იშლება (app.js, dropShell).
const PHOTOS = 'ft-photos-v1', KEEP = 160, STALL = 9000, busy = new Map();
const isPhoto = p => /^\/api\/(chat\/messages|tasks|checklists\/items)\/\d+\/photos\/\d+$/.test(p) || /^\/api\/(media\/\d+\/thumb|points\/photos\/\d+)$/.test(p);
async function whole(url) {   // STALL ms-ით გაჩერებული ჩამოტვირთვა წყდება
  const ac = new AbortController(); let t;
  const tick = () => { clearTimeout(t); t = setTimeout(() => ac.abort(), STALL); };
  try {
    tick();
    const res = await fetch(url, { cache: 'no-store', credentials: 'same-origin', signal: ac.signal });
    if (!res.ok) return res;
    const rd = res.body.getReader(), parts = []; let n = 0;
    for (;;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); n += value.length; tick(); }
    const len = Number(res.headers.get('content-length')); if (len && n !== len) throw new Error('short');
    return new Response(new Blob(parts), { headers: { 'content-type': res.headers.get('content-type') || 'image/jpeg', 'content-length': String(n) } });
  } finally { clearTimeout(t); }
}
async function getPhoto(url) {
  const c = await caches.open(PHOTOS), hit = await c.match(url); if (hit) return hit;
  for (let i = 0; ; i++) {
    try {
      const res = await whole(url);
      if (res.ok) { await c.put(url, res.clone()).then(async () => { const ks = await c.keys(); await Promise.all(ks.slice(0, Math.max(0, ks.length - KEEP)).map(k => c.delete(k))); }).catch(() => {}); }   // ადგილი აღარ არის: ფოტო მაინც ჩანს
      return res;
    } catch (e) { if (i === 2) throw e; await new Promise(r => setTimeout(r, 600 * (i + 1))); }
  }
}
function photo(url) {
  if (!busy.has(url)) busy.set(url, getPhoto(url).finally(() => busy.delete(url)));
  return busy.get(url).then(r => r.clone());
}
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || req.headers.has('range')) return;
  const url = new URL(req.url);
  if (url.origin === self.location.origin && isPhoto(url.pathname)) { e.respondWith(photo(req.url)); return; }
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  if (req.mode === 'navigate' && url.pathname === '/') { e.respondWith(caches.open(CACHE).then(c => c.match('/')).catch(() => null).then(hit => hit || fetch(req))); return; }
  const cacheable = url.pathname.startsWith('/fonts/') || (/\.(js|css)$/.test(url.pathname) && url.searchParams.has('v'));
  if (!cacheable) return; // /login და დანარჩენი: ჩვეულებრივად, ქსელიდან
  e.respondWith(caches.open(CACHE).then(async c => {
    const hit = await c.match(req);
    if (hit) return hit;
    const res = await fetch(req);
    if (res.ok) c.put(req, res.clone());
    return res;
  }));
});

// ---- შეტყობინებები ტელეფონზე ----
// iPhone-ზე ყოველ მიღებულ push-ს შეტყობინება უნდა მოჰყვეს, თორემ ნებართვა უქმდება. ამიტომ ვაჩვენებთ მაშინაც, როცა ტექსტი ვერ წავიკითხეთ.
self.addEventListener('push', e => e.waitUntil((async () => {
  let d = null;
  try { d = e.data?.json(); } catch { /* ტექსტი ვერ წავიკითხეთ */ }
  const n = d?.notification || e.notification || e.proposedNotification || {}, data = n.data || {};
  await self.registration.showNotification(n.title || 'FLOWTRACKER', { body: n.body || '', lang: 'ka', icon: '/icon-192.png', badge: '/icon-192.png', tag: n.tag || 'ft', data });
  if (n.app_badge != null) await self.navigator.setAppBadge?.(Number(n.app_badge)).catch(() => {});
  for (const c of await self.clients.matchAll({ type: 'window' })) c.postMessage({ type: 'push', link: data.link });
})()));
// დაჭერა: ღია აპი წინ გამოდის და სწორ ადგილს ხსნის; თუ დახურულია, იხსნება მისამართით /?n=<ბმული>
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const { link, id } = e.notification.data || {};
  e.waitUntil((async () => {
    const open = (await self.clients.matchAll({ type: 'window' })).find(c => new URL(c.url).pathname === '/');
    if (open) {
      try { const w = await open.focus(); (w || open).postMessage({ type: 'open', link, id }); return; } catch { /* ვერ გამოვიდა წინ — ახალი ფანჯარა */ }
    }
    const q = new URLSearchParams(link ? { n: link } : {}); if (id) q.set('nid', id);
    await self.clients.openWindow(link ? `/?${q}` : '/');
  })());
});
