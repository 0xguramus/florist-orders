// FLOWTRACKER service worker. /api/* ყოველთვის ქსელიდან მოდის: მონაცემები აქ არასოდეს ინახება.
// მთავარი გვერდის ჩარჩო (HTML) ყველასთვის ერთნაირია და მონაცემებს არ შეიცავს, ამიტომ ტელეფონში ინახება და აპი ქსელის ლოდინის გარეშე იხსნება.
// ახალი ვერსია: CACHE-ის ნომერი = ?v=N (ტესტი ამოწმებს). install ჯერ ახალ ჩარჩოს და მის ფაილებს ბოლომდე იწერს, მერე ცვლის ძველს;
// გახსნილ გვერდს install.js გადატვირთავს, როცა ეს არაფერს აფუჭებს. გასვლისას ჩარჩოც იშლება (app.js, clearCache).
// საცავის ფაილები (/api/media/*) და Range მოთხოვნები არასოდეს იქეშება: ისინი /api/-ში ხვდება და აქ სრულად გამოტოვებულია.
// Only the shell, versioned static assets (?v=N) and fonts are cached.
const CACHE = 'ft-static-v46';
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
  caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())
));
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || req.headers.has('range')) return;
  const url = new URL(req.url);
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
