'use strict';
/* FLOWTRACKER — მონაცემები Cloudflare D1 ბაზაში ინახება (/api). */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = n => String(n).padStart(2, '0');
const toDateInput = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const MONTHS = ['იანვარი', 'თებერვალი', 'მარტი', 'აპრილი', 'მაისი', 'ივნისი', 'ივლისი', 'აგვისტო', 'სექტემბერი', 'ოქტომბერი', 'ნოემბერი', 'დეკემბერი'];
const dayOf = v => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) ? v : toDateInput(new Date(v));
const dayDate = v => new Date(dayOf(v) + 'T00:00');
const fmtDate = v => { const d = dayDate(v); return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`; };
const nf = v => String(v).replace(/\B(?=(\d{3})+(?!\d))/g, '\u00a0');   // 12130 → 12 130
const money = v => (v == null || v === '') ? '' : nf(Number(v).toFixed(2).replace(/\.00$/, '')) + ' ₾';

/* ---------- API ---------- */
class ApiError extends Error { constructor(msg, status) { super(msg); this.status = status; } }
// ცვლილებების მრიცხველი: ფონური სინქრონიზაცია ახალ ლოკალურ ცვლილებას არ გადააწერს
let mutSeq = 0, inflight = 0;
async function api(path, { method = 'GET', body } = {}) {
  const mut = method !== 'GET';
  if (mut) { inflight++; mutSeq++; }
  try { const d = await apiRaw(path, method, body); if (mut) setTimeout(ptTouch, 0, path); return d; }
  finally { if (mut) { inflight--; mutSeq++; setTimeout(saveCache, 0); } }
}
// კავშირი გაწყდა: ზემოთ ერთი ხაზი ჩნდება, რომ ძველი მონაცემები ახალი არ ეგონოთ
function setNet(ok) {
  const back = ok && !$('#net').hidden;
  $('#net').hidden = ok; document.body.classList.toggle('offline', !ok);
  if (back) chResume();   // გაუგზავნელი შეტყობინებები
}
window.addEventListener('offline', () => setNet(false));
window.addEventListener('online', () => maybeSync(0));
async function apiRaw(path, method, body) {
  let r;
  try {
    r = await fetch('/api/' + path, {
      method, credentials: 'same-origin', cache: 'no-store',
      headers: body !== undefined ? { 'content-type': 'application/json' } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    setNet(false);
    throw new ApiError('ინტერნეტთან კავშირი ვერ მოხერხდა. შეამოწმეთ ინტერნეტი და სცადეთ თავიდან.', 0);
  }
  setNet(true);
  if (r.status === 401) { clearCache().then(() => { location.href = '/login'; }); throw new ApiError('სესია ამოიწურა. შედით თავიდან.', 401); }
  const data = await r.json().catch(() => null);
  if (!r.ok) throw new ApiError(data?.error || `შეცდომა (${r.status}). სცადეთ თავიდან.`, r.status);
  return data;
}

// „ვერ ჩაიტვირთა“ და „ცარიელია“ სხვადასხვა ამბავია: შეცდომისას სია ცარიელს არასოდეს გვიჩვენებს, თავიდან ცდა კი იქვეა
const RETRY = {};
const failed = (key, fn, msg) => { RETRY[key] = fn; return `<div class="fail"><p>${esc(msg || 'ვერ ჩაიტვირთა. სცადეთ თავიდან.')}</p><button type="button" class="btn ghost sm" data-retry="${key}">თავიდან ცდა</button></div>`; };
document.addEventListener('click', e => { const b = e.target.closest('[data-retry]'); if (b) { b.disabled = true; RETRY[b.dataset.retry]?.(); } });
const loading = '<p class="loading" role="status">იტვირთება…</p>';

/* ---------- მონაცემები ---------- */
const db = { flowers: [], orders: [], writeoffs: [], team: [], tasks: [], cl: { date: null, runs: [] }, shifts: { date: null, today: [] }, points: null };
/* ---------- მომხმარებელი და უფლებები (სერვერი მაინც თვითონ ამოწმებს; აქ მხოლოდ ზედმეტი ღილაკები იმალება) ---------- */
let ME = null;
const ROLE_KA = { owner: 'Boss', florist: 'ფლორისტი' };
const nameRole = u => { const r = ROLE_KA[u.role] || u.role; return esc(u.name === r ? r : `${u.name} · ${r}`); };   // „Boss · Boss“ რომ არ გამოვიდეს
const isRole = (...r) => !!ME && r.includes(ME.role);
const isOwner = () => isRole('owner');
const can = {
  get write() { return isRole('owner', 'florist'); },          // გაყიდვების/ჩამოწერების/ფაილების შექმნა და რედაქტირება
  get media() { return isRole('owner', 'florist'); },
  get writeoffs() { return isRole('owner', 'florist'); },
  get flowers() { return isOwner(); },                          // ყვავილების გადარქმევა/წაშლა სიიდან
  get users() { return isOwner(); },
  // წაშლა: მფლობელი — ყველაფერი; ფლორისტი — მხოლოდ საკუთარი (cb = ავტორის id; ძველ ჩანაწერებზე null)
  del: rec => isOwner() || (isRole('florist') && rec.cb != null && rec.cb === ME.id),
};
/* ---------- გაყიდვის მდგომარეობა ---------- */
// ეკრანზე სამია: მოსამზადებელი (new და ძველი შუალედური სტატუსები), გაყიდულია (delivered), გაუქმებულია (cancelled)
const isFinal = st => st === 'delivered' || st === 'cancelled' || st === 'done';   // done — დავალების სტატუსი
const statusKa = st => st === 'delivered' ? 'გაყიდულია' : st === 'cancelled' ? 'გაუქმებულია' : 'მოსამზადებელი';
const statusPill = st => `<span class="st st-${st === 'delivered' ? 'sold' : st === 'cancelled' ? 'cancelled' : 'open'}">${statusKa(st)}</span>`;
const SHORT_M = MONTHS.map(m => m.slice(0, 3));
// ვადის ტექსტი და ფერი: წითელი — გადაცდა, ნარინჯისფერი — 1 საათში იწურება (დასრულებულ ჩანაწერებზე ფერი არ ჩანს)
function dueInfo(o, now = Date.now()) {
  if (!o.dueAt) return null;
  const d = new Date(o.dueAt), t = d.getTime(); if (isNaN(t)) return null;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const day = new Date(d); day.setHours(0, 0, 0, 0);
  const e = o.dueEnd ? new Date(o.dueEnd) : null, end = e && !isNaN(e) ? e.getTime() : null;
  const diff = Math.round((day - today) / 864e5), hm = `${pad(d.getHours())}:${pad(d.getMinutes())}${end ? `–${pad(e.getHours())}:${pad(e.getMinutes())}` : ''}`;
  let text = diff === 0 ? hm : diff === 1 ? `ხვალ ${hm}` : diff === -1 ? `გუშინ ${hm}` : `${d.getDate()} ${SHORT_M[d.getMonth()]} ${hm}`;
  let cls = '';
  if (!isFinal(o.status)) {
    const mins = Math.ceil((t - now) / 60000);
    if ((end ?? t) < now) { cls = 'late'; text += ' · გადაცდა'; }
    else if (mins < 0) { cls = 'soon'; text += ' · ახლა'; }
    else if (mins <= 60) { cls = 'soon'; text += ` · ${mins} წთ`; }
  }
  return { text, cls };
}
const dueChip = o => { const i = dueInfo(o); return i ? `<span class="due ${i.cls}"><svg class="ic"><use href="#i-clock"/></svg>${esc(i.text)}</span>` : ''; };
// მისამართი და „გადასახდელია“ (თუ ასე მონიშნეს: paid === false) ერთ ხაზად
const shortAddr = a => { const t = String(a || '').replace(/\s+/g, ' ').trim(); return t.length > 48 ? t.slice(0, 46) + '…' : t; };
function delivLine(o) {
  const parts = [];
  if (o.address) parts.push(`<span class="dl"><svg class="ic"><use href="#i-pin"/></svg>${esc(shortAddr(o.address))}</span>`);
  if (o.paid === false && o.status !== 'cancelled') parts.push('<span class="unpaid">გადასახდელია</span>');
  return parts.length ? `<div class="dl-line">${parts.join('')}</div>` : '';
}
const telHref = p => 'tel:' + String(p).replace(/[^+0-9]/g, '');
// დღე, რომელსაც ჩანაწერი ეკუთვნის: მოსამზადებელს — მომზადების დღე, გაყიდულს — გაყიდვის თარიღი
const effDay = o => o.dueAt && !isFinal(o.status) ? toDateInput(new Date(o.dueAt)) : dayOf(o.date);
const avatarColor = id => `hsl(${(Number(id) * 67) % 360} 42% 42%)`;
const avatar = (name, id) => `<span class="av" style="background:${avatarColor(id)}" aria-hidden="true">${esc(initial(name))}</span>`;
// ISO ↔ datetime-local (ადგილობრივი დრო)
const toLocalInput = iso => { if (!iso) return ''; const d = new Date(iso); return isNaN(d) ? '' : `${toDateInput(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const fromLocalInput = v => { if (!v) return null; const d = new Date(v); return isNaN(d) ? null : d.toISOString(); };

// „ვინ დაამატა“ (და ვინ შეცვალა, თუ სხვამ)
const whoLine = r => {
  const a = r.cbn ? `დაამატა: ${esc(r.cbn)}` : '', b = r.ubn && r.ub !== r.cb ? `შეცვალა: ${esc(r.ubn)}` : '';
  return a || b ? `<span class="who"><svg class="ic"><use href="#i-user"/></svg>${[a, b].filter(Boolean).join(' · ')}</span>` : '';
};
const sameId = (a, b) => String(a) === String(b);
const flowerName = id => db.flowers.find(f => sameId(f.id, id))?.name;
// ბოლო მონაცემები ამ მოწყობილობაზე ინახება: გვერდი მყისიერად იხსნება, განახლება ფონურად მოდის.
// გასვლისას ან სესიის ამოწურვისას იშლება.
const CACHE_KEY = 'ft:data:v1';
function saveCache() {
  if (!booted) return;
  try { localStorage.setItem(CACHE_KEY, JSON.stringify({ t: Date.now(), me: ME, flowers: db.flowers, flowapp: db.flowapp, orders: db.orders, writeoffs: db.writeoffs, team: db.team, tasks: db.tasks, checklists: db.cl, shifts: db.shifts, points: db.points })); } catch {}
}
function loadCache() {
  try {
    const c = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
    if (c && c.me?.id && [c.flowers, c.orders, c.writeoffs].every(Array.isArray)) return c;
  } catch {}
  return null;
}
function clearCache() {
  try { localStorage.removeItem(CACHE_KEY); localStorage.removeItem(CH_KEY); } catch {}
  return dropShell().catch(() => {});
}
let shellKept = false;
function keepShell() {   // სერვერმა მონაცემები მოგვცა, ანუ შესული ვართ: ჩარჩოს შენახვა შეიძლება, თუ ჯერ არ არის
  if (shellKept || !navigator.serviceWorker) return;
  shellKept = true; navigator.serviceWorker.ready.then(r => r.active?.postMessage({ type: 'shell' })).catch(() => {});
}
// გასვლის მერე მთავარი გვერდი ისევ სერვერმა უნდა მოგვცეს (ანუ შესვლის გვერდზე გადაგვიყვანოს)
async function dropShell() { if (window.caches) for (const k of await caches.keys()) { if (k.startsWith('ft-photos')) await caches.delete(k); else await (await caches.open(k)).delete('/'); } }   // ტელეფონში შენახული ფოტოებიც იშლება
function applyData(d) { if (d.me) ME = d.me; db.flowers = d.flowers; db.flowapp = !!d.flowapp; db.orders = d.orders; db.writeoffs = d.writeoffs; db.team = d.team || []; db.tasks = d.tasks || []; db.cl = d.checklists || { date: null, runs: [] }; db.shifts = d.shifts || { date: null, today: [] }; db.points = d.points || null; }

// ერთი მოთხოვნა (/api/bootstrap) ყველაფრისთვის; შედეგი მხოლოდ მაშინ ვრცელდება, თუ შუალედში ლოკალური ცვლილება არ მომხდარა
let lastSync = 0, syncing = null;
function sync() {
  if (!syncing) {
    const seq = mutSeq;
    syncing = api('bootstrap').then(d => {
      if (seq !== mutSeq || inflight) return; // ძველი პასუხია — შემდეგ ჯერზე
      applyData(d); lastSync = Date.now(); saveCache(); keepShell();
      applyRole(); refreshPicks(); renderCurrent();
     
      if ($('#dlg-cl').open) renderChecklist();
    }).finally(() => { syncing = null; });
  }
  return syncing;
}
// ფონური განახლება, არაუმეტეს maxAge-ში ერთხელ; ქსელის შეცდომა ჩუმად გამოტოვდება
function maybeSync(maxAge = 30000) {
  if (!booted || Date.now() - lastSync < maxAge) return;
  sync().catch(e => { if (e.status && e.status !== 401) toast(e.message); });
}
function renderCurrent() {
  const v = document.body.dataset.view;
  if (v === 'chat') renderChat(); else if (v === 'orders') renderOrders(); else if (v === 'writeoff') renderWriteOffs(); else if (v === 'summary') renderSummary(); else if (v === 'media') mediaEnter(); else if (v === 'staff') renderStaff(); else if (v === 'tasks') renderTasks(); else if (v === 'shifts') loadShifts(); else if (v === 'calendar') renderCalendar(); else if (v === 'activity') { renderActivity(); loadActivity(); } else if (v === 'automations') { renderAutomations(); loadAutomations(); } else if (v === 'dash') loadDash(); else if (v === 'points') { renderPoints(); ptLoad(10000); }
}

/* ---------- პერიოდის ფილტრი (შეჯამება და ისტორიები) ---------- */
const RANGE_PRESETS = [['today', 'დღეს'], ['week', '7 დღე'], ['month', 'ეს თვე'], ['custom', 'სხვა']];
// el-ში ააწყობს ჩიპებს და თარიღის ველებს; withAll — დამატებითი „ყველა“ (ისტორიისთვის)
function makeRange(el, { initial = 'today', withAll = false, onChange }) {
  const presets = withAll ? [['all', 'ყველა'], ...RANGE_PRESETS] : RANGE_PRESETS;
  let mode = initial;
  el.innerHTML = `
    <div class="chips" role="tablist" aria-label="პერიოდი">${presets.map(([k, t]) =>
      `<button type="button" class="chip${k === mode ? ' active' : ''}" role="tab" aria-selected="${k === mode}" data-range="${k}">${t}</button>`).join('')}</div>
    <div class="grid2 card custom-range" hidden>
      <label>საწყისი თარიღი<input class="r-from" type="date"></label>
      <label>საბოლოო თარიღი<input class="r-to" type="date"></label>
    </div>`;
  const from = $('.r-from', el), to = $('.r-to', el), custom = $('.custom-range', el);
  $$('.chip', el).forEach(c => c.addEventListener('click', () => {
    mode = c.dataset.range;
    $$('.chip', el).forEach(x => { x.classList.toggle('active', x === c); x.setAttribute('aria-selected', x === c); });
    if (mode === 'custom' && !from.value) {
      const d = new Date(); to.value = toDateInput(d); d.setDate(d.getDate() - 6); from.value = toDateInput(d);
    }
    custom.hidden = mode !== 'custom';
    onChange();
  }));
  [from, to].forEach(i => i.addEventListener('change', onChange));
  function bounds() {
    const start = new Date(); start.setHours(0, 0, 0, 0);
    const end = new Date(start); end.setDate(end.getDate() + 1);
    if (mode === 'all') return [new Date(-8.64e15), new Date(8.64e15)];
    if (mode === 'week') start.setDate(start.getDate() - 6);
    if (mode === 'month') start.setDate(1);
    if (mode === 'custom') {
      const s = from.value ? new Date(from.value + 'T00:00') : new Date(-8.64e15);
      const e = to.value ? new Date(to.value + 'T00:00') : new Date(8.64e15); if (to.value) e.setDate(e.getDate() + 1);
      return [s, e];
    }
    return [start, end];
  }
  return {
    get mode() { return mode; },
    has(rec) { const [s, e] = bounds(); const d = dayDate(rec.date); return d >= s && d < e; },
    // CSV ფაილის სახელისთვის
    slug() {
      if (mode === 'all') return 'sruli';
      const [s, e] = bounds(); const last = new Date(e); last.setDate(last.getDate() - 1);
      const a = s.getFullYear() > 1900 ? toDateInput(s) : '', b = e.getFullYear() < 9000 ? toDateInput(last) : '';
      return a === b ? a : [a, b].filter(Boolean).join('_') || 'sruli';
    },
  };
}
const ordersRange = makeRange($('#range-orders'), { initial: 'all', withAll: true, onChange: () => { OL.shown = OL_PAGE; renderOrders(); } });
const summaryRange = makeRange($('#range-summary'), { initial: 'today', onChange: () => renderSummary() });

// ეკრანი ორი თითით არ იზუმება. Safari viewport-ის აკრძალვას არ ითვალისწინებს, ამიტომ pinch-ს აქაც ვაჩერებთ (CSS-ში touch-action-იც ამას აკეთებს)
for (const t of ['gesturestart', 'gesturechange']) document.addEventListener(t, e => e.preventDefault(), { passive: false });

/* ---------- ნავიგაცია ---------- */
// ქვედა პანელზე მხოლოდ ყოველდღიური საქმეა; დანარჩენი „მეტშია“. სათაური ერთ ადგილას, ზედა ზოლშია
const TITLES = { orders: 'გაყიდვები', new: 'ახალი გაყიდვა', writeoff: 'ჩამოწერა', summary: 'ანგარიში', dash: 'ანგარიში', chat: 'ჩატი', tasks: 'დავალებები', media: 'ფოტოები და ვიდეოები', shifts: 'ცვლები', calendar: 'კალენდარი', activity: 'ვინ რა გააკეთა', automations: 'ავტომატიზაცია', staff: 'თანამშრომლები', points: 'ქულები' };
const OWNER_VIEWS = ['dash', 'activity', 'automations'];
const canSee = v => !((v === 'staff' && !can.users) || (v === 'media' && !can.media) || ((v === 'writeoff' || v === 'summary') && !can.writeoffs) || (v === 'new' && !can.write) || (v === 'points' && !isOwner() && !db.points) || (OWNER_VIEWS.includes(v) && !isOwner()));
const setTitle = t => { const h = $('#hd-title'); h.textContent = t; h.classList.toggle('long', t.length > 11); };   // გრძელი სათაური უფრო წვრილია და ორ ხაზად ეტევა ღილაკების გვერდით
const setSub = view => { const now = new Date(), sub = $('#hd-sub'); sub.hidden = view !== 'orders'; sub.textContent = `${WEEKDAY_KA[now.getDay()]}, ${now.getDate()} ${MONTHS[now.getMonth()]}`; };
let backView = 'orders', backY = 0;   // საიდან გაიხსნა ფორმა და სად იყო გვერდი
function show(view) {
  if (!TITLES[view] || !canSee(view)) view = 'orders';
  const from = document.body.dataset.view;
  if (view === 'new' && from && from !== 'new') { backView = from; backY = window.scrollY; }
  setTitle(TITLES[view]);
  setSub(view);
  $('#new-back').hidden = view !== 'new';
  const tabOf = ['orders', 'new', 'chat', 'writeoff'].includes(view) ? view : 'more';
  $$('.tab').forEach(t => t.classList.toggle('active', t.dataset.view === tabOf));
  $$('.view').forEach(v => v.classList.toggle('active', v.id === 'view-' + view));
  document.body.dataset.view = view;
  if (view !== 'chat') document.body.classList.remove('in-thread');
  if (view === 'summary' || view === 'dash') renderRepSeg();
  renderCurrent(); // მეხსიერებიდან, მყისიერად
  if (view === 'media') { MEDIA.err = ''; if (MEDIA.loaded && Date.now() - MEDIA.at > 120000) loadMedia(true); }
  window.scrollTo(0, 0);
  maybeSync(); if (usesStock(view)) loadStock();
}
$$('.tab').forEach(t => t.addEventListener('click', () => {
  const v = t.dataset.view;
  if (v === 'more') openMore(); else if (v === 'chat') openChat('all'); else show(v);   // ჩატის ღილაკი პირდაპირ მთავარ ჩატს ხსნის
}));
function openMore() {
  $$('#dlg-more [data-go]').forEach(b => { b.hidden = !canSee(b.dataset.go); });
  $$('#dlg-more [data-act]').forEach(b => { b.hidden = !isOwner(); });
  $$('#dlg-more .more-g').forEach(g => { g.hidden = !$$('button:not([hidden])', g).length; });
  $('#more-x').open = false;
  $('#dlg-more').showModal();
}
$('#dlg-more').addEventListener('click', e => {
  const b = e.target.closest('[data-go]'); if (!b) return;
  $('#dlg-more').close();
  show(b.dataset.go);
});
// „მეტის“ ნიშანი: ჩემი ღია დავალებები. წაუკითხავ ჩატს თავისი ღილაკი აჩვენებს
function updateMoreBadge() {
  const t = $('#tasks-badge'), b = $('#more-badge');
  b.hidden = t.hidden; b.textContent = t.textContent; b.classList.toggle('late', t.classList.contains('late'));
}
// ანგარიში: მფლობელს ორი ხედი აქვს, პერიოდი და ერთი დღე; ფლორისტს მხოლოდ პერიოდი
function renderRepSeg() {
  const v = document.body.dataset.view;
  $$('[data-rep]').forEach(s => { s.hidden = !isOwner(); s.innerHTML = [['summary', 'პერიოდი'], ['dash', 'ერთი დღე']].map(([k, t]) => `<button type="button" role="tab" data-k="${k}" class="${k === v ? 'active' : ''}" aria-selected="${k === v}">${t}</button>`).join(''); });
}
$$('[data-rep]').forEach(s => s.addEventListener('click', e => { const b = e.target.closest('[data-k]'); if (b) show(b.dataset.k); }));

let toastTimer;
// act: { label, fn } — ღილაკი შეტყობინებაშივე (მაგ. „დაბრუნება“). ღია ფანჯრის დროს შეტყობინება მის შიგნით ჩნდება, თორემ ფონი დაფარავდა
function toast(msg, act) {
  const t = $('#toast'), home = document.activeElement?.closest('dialog[open]') || $$('dialog[open]').pop() || document.body;
  if (t.parentElement !== home) home.append(t);
  t.textContent = msg; t.classList.toggle('has-act', !!act);
  if (act) {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = act.label;
    b.onclick = () => { t.classList.remove('show'); act.fn(); }; t.append(b);
  }
  void t.offsetWidth; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), act ? 6000 : Math.max(2200, msg.length * 60));
}
document.addEventListener('close', e => { const t = $('#toast'); if (e.target.contains?.(t)) document.body.append(t); }, true);

/* ტელეფონის კლავიატურა: რამდენს ფარავს ქვემოდან. ამით „შენახვა“ და ფანჯრები მის ზემოთ რჩება (iPhone გვერდს თვითონ არ ამცირებს) */
if (window.visualViewport) {
  const vv = visualViewport, root = document.documentElement; let lost = 0;
  const field = () => { const e = document.activeElement; return e?.matches('textarea, input:not([type=checkbox], [type=radio], [type=file], [type=button], [type=submit])') ? e : null; };
  // მხოლოდ ზომას ვერ ვენდობით: აპიდან გასვლისას iPhone კლავიატურას ხურავს, მაგრამ ამას ყოველთვის არ გვატყობინებს და ძველი სიმაღლე რჩება.
  // ამიტომ კლავიატურა ღიად ითვლება, მხოლოდ თუ ველიც არჩეულია (400 ms — რომ ველებს შორის გადასვლისას და ღილაკზე დაჭერისას ეკრანი არ შეხტეს)
  const fit = () => {
    const full = root.clientHeight, up = vv.scale < 1.01 && full - vv.height > 120 && (!!field() || Date.now() - lost < 400);
    root.classList.toggle('kb', up);
    root.style.setProperty('--vt', up ? `${Math.max(0, Math.round(vv.offsetTop))}px` : '0px');   // iPhone ველზე დაჭერისას გვერდს ზემოთ სწევს: ჩატის სათაური მაინც ჩანს
    root.style.setProperty('--kb', up ? `${Math.max(0, Math.round(full - vv.height - vv.offsetTop))}px` : '0px');
  };
  vv.addEventListener('resize', fit); vv.addEventListener('scroll', fit);
  document.addEventListener('focusin', () => { for (const t of [400, 900]) setTimeout(fit, t); });   // მაშინვე არა: დაბრუნების შემდეგ ზომა შეიძლება ჯერ ძველი იყოს და ეკრანი კლავიატურამდე შეხტებოდა
  document.addEventListener('focusout', () => { lost = Date.now(); setTimeout(fit, 420); });
  // აპიდან გასვლა ღია კლავიატურით: ველს ვხსნით, რომ დაბრუნებისას ეკრანი სრული იყოს და არა კლავიატურისთვის დამოკლებული. დაწერილი ტექსტი რჩება
  const leave = () => { if (!root.classList.contains('kb')) return; field()?.blur(); lost = 0; fit(); };
  const settle = () => { fit(); if (!root.classList.contains('kb') && vv.offsetTop > 1 && vv.scale < 1.01) window.scrollTo(0, window.scrollY); };   // გვერდი კლავიატურისთვის აწეული დარჩა: თავის ადგილზე ჩამოდის
  const back = () => { leave(); for (const t of [0, 100, 400, 1000]) setTimeout(settle, t); };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') leave(); else back(); });
  addEventListener('pageshow', e => { if (e.persisted) back(); });
}

/* ---------- ფორმა ---------- */
let editingId = null, fMode = 'sold';

/* ---------- FlowApp-ის ყვავილები და მარაგი (მხოლოდ წაკითხვა) ----------
   ასარჩევი სია FlowApp-იდან მოდის: რაც იქ დაემატება, აქაც თავისით ჩნდება. იტვირთება გაყიდვის ან ჩამოწერის ფორმის გახსნისას და ყოველ წუთში, სანამ ფორმა ღიაა.
   თუ FlowApp არ პასუხობს, ბოლო სია და რიცხვები თავის საათთან ერთად რჩება; ჩაწერას ეს არ აჩერებს. */
const STOCK = { on: false, by: new Map(), bouquets: [], at: 0, tried: 0, err: false, busy: false };
const stockOf = fid => STOCK.by.get(Number(fid));
async function loadStock(maxAge = 20000) {
  if (!ME || STOCK.busy || Date.now() - STOCK.tried < maxAge) return;
  STOCK.busy = true; STOCK.tried = Date.now();
  try {
    const r = await apiRaw('stock', 'GET');
    STOCK.err = false; STOCK.on = r.connected;
    if (r.connected) {
      STOCK.by = new Map(r.items.map(p => [p.flowerId, p])); STOCK.bouquets = r.bouquets; STOCK.at = Date.parse(r.at);
      db.flowers = r.items.map(p => ({ id: p.flowerId, name: p.name })); saveCache();
    }
  } catch { STOCK.err = true; }
  STOCK.busy = false;
  refreshPicks(); renderStock();
}
function renderStock() {
  const el = $('#stock-line'), t = STOCK.at ? new Date(STOCK.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : '';
  el.hidden = !STOCK.err;   // როცა ყველაფერი რიგზეა, ზედმეტი სტრიქონი არ ჩანს
  el.textContent = t ? `FlowApp ახლა არ პასუხობს. მარაგი ${t}-ის მონაცემებით ჩანს, გაყიდვა კი ჩვეულებრივ ჩაიწერება.` : 'FlowApp-ის მარაგი ახლა ვერ ჩაიტვირთა. გაყიდვა ჩვეულებრივ ჩაიწერება.';
  // ყვავილის სახელის ქვეშ: რამდენია მარაგში; ახალ ჩანაწერზე გაფრთხილება, თუ მეტი იწერება (შენახვას არ კრძალავს)
  for (const box of [$('#rows'), $('#w-rows')]) $$('.row', box).forEach(r => {
    const p = stockOf(r.dataset.fid), h = $('.st-hint', r), n = +$('input', r).value || 0;
    const over = !!p && n > p.qty && (box.id === 'w-rows' || (editingId == null && fMode !== 'pre'));
    h.hidden = !p; h.classList.toggle('over', over);
    h.textContent = !p ? '' : !p.qty ? 'მარაგში აღარ არის' : over ? `მარაგში მხოლოდ ${p.qty} ${p.unit}ა` : `მარაგშია ${p.qty} ${p.unit}`;
  });
}
const usesStock = v => v === 'new' || v === 'writeoff';
setInterval(() => { if (usesStock(document.body.dataset.view) && !document.hidden) loadStock(55000); }, 15000);

/* ---------- ყვავილების არჩევა (გაყიდვა და ჩამოწერა) ----------
   ღილაკებად ჩანს ის, რაც მარაგშია: დაჭერა მწკრივს ამატებს, ქვეშ კი ხშირი რაოდენობები უჩანს (ზუსტი რიცხვი ხელით იწერება). დანარჩენი „სხვა ყვავილის“ სიაშია. */
const pickOf = box => $('#pick-' + box.id);
const rowOf = (box, id) => $$('.row', box).find(r => sameId(r.dataset.fid, id));
// FlowApp-ის გარეშე ღილაკებად ბოლო დროს ყველაზე ხშირად გაყიდული ყვავილები ჩანს
function oftenUsed() {
  const n = new Map(); db.orders.slice(-60).forEach(o => o.items.forEach(i => n.set(Number(i.flowerId), (n.get(Number(i.flowerId)) || 0) + 1)));
  return db.flowers.filter(f => n.has(Number(f.id))).sort((a, b) => n.get(Number(b.id)) - n.get(Number(a.id))).slice(0, 8);
}
function renderPick(box) {
  const el = pickOf(box), sale = box.id === 'rows', q = f => stockOf(f.id)?.qty || 0;
  if ($('select', el) && $('select', el) === document.activeElement) return;   // სია ახლა ღიაა: არჩევისას ხელს ნუ შევუშლით
  const free = db.flowers.filter(f => !rowOf(box, f.id));
  const top = STOCK.on ? free.filter(f => q(f) > 0).sort((a, b) => q(b) - q(a)) : oftenUsed().filter(f => !rowOf(box, f.id));
  const rest = free.filter(f => !top.includes(f)), opt = f => `<option value="${f.id}">${esc(f.name)}</option>`;
  const group = (label, list) => list.length ? `<optgroup label="${label}">${list.join('')}</optgroup>` : '';
  const opts = (STOCK.on ? (sale ? group('თაიგულები', STOCK.bouquets.map(b => `<option value="bq:${esc(b.id)}">${esc(b.name)}</option>`)) : '') + group('მარაგში არ არის', rest.map(opt)) : rest.map(opt).join(''))
    + (db.flowapp ? '' : '<option value="__new">＋ ახალი ყვავილი…</option>');
  el.innerHTML = top.map(f => `<button type="button" class="fl" data-fl="${f.id}">${esc(f.name)}${q(f) ? `<b>${q(f)}</b>` : ''}</button>`).join('')
    + (opts ? `<label class="fl other"><span>${sale && STOCK.on && STOCK.bouquets.length ? 'თაიგული ან სხვა' : 'სხვა ყვავილი'}</span><select aria-label="სხვა ყვავილი"><option value=""></option>${opts}</select></label>` : '');
}
const refreshPicks = () => { renderPick($('#rows')); renderPick($('#w-rows')); };
// − და + : ერთი დაჭერა ერთია, დაჭერილზე კი რიცხვი თავისით იცვლება
function holdBtn(btn, step) {
  let t = 0, n = 0;
  const go = () => { n++; step(); t = setTimeout(go, n > 12 ? 45 : 110); }, stop = () => clearTimeout(t);
  btn.addEventListener('pointerdown', () => { n = 0; stop(); t = setTimeout(go, 420); });
  for (const e of ['pointerup', 'pointercancel', 'pointerleave']) btn.addEventListener(e, stop);
  btn.addEventListener('contextmenu', e => e.preventDefault());
  btn.onclick = () => { if (n) { n = 0; return; } step(); };
}
const QUICK = [2, 3, 5, 10, 15, 20];   // ხშირი რაოდენობები: ბოლოს არჩეულ ყვავილს ქვეშ უჩანს, კლავიატურა საჭირო არ არის
const markQuick = row => $$('[data-q]', row).forEach(b => b.classList.toggle('on', b.dataset.q === $('input', row).value));
// ყვავილის არჩევა ღილაკით ან სიიდან
function pickFlower(box, id) { const row = addRow(id, 1, '', box); $$('.row', box).forEach(x => x.classList.toggle('now', x === row)); }
function addRow(flowerId, qty = 1, fallbackName = '', box = $('#rows')) {
  const old = rowOf(box, flowerId), upd = () => updateRows(box);
  if (old) { const i = $('input', old); i.value = (+i.value || 0) + qty; upd(); return old; }
  const row = document.createElement('div');
  row.className = 'row'; row.dataset.fid = flowerId;   // წაშლილი ყვავილი ძველ გაყიდვაში თავის სახელს ინარჩუნებს
  const name = fallbackName || flowerName(flowerId) || '';
  row.innerHTML = `
    <div class="r-name"><b>${esc(name)}</b><small class="st-hint" hidden></small></div>
    <div class="stepper">
      <button type="button" class="dec" aria-label="${esc(name)}: შემცირება"><svg class="ic"><use href="#i-minus"/></svg></button>
      <input type="number" inputmode="numeric" min="1" value="${qty}" aria-label="${esc(name)}: რაოდენობა">
      <button type="button" class="inc" aria-label="${esc(name)}: გაზრდა"><svg class="ic"><use href="#i-plus"/></svg></button>
    </div>
    <button type="button" class="rm" aria-label="${esc(name)}: წაშლა"><svg class="ic"><use href="#i-x"/></svg></button>
    <div class="quick" role="group" aria-label="${esc(name)}: სწრაფი რაოდენობა">${QUICK.map(n => `<button type="button" data-q="${n}">${n}</button>`).join('')}</div>`;
  const q = $('input', row);
  holdBtn($('.dec', row), () => { q.value = Math.max(1, (+q.value || 1) - 1); upd(); });
  holdBtn($('.inc', row), () => { q.value = (+q.value || 0) + 1; upd(); });
  $('.quick', row).onclick = e => { const b = e.target.closest('[data-q]'); if (b) { q.value = b.dataset.q; upd(); } };
  q.addEventListener('focus', () => q.select());
  q.addEventListener('input', upd);
  q.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); q.blur(); } });
  $('.rm', row).onclick = () => { row.remove(); renderPick(box); upd(); };
  box.appendChild(row);
  renderPick(box); upd();
  return row;
}
$$('.pick').forEach(el => {
  const box = $('#' + el.id.slice(5));
  el.addEventListener('click', e => { const b = e.target.closest('[data-fl]'); if (b) pickFlower(box, b.dataset.fl); });
  el.addEventListener('change', async e => {
    const sel = e.target, v = sel.value; if (!v) return;
    sel.value = ''; sel.blur();
    if (v === '__new') {
      const name = (prompt('ახალი ყვავილის სახელი:') || '').trim(); if (!name) return;
      try { const f = await addFlower(name); pickFlower(box, f.id); } catch (err) { toast(err.message); }
    } else if (v.startsWith('bq:')) {
      // თაიგული თავის ყვავილებად იშლება (რაოდენობის შეცვლა შეიძლება), სახელი კი შენიშვნაში იწერება
      const b = STOCK.bouquets.find(x => x.id === v.slice(3)), note = $('#f-note'); if (!b) return;
      b.items.forEach(it => addRow(it.flowerId, it.qty, '', box));
      note.value = [note.value.trim(), b.name].filter(Boolean).join(', ').slice(0, 500);
    } else pickFlower(box, v);
  });
});
const rowsTotal = box => $$('.row', box).reduce((s, r) => s + (+$('input', r).value || 0), 0);
function updateRows(box) {
  const n = rowsTotal(box);
  if (box.id === 'rows') $('#total-line').innerHTML = n ? `<b>${n}</b> ღერო` : '';
  else $('#btn-w-save').textContent = n ? `ჩამოწერა: ${n} ღერო` : 'ჩამოწერა';
  if (n) $('#err-' + box.id).textContent = '';
  $$('.row', box).forEach(markQuick);
  renderStock();
}
// მწკრივებიდან [{flowerId, qty}]
const collectItems = box => $$('.row', box).map(r => ({ flowerId: Number(r.dataset.fid), qty: parseInt($('input', r).value, 10) || 0 })).filter(i => i.qty > 0);
function resetForm() {
  editingId = null;
  $('#order-form').reset();
  $('#btn-save').textContent = 'შენახვა';
  $('#f-number').value = '';
  $('#f-date').value = toDateInput(new Date());
  $('#rows').innerHTML = '';
  clearErrors();
  renderPick($('#rows')); updateRows($('#rows'));
  $('#f-mode').hidden = false; setMode('sold');
  $('#f-more').open = false; $('#draft').hidden = true;
}
// „+“: ახალი გაყიდვის ეკრანი. შეუნახავი ახალი გაყიდვა რჩება, დაწყებული რედაქტირება — არა
// „+“: დაუსრულებელს ზემოთ ერთი ხაზი ამბობს და იქვე შეიძლება თავიდან დაწყება
const hasDraft = () => editingId == null && (!!$('#rows .row') || ['#f-price', '#f-note', '#f-cname', '#f-cphone', '#f-address'].some(s => $(s).value.trim()));
function openNew() { if (editingId != null) resetForm(); $('#draft').hidden = !hasDraft(); show('new'); }
$('#fab-new').onclick = openNew;
$('#draft-x').onclick = () => { resetForm(); window.scrollTo(0, 0); };
// რედაქტირებიდან იმავე ადგილას ბრუნდება, საიდანაც გაიხსნა; ახალი გაყიდვის მერე კი სიის თავში
function leaveForm() { const y = editingId != null ? backY : 0; resetForm(); show(backView); if (y) window.scrollTo(0, y); }
$('#new-back').onclick = () => { if (editingId != null) leaveForm(); else show(backView); };
// კლავიატურის „მზადაა“ ველს ხურავს და ჩანაწერს ნაადრევად არ ინახავს
$$('#order-form,#wo-form').forEach(f => f.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.matches('input')) { e.preventDefault(); e.target.blur(); } }));
// დღეს / სხვა დღეს / წინასწარი: თარიღი და დრო მხოლოდ მაშინ ჩანს, როცა საჭიროა
function setMode(m) {
  fMode = m;
  $$('#f-mode [data-m]').forEach(b => { const on = b.dataset.m === m; b.classList.toggle('active', on); b.setAttribute('aria-checked', on); });
  $('#f-due-l').hidden = m !== 'pre'; $('#f-date-l').hidden = m !== 'date';
  if (m === 'sold') $('#f-date').value = toDateInput(new Date());
  renderStock();
}
$('#f-mode').addEventListener('click', e => { const b = e.target.closest('[data-m]'); if (b) setMode(b.dataset.m); });
function clearErrors() {
  $('#err-number').textContent = ''; $('#err-rows').textContent = ''; $('#err-due').textContent = '';
  $('#f-number').classList.remove('invalid');
}
function startEdit(id) {
  const o = db.orders.find(x => sameId(x.id, id)); if (!o) return;
  show('new'); $('#draft').hidden = true;
  editingId = id;
  clearErrors();
  setTitle('რედაქტირება');
  $('#f-number').value = o.number ?? '';
  editingId = o.id;
  $('#f-date').value = dayOf(o.date);
  $('#f-price').value = o.price ?? '';
  $('#f-note').value = o.note || '';
  // გაუქმებულს მდგომარეობა აქედან არ ეცვლება (ბარათიდან აღდგება)
  $('#f-mode').hidden = o.status === 'cancelled';
  setMode(!isFinal(o.status) ? 'pre' : dayOf(o.date) === toDateInput(new Date()) ? 'sold' : 'date');
  $('#f-due').value = toLocalInput(o.dueAt);
  $('#f-cname').value = o.customerName || ''; $('#f-cphone').value = o.customerPhone || '';
  $('#f-rname').value = o.recipientName || ''; $('#f-rphone').value = o.recipientPhone || '';
  $('#f-address').value = o.address || ''; $('#f-card').value = o.cardText || '';
  $('#f-paid').value = o.paid === true ? 'yes' : o.paid === false ? 'no' : '';
  $('#f-more').open = [o.number, o.customerName, o.customerPhone, o.recipientName, o.recipientPhone, o.address, o.cardText].some(Boolean) || o.paid != null;
  $('#rows').innerHTML = ''; renderPick($('#rows'));
  o.items.forEach(it => addRow(it.flowerId, it.qty, it.name));
}

let saving = false;
$('#order-form').addEventListener('submit', async e => {
  e.preventDefault();
  if (saving) return;
  clearErrors();
  let ok = true;
  const numRaw = $('#f-number').value.trim();
  const number = numRaw === '' ? null : parseInt(numRaw, 10);
  if (number !== null && (!number || number < 1)) {
    $('#err-number').textContent = 'ნომერი არასწორია.'; ok = false;
  } else if (number !== null && db.orders.some(o => o.number === number && !sameId(o.id, editingId))) {
    $('#err-number').textContent = `№${number} უკვე არსებობს. ჩაწერეთ სხვა ნომერი.`; ok = false;
  }
  if (!ok) { $('#f-number').classList.add('invalid'); $('#f-more').open = true; }

  const items = collectItems($('#rows'));
  if (!items.length) { $('#err-rows').textContent = 'აირჩიეთ ერთი ყვავილი მაინც.'; ok = false; }
  const o = editingId != null ? db.orders.find(x => sameId(x.id, editingId)) : null, pre = fMode === 'pre', dueAt = pre ? fromLocalInput($('#f-due').value) : null;
  if (pre && !dueAt && !(o && !o.dueAt && !isFinal(o.status))) { $('#err-due').textContent = 'მიუთითეთ, როდისთვის უნდა იყოს მზად.'; ok = false; }
  if (!ok) { $('.err:not(:empty)')?.scrollIntoView({ block: 'center', behavior: 'smooth' }); return; }

  const priceRaw = $('#f-price').value;
  const data = {
    number,
    date: dueAt ? toDateInput(new Date(dueAt)) : (fMode !== 'sold' && $('#f-date').value) || toDateInput(new Date()),   // წინასწარი შეკვეთა მომზადების დღეს ეკუთვნის
    price: priceRaw === '' ? null : Math.round(parseFloat(priceRaw) * 100) / 100,
    note: $('#f-note').value.trim(),
    items,
    customerName: $('#f-cname').value.trim(), customerPhone: $('#f-cphone').value.trim(),
    recipientName: $('#f-rname').value.trim(), recipientPhone: $('#f-rphone').value.trim(),
    address: $('#f-address').value.trim(), cardText: $('#f-card').value.trim(),
    paid: $('#f-paid').value === 'yes' ? true : $('#f-paid').value === 'no' ? false : null,
  };
  // მდგომარეობა და დრო მხოლოდ მაშინ იგზავნება, თუ შეიცვალა — ძველი ჩანაწერის დანარჩენი ველები უცვლელი რჩება
  if (!o || (o.status !== 'cancelled' && isFinal(o.status) === pre)) data.status = pre ? 'new' : 'delivered';
  if (pre && (!o || toLocalInput(o.dueAt) !== $('#f-due').value)) data.dueAt = dueAt;
  const btn = $('#btn-save'), label = btn.textContent, wasEdit = editingId != null;
  saving = true; btn.disabled = true; btn.textContent = 'ინახება…';
  try {
    if (wasEdit) {
      const { order } = await api(`orders/${editingId}`, { method: 'PUT', body: data });
      db.orders = db.orders.map(o => sameId(o.id, order.id) ? order : o);
      toast(number ? `გაყიდვა №${number} განახლდა.` : 'გაყიდვა განახლდა.');
    } else {
      const { order } = await api('orders', { method: 'POST', body: data });
      db.orders.push(order);
      toast(pre ? 'შენახულია მოსამზადებლებში.' : 'გაყიდვა ჩაწერილია.');
    }
  } catch (err) {
    saving = false; btn.disabled = false; btn.textContent = label;
    if (err.status === 409) {
      $('#f-more').open = true; $('#err-number').textContent = err.message; $('#f-number').classList.add('invalid');
      $('#f-number').scrollIntoView({ block: 'center', behavior: 'smooth' });
      sync().catch(() => {});
    } else if (err.status === 404) {
      toast(err.message); resetForm(); sync().catch(() => {});
    } else toast(err.message);
    return;
  }
  saving = false; btn.disabled = false;
  leaveForm();
});

/* ---------- ყვავილების სია ---------- */
async function addFlower(name) {
  const existing = db.flowers.find(f => f.name.toLowerCase() === name.toLowerCase());
  if (existing) return existing;
  const { flower } = await api('flowers', { method: 'POST', body: { name } });
  if (!db.flowers.some(f => sameId(f.id, flower.id))) db.flowers.push(flower);
  return flower;
}
function renderFlowerList() {
  const manage = can.flowers; // გადარქმევა და წაშლა — მფლობელს; ფლორისტს მხოლოდ დამატება შეუძლია
  $('#flower-list').innerHTML = db.flowers.map(f => `
    <li data-id="${f.id}">
      <input type="text" value="${esc(f.name)}" aria-label="ყვავილის სახელი"${manage ? '' : ' readonly'}>
      ${manage ? '<button type="button" class="rm" aria-label="წაშლა"><svg class="ic"><use href="#i-trash"/></svg></button>' : ''}
    </li>`).join('') || '<li class="meta">სია ცარიელია.</li>';
  $$('#flower-list li[data-id]').forEach(li => {
    const id = li.dataset.id;
    if (!manage) return;
    $('input', li).addEventListener('change', async e => {
      const inp = e.target, name = inp.value.trim(), f = db.flowers.find(x => sameId(x.id, id));
      if (!f) return;
      if (!name || name === f.name) { inp.value = f.name; return; }
      inp.disabled = true;
      try {
        await api(`flowers/${id}`, { method: 'PUT', body: { name } });
        f.name = name;
        [...db.orders, ...db.writeoffs].forEach(o => o.items.forEach(it => { if (sameId(it.flowerId, id)) it.name = name; }));
        refreshPicks(); toast('სახელი შეიცვალა.');
      } catch (err) { inp.value = f.name; toast(err.message); }
      inp.disabled = false;
    });
    $('.rm', li).onclick = async () => {
      const f = db.flowers.find(x => sameId(x.id, id));
      if (!f || !confirm(`წაიშალოს „${f.name}“ სიიდან? ძველ გაყიდვებსა და ჩამოწერებში ეს სახელი შენარჩუნდება.`)) return;
      try {
        await api(`flowers/${id}`, { method: 'DELETE' });
        db.flowers = db.flowers.filter(x => !sameId(x.id, id)); renderFlowerList(); refreshPicks();
      } catch (err) { toast(err.message); }
    };
  });
}
$('#btn-flowers').onclick = () => { renderFlowerList(); $('#dlg-flowers').showModal(); };
$('#btn-new-flower').onclick = async () => {
  const inp = $('#new-flower'), btn = $('#btn-new-flower'), name = inp.value.trim(); if (!name) return;
  btn.disabled = true;
  try { await addFlower(name); inp.value = ''; renderFlowerList(); refreshPicks(); }
  catch (err) { toast(err.message); }
  btn.disabled = false;
};
$('#new-flower').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); $('#btn-new-flower').click(); } });

/* ---------- გაყიდვების სია ---------- */
const fmtDay = v => { const d = dayDate(v); return `${d.getDate()} ${MONTHS[d.getMonth()]}`; };
const orderTitle = o => o.number == null ? `გაყიდვა, ${fmtDay(o.date)}` : `გაყიდვა №${o.number}`;
const empty = (emoji, text) => `<div class="empty"><div class="empty-ic" aria-hidden="true">${emoji}</div><p>${text}</p></div>`;
// ჩანაწერში ყვავილს ის სახელი აქვს, რომლითაც ჩაიწერა
const itemsLine = (o, n = 3) => o.items.slice(0, n).map(i => `${esc(i.name)} <b>×${i.qty}</b>`).join(' · ') + (o.items.length > n ? ` <span class="more">+${o.items.length - n}</span>` : '');
const isLate = x => !!x.dueAt && Date.parse(x.dueEnd || x.dueAt) < Date.now();
const isLateO = o => !isFinal(o.status) && isLate(o);
const sumOf = list => list.reduce((t, o) => t + (o.price || 0), 0);
const isSold = o => o.status === 'delivered';
// მოსამზადებლები: ჯერ დროის მიხედვით, მერე უდროო
const openOrders = () => db.orders.filter(o => !isFinal(o.status)).sort((a, b) => effDay(a).localeCompare(effDay(b)) || String(a.dueAt || '9').localeCompare(String(b.dueAt || '9')) || a.id - b.id);
const byDayDesc = (a, b) => dayOf(b.date).localeCompare(dayOf(a.date)) || b.id - a.id;
// ერთი მწკრივი ყველგან: გაყიდვები, „დღეს“, კალენდარი
function saleRow(o) {
  // შენიშვნა და ვინ ჩაწერა ერთ ხაზზეა, რომ ეკრანზე მეტი გაყიდვა დაეტიოს
  const open = !isFinal(o.status), who = !open && o.cbn ? esc(o.cbn) : '', by = isSold(o) && o.note && o.number == null ? who : '', info = [o.number == null ? '' : `№${o.number}`, by ? '' : who].filter(Boolean);
  return `<article class="td-row sale${isLateO(o) ? ' late' : ''}${o.status === 'cancelled' ? ' off' : ''}" data-oid="${o.id}">
    <div class="td-main">
      <div class="sl-items">${itemsLine(o) || '<span class="more">ყვავილები არ არის მითითებული</span>'}</div>
      ${o.note ? `<div class="sl-note">${esc(o.note)}${by ? ` <span class="sl-by">· ${by}</span>` : ''}</div>` : ''}
      ${open || info.length || o.status === 'cancelled' ? `<div class="sl-meta">${open ? dueChip(o) || `<span>${fmtDate(o.date)}</span>` : ''}${o.status === 'cancelled' ? statusPill(o.status) : ''}${info.map(i => `<span>${i}</span>`).join('')}</div>` : ''}
      ${delivLine(o)}
    </div>
    <div class="sl-side">${o.price != null && o.price !== '' ? `<b class="sl-price">${money(o.price)}</b>` : isSold(o) ? '<span class="sl-none">ფასი არ წერია</span>' : ''}${open && can.write ? `<button type="button" class="btn primary sm" data-sold="${o.id}">გაიყიდა</button>` : ''}</div>
  </article>`;
}
// მწკრივებზე დაჭერა: „გაიყიდა“ ან ბარათის გახსნა → true, თუ დამუშავდა
function saleClick(e) {
  const b = e.target.closest('[data-sold]'); if (b) { setOrder(b.dataset.sold, { status: 'delivered' }); return true; }
  const row = e.target.closest('[data-oid]'); if (row) { openOrder(row.dataset.oid); return true; }
  return false;
}
// „გაყიდული“ სიაში ნაჩვენები ჩანაწერები: პერიოდი + ძებნა (CSV-იც ამას იყენებს)
function visibleOrders() {
  const q = $('#search').value.trim();
  return db.orders.filter(o => isFinal(o.status) && ordersRange.has(o) && (!q || orderMatches(o, q))).sort(byDayDesc);
}
// ძებნა: ნომერი, ყვავილი, შემკვეთი, მიმღები, ტელეფონი (ციფრებით, გამოტოვების გარეშე), მისამართი, შენიშვნა
function orderMatches(o, q) {
  const t = q.toLowerCase(), digits = q.replace(/\D/g, '');
  if (o.number != null && String(o.number).includes(q)) return true;
  if (digits.length >= 3 && [o.customerPhone, o.recipientPhone].some(p => String(p || '').replace(/\D/g, '').includes(digits))) return true;
  return [o.customerName, o.recipientName, o.address, o.note, o.cardText, ...o.items.map(i => i.name)].some(v => v && String(v).toLowerCase().includes(t));
}
const OL_PAGE = 60;
const OL = { shown: OL_PAGE, tune: false, openAll: false };
const dayName = d => { const t = new Date(), y = new Date(t); y.setDate(y.getDate() - 1); return d === toDateInput(t) ? 'დღეს' : d === toDateInput(y) ? 'გუშინ' : d.slice(0, 4) === String(t.getFullYear()) ? fmtDay(d) : fmtDate(d); };
const olSec = (t, list, cls = '', right = String(list.length)) => list.length ? `<section class="td-sec ${cls}"><div class="td-h"><h3>${t}</h3>${right ? `<span class="cnt">${right}</span>` : ''}</div><div class="sale-list">${list.map(saleRow).join('')}</div></section>` : '';
// მთავარი ეკრანი: დღევანდელი ჯამი, მოსამზადებელი, დღის საქმე. ძებნისა და პერიოდის არჩევისას მხოლოდ შედეგი ჩანს
function renderHome() {
  const today = toDateInput(new Date()), sold = db.orders.filter(o => isSold(o) && dayOf(o.date) === today), open = openOrders();
  $('#day-card').innerHTML = `<span><small>დღეს</small><b>${nf(sumOf(sold).toFixed(0))} ₾</b></span><span class="dc-n">${sold.length ? `${sold.length} გაყიდვა` : 'გაყიდვა ჯერ არ არის'}</span><svg class="ic chev"><use href="#i-chev-r"/></svg>`;
  const list = OL.openAll ? open : open.slice(0, 5);
  $('#home-open').innerHTML = olSec('მოსამზადებელი', list, open.some(isLateO) ? 'late' : '', String(open.length))
    + (open.length > list.length ? `<button type="button" class="link td-more" data-openall>კიდევ ${open.length - list.length}</button>` : '');
  const tasks = db.tasks.filter(t => t.assigneeId === ME.id && t.status !== 'done' && (!t.dueAt || toDateInput(new Date(t.dueAt)) <= today))
    .sort((a, b) => (a.dueAt ? 0 : 1) - (b.dueAt ? 0 : 1) || String(a.dueAt || '').localeCompare(String(b.dueAt || '')) || a.id - b.id);
  $('#home-tasks').innerHTML = tasks.length ? `<section class="td-sec"><div class="td-h"><h3>ჩემი დავალებები</h3><span class="cnt">${tasks.length}</span></div><div class="tlist">${tasks.map(tCard).join('')}</div></section>` : '';
  ensureClUI(); renderChecklistCard(); ptHome();
}
function renderOrders() {
  if (!ME) return;
  const box = $('#orders'), q = $('#search').value.trim(), filtered = !!q || ordersRange.mode !== 'all';
  $('#home').hidden = filtered; if (!filtered) renderHome();
  $('#ol-tune').setAttribute('aria-expanded', OL.tune); $('#ol-tune').classList.toggle('on', OL.tune || ordersRange.mode !== 'all');
  $('#ol-hist').hidden = !OL.tune;
  const list = visibleOrders(), done = list.filter(isSold), open = q ? openOrders().filter(o => orderMatches(o, q)) : [];
  $('#ol-total').innerHTML = `<div class="stat"><b>${done.length}</b><span>გაყიდვა</span></div><div class="stat"><b>${nf(done.reduce((t, o) => t + stemsOf(o), 0))}</b><span>ღერო</span></div><div class="stat accent"><b>${nf(sumOf(done).toFixed(0))} ₾</b><span>შემოსავალი</span></div>`;
  $('#ol-total').hidden = !list.length;
  if (!list.length && !open.length) { box.innerHTML = q ? empty('🔍', 'ასეთი გაყიდვა ვერ მოიძებნა.') : db.orders.some(o => isFinal(o.status)) ? empty('🗓️', 'ამ პერიოდში გაყიდვა არ არის.') : empty('💐', 'გაყიდვები ჯერ არ არის.'); return; }
  const days = new Map(); for (const o of list.slice(0, OL.shown)) { const d = dayOf(o.date); days.has(d) ? days.get(d).push(o) : days.set(d, [o]); }
  const today = toDateInput(new Date());
  // დღის ჯამი სრულ სიაზე ითვლება, თუნდაც დღე ეკრანზე ბოლომდე არ ჩანდეს; დღევანდელი ჯამი ზემოთ უკვე წერია
  box.innerHTML = olSec('მოსამზადებელი', open) + [...days].map(([d, l]) => { const all = done.filter(o => dayOf(o.date) === d); return olSec(dayName(d), l, '', !all.length || (!filtered && d === today) ? '' : `${all.length} · ${money(sumOf(all))}`); }).join('')
    + (list.length > OL.shown ? `<button type="button" class="btn ghost full" data-olmore>კიდევ ${list.length - OL.shown}</button>` : '');
}
$('#ol-tune').onclick = () => { OL.tune = !OL.tune; if (!OL.tune && ordersRange.mode !== 'all') $('#range-orders [data-range=all]').click(); else renderOrders(); };
$('#day-card').onclick = () => show(isOwner() ? 'dash' : 'summary');
$('#orders').addEventListener('click', e => { if (e.target.closest('[data-olmore]')) { OL.shown += OL_PAGE; renderOrders(); return; } saleClick(e); });
$('#home').addEventListener('click', e => {
  if (e.target.closest('[data-openall]')) { OL.openAll = true; renderHome(); return; }
  const dn = e.target.closest('[data-done]'); if (dn) { toggleDone(dn.dataset.done); return; }
  const run = e.target.closest('[data-run]'); if (run) { openChecklist(run.dataset.run); return; }
  if (saleClick(e)) return;
  const tc = e.target.closest('.tcard'); if (tc) openTask(tc.dataset.id);
});
setInterval(() => { if (ME && document.body.dataset.view === 'orders' && !document.hidden) { maybeSync(15000); if (!$('#home').hidden) renderHome(); } }, 30000);   // ვადები დროსთან ერთად იცვლება
$('#search').addEventListener('keydown', e => { if (e.key === 'Enter') e.target.blur(); });
$('#search').addEventListener('input', () => { OL.shown = OL_PAGE; renderOrders(); });
async function delOrder(id) {
  const o = db.orders.find(x => sameId(x.id, id));
  if (!o || !confirm(`წაიშალოს ${orderTitle(o)}? ამ მოქმედებას ვეღარ გააუქმებთ.`)) return;
  // ოპტიმისტურად: ჩანაწერი მაშინვე ქრება; შეცდომისას ბრუნდება
  $('#dlg-order').close();
  db.orders = db.orders.filter(x => !sameId(x.id, o.id)); renderCurrent();
  toast('გაყიდვა წაიშალა.');
  try { await api(`orders/${o.id}`, { method: 'DELETE' }); }
  catch (err) {
    if (err.status === 404) return;
    if (!db.orders.some(x => sameId(x.id, o.id))) db.orders.push(o);
    renderCurrent(); toast(`გაყიდვა ვერ წაიშალა: ${err.message}`);
  }
}

/* ---------- ჩამოწერა ---------- */
const stemsOf = r => r.items.reduce((t, i) => t + i.qty, 0);
const REASONS = { dried: 'გამხმარი', damaged: 'დაზიანებული', other: 'სხვა' };
function resetWoForm() {
  $('#wo-form').reset();
  $('#w-date').value = toDateInput(new Date()); delete $('#w-date').dataset.own;
  $('#w-rows').innerHTML = '';
  $('#err-w-rows').textContent = ''; $('#w-more').open = false;
  renderPick($('#w-rows')); updateRows($('#w-rows'));
}

let woSaving = false;
$('#wo-form').addEventListener('submit', async e => {
  e.preventDefault();
  if (woSaving) return;
  dayTurn();
  $('#err-w-rows').textContent = '';
  const items = collectItems($('#w-rows'));
  if (!items.length) {
    $('#err-w-rows').textContent = 'აირჩიეთ ერთი ყვავილი მაინც.';
    $('#err-w-rows').scrollIntoView({ block: 'center', behavior: 'smooth' });
    return;
  }
  const data = {
    date: $('#w-date').value || toDateInput(new Date()),
    reason: $('input[name=w-reason]:checked')?.value || 'other',
    note: $('#w-note').value.trim(),
    items,
  };
  const btn = $('#btn-w-save');
  woSaving = true; btn.disabled = true; btn.textContent = 'ინახება…';
  try {
    const { writeoff } = await api('writeoffs', { method: 'POST', body: data });
    db.writeoffs.push(writeoff);
    const n = writeoff.items.reduce((t, i) => t + i.qty, 0);
    toast(`ჩამოიწერა ${n} ღერო.`);
    resetWoForm(); renderWriteOffs();
  } catch (err) { toast(err.message); }
  woSaving = false; btn.disabled = false; updateRows($('#w-rows'));
});

let woShown = 15;
function renderWriteOffs() {
  const list = [...db.writeoffs].sort((a, b) => dayOf(b.date).localeCompare(dayOf(a.date)) || b.id - a.id);
  if (!list.length) { $('#writeoffs').innerHTML = ''; return; }
  $('#writeoffs').innerHTML = `<section class="td-sec"><div class="td-h"><h3>უკვე ჩამოწერილი</h3></div><div class="sale-list">${list.slice(0, woShown).map(w => `
    <article class="td-row sale wo">
      <div class="td-main">
        <div class="sl-items">${itemsLine(w, 9)}</div>
        ${w.note ? `<div class="sl-note">${esc(w.note)}</div>` : ''}
        <div class="sl-meta"><span>${[dayName(dayOf(w.date)), REASONS[w.reason] || REASONS.other, w.cbn].filter(Boolean).map(esc).join(' · ')}</span></div>
      </div>
      ${can.del(w) ? `<button type="button" class="rm" data-wdel="${w.id}" aria-label="ჩამოწერის წაშლა"><svg class="ic"><use href="#i-trash"/></svg></button>` : ''}
    </article>`).join('')}</div></section>`
    + (list.length > woShown ? `<button type="button" class="btn ghost full" id="wo-more">კიდევ ${list.length - woShown}</button>` : '');
  if ($('#wo-more')) $('#wo-more').onclick = () => { woShown += 60; renderWriteOffs(); };
  $$('[data-wdel]').forEach(b => b.onclick = async () => {
    const w = db.writeoffs.find(x => sameId(x.id, b.dataset.wdel));
    if (!w || !confirm(`წაიშალოს ჩამოწერა (${fmtDate(w.date)}, ${stemsOf(w)} ღერო)? ამ მოქმედებას ვეღარ გააუქმებთ.`)) return;
    db.writeoffs = db.writeoffs.filter(x => !sameId(x.id, w.id)); renderWriteOffs();
    toast('ჩამოწერა წაიშალა.');
    try {
      await api(`writeoffs/${w.id}`, { method: 'DELETE' });
    } catch (err) {
      if (err.status === 404) return;
      if (!db.writeoffs.some(x => sameId(x.id, w.id))) db.writeoffs.push(w);
      renderCurrent(); toast(`ჩამოწერა ვერ წაიშალა: ${err.message}`);
    }
  });
}

const WHO_OPTS = [['all', 'ყველა'], ['mine', 'ჩემი']];
function chipsHtml(opts, cur) {
  return opts.map(([k, t]) => `<button type="button" class="chip${k === cur ? ' active' : ''}" role="tab" aria-selected="${k === cur}" data-k="${k}">${t}</button>`).join('');
}

// მდგომარეობის/გადახდის ცვლილება: ეკრანი მაშინვე იცვლება, შეცდომისას ბრუნდება
async function setOrder(id, patch) {
  const o = db.orders.find(x => sameId(x.id, id)); if (!o || !can.write || patch.status === o.status) return;
  const prev = { ...o };
  Object.assign(o, patch);
  refreshOrderViews();
  try {
    const { order } = await api(`orders/${id}`, { method: 'PATCH', body: patch });
    db.orders = db.orders.map(x => sameId(x.id, order.id) ? order : x);
    // შემთხვევით დაჭერილი „გაიყიდა“ ან „გაუქმება“ იქვე ბრუნდება
    const undo = patch.status !== undefined && (prev.dueAt || prev.date <= toDateInput(new Date())) ? { label: 'დაბრუნება', fn: () => setOrder(id, { status: prev.status }) } : null;
    toast(patch.status !== undefined ? `${statusKa(order.status)}.` : order.paid ? 'გადახდილია.' : 'გადასახდელია.', undo);
  } catch (err) {
    Object.assign(o, prev);
    toast(err.message);
    if (err.status === 404) sync().catch(() => {});
  }
  refreshOrderViews();
}
function refreshOrderViews() {
  const v = document.body.dataset.view;
  if (v === 'orders') renderOrders(); else if (v === 'calendar') renderCalendar();
  if ($('#dlg-order').open) { renderOrderDialog(); loadHistory(); }
}

/* ---------- გაყიდვის ბარათი და ისტორია ---------- */
let odId = null, odHist = null, odErr = '';
const fmtWhen = iso => { const d = new Date(iso); return isNaN(d) ? '' : `${d.getDate()} ${SHORT_M[d.getMonth()]}, ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
function histText(h) {
  const no = 'არ არის';
  if (h.kind === 'status') return h.from == null ? `ჩაიწერა: ${statusKa(h.to)}` : `${statusKa(h.from)} → ${statusKa(h.to)}`;
  if (h.kind === 'assignee') return `შემსრულებელი: ${esc(h.from || 'არავინ')} → ${esc(h.to || 'არავინ')}`;
  if (h.kind === 'due') return `დრო: ${esc(h.from ? fmtWhen(h.from) : no)} → ${esc(h.to ? fmtWhen(h.to) : no)}`;
  if (h.kind === 'paid') { const pl = v => v === '1' ? 'გადახდილია' : v === '0' ? 'გადასახდელია' : 'უცნობია'; return `გადახდა: ${pl(h.from)} → ${pl(h.to)}`; }
  return esc(h.kind);
}
function renderHistory() {
  const box = $('#od-hist'); if (!box) return;
  if (!odHist) { box.innerHTML = `<li class="meta">${odErr ? failed('hist', () => { odErr = ''; renderHistory(); loadHistory(); }, odErr) : 'იტვირთება…'}</li>`; return; }
  box.innerHTML = odHist.length ? odHist.map(h => `<li><div class="h-t"><b>${esc(h.by || 'ავტომატიზაცია')}</b><small>${fmtWhen(h.at)}</small></div><div class="h-d">${histText(h)}</div></li>`).join('')
    : '<li class="meta">ისტორია ჯერ არ არის.</li>';
}
async function loadHistory() {
  const id = odId;
  try {
    const d = await apiRaw(`orders/${id}/history`, 'GET');
    if (id !== odId) return;
    odHist = d.history; odErr = '';
  } catch (e) { if (id !== odId) return; if (e.status === 404) odHist = []; else odErr = e.message; }
  renderHistory();
}
function openOrder(id) {
  const o = db.orders.find(x => sameId(x.id, id)); if (!o) return;
  odId = o.id; odHist = null; odErr = '';
  renderOrderDialog();
  $('#dlg-order').showModal();
  loadHistory();
}
// მისამართი, მიმღები, შემკვეთი, ბარათის ტექსტი, გადახდა (ტელეფონზე შეხება რეკავს, მისამართი რუკაზე იხსნება)
function orderDetails(o) {
  const person = (n, p) => [n ? esc(n) : '', p ? `<a href="${telHref(p)}" class="tel"><svg class="ic"><use href="#i-phone"/></svg>${esc(p)}</a>` : ''].filter(Boolean).join(' ');
  const row = (icon, label, html) => `<div class="odd-row"><svg class="ic"><use href="#${icon}"/></svg><div><small>${label}</small><div>${html}</div></div></div>`;
  const rows = [];
  if (o.address) rows.push(row('i-pin', 'მისამართი', `<a href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(o.address)}" target="_blank" rel="noopener">${esc(o.address)}</a>`));
  if (o.recipientName || o.recipientPhone) rows.push(row('i-user', 'მიმღები', person(o.recipientName, o.recipientPhone)));
  if (o.customerName || o.customerPhone) rows.push(row('i-user', 'შემკვეთი', person(o.customerName, o.customerPhone)));
  if (o.cardText) rows.push(row('i-gift', 'ბარათის ტექსტი', `<p class="od-cardtx">${esc(o.cardText)}</p>`));
  const paid = o.paid === true ? '<span class="paid-b yes">გადახდილია</span>' : o.paid === false ? '<span class="paid-b no">გადასახდელია</span>' : '<span class="paid-b">გადახდა არ არის მონიშნული</span>';
  const toggle = can.write ? (o.paid === true ? '<button type="button" class="btn ghost sm" data-paid="0">გადასახდელად მონიშვნა</button>' : '<button type="button" class="btn ghost sm" data-paid="1">გადახდილად მონიშვნა</button>') : '';
  return `${rows.length ? `<div class="odd">${rows.join('')}</div>` : ''}
    ${o.paid != null || !isFinal(o.status) ? `<div class="od-paid">${paid}${toggle}</div>` : ''}`;
}
function renderOrderDialog() {
  const o = db.orders.find(x => sameId(x.id, odId));
  if (!o) { $('#dlg-order').close(); return; }
  const open = !isFinal(o.status);
  $('#od-title').textContent = orderTitle(o);
  const acts = !can.write ? '' : open ? '<button type="button" class="btn primary full" data-st="delivered"><svg class="ic"><use href="#i-check"/></svg>გაიყიდა</button>'
    : o.status === 'cancelled' ? '<button type="button" class="btn ghost full" data-st="delivered">გაუქმების მოხსნა</button>' : '';
  const wasOpen = $('#od-body .od-more')?.open && $('#dlg-order').open;
  $('#od-body').innerHTML = `
    <div class="od-top"><b class="od-price">${o.price != null && o.price !== '' ? money(o.price) : 'ფასი არ წერია'}</b>${o.status === 'delivered' ? '' : statusPill(o.status)}${open ? dueChip(o) : ''}</div>
    <ul class="od-items">${o.items.map(i => `<li><span>${esc(i.name)}</span><b>${i.qty}</b></li>`).join('')}</ul>
    ${o.note ? `<p class="od-note">${esc(o.note)}</p>` : ''}
    ${orderDetails(o)}
    <div class="meta">${o.number == null ? '' : `<span>${fmtDate(o.date)}</span>`}${whoLine(o)}</div>
    ${acts ? `<div class="td-actions">${acts}</div>` : ''}
    ${can.write ? '<button type="button" class="btn ghost full" data-edit-order><svg class="ic"><use href="#i-edit"/></svg>რედაქტირება</button>' : ''}
    <details class="od-more"${wasOpen ? ' open' : ''}><summary>საუბარი, გაუქმება, ისტორია<svg class="ic chev"><use href="#i-chev-r"/></svg></summary>
      <button type="button" class="btn ghost full" id="od-chat"><svg class="ic"><use href="#i-chat"/></svg><span>საუბარი</span></button>
      ${can.write && o.status !== 'cancelled' || can.del(o) ? `<div class="td-foot">${can.write && o.status !== 'cancelled' ? '<button type="button" class="btn ghost" data-st="cancelled">გაუქმება</button>' : ''}${can.del(o) ? '<button type="button" class="btn danger" data-del-order><svg class="ic"><use href="#i-trash"/></svg>წაშლა</button>' : ''}</div>` : ''}
      <ul class="hist" id="od-hist"></ul>
    </details>`;
  renderOrderChatBtn(); renderHistory();
}
$('#od-body').addEventListener('click', e => {
  const st = e.target.closest('[data-st]'), ed = e.target.closest('[data-edit-order]'), pd = e.target.closest('[data-paid]');
  if (pd) setOrder(odId, { paid: pd.dataset.paid === '1' });
  else if (st) setOrder(odId, { status: st.dataset.st });
  else if (ed) { const id = odId; $('#dlg-order').close(); startEdit(id); }
  else if (e.target.closest('[data-del-order]')) delOrder(odId);
});

/* ---------- დავალებები ---------- */
const T_STATUS_KA = { todo: 'გასაკეთებელი', doing: 'მუშავდება', done: 'შესრულებულია' };
const PRIO_KA = { normal: 'ჩვეულებრივი', important: 'მნიშვნელოვანი', urgent: 'სასწრაფო' };
const PRIO_RANK = { urgent: 0, important: 1, normal: 2 };
// უფლებები სერვერზეც მოწმდება (functions/_lib/tasks.js); აქ მხოლოდ ზედმეტი ღილაკები იმალება
const canChangeT = t => isOwner() || t.assigneeId === ME.id || t.assigneeId == null;
const canEditT = t => isOwner() || (t.cb === ME.id && t.assigneeId === ME.id);
const canDeleteT = t => isOwner() || t.cb === ME.id;
const taskById = id => db.tasks.find(x => sameId(x.id, id));
const replaceTask = t => { db.tasks = db.tasks.some(x => sameId(x.id, t.id)) ? db.tasks.map(x => sameId(x.id, t.id) ? t : x) : [t, ...db.tasks]; };
const dropTask = id => { db.tasks = db.tasks.filter(x => !sameId(x.id, id)); };
const taskUrl = (tid, pid) => `/api/tasks/${tid}/photos/${pid}`, SMALL = '?s=1';   // SMALL — ფოტოს მსუბუქი ვერსია სიებისთვის
const TF = { who: 'all', ready: false, open: { late: true, today: true, future: true, done: false } };

// ჩანართის ნიშანი: ჩემი ღია დავალებების რაოდენობა; წითელია, თუ რომელიმე ვადაგადაცილებულია
function updateTaskBadge() {
  const b = $('#tasks-badge'); if (!b || !ME) return;
  const mine = db.tasks.filter(t => t.assigneeId === ME.id && t.status !== 'done');
  const late = mine.filter(t => t.dueAt && Date.parse(t.dueAt) < Date.now()).length;
  b.hidden = !mine.length; b.textContent = mine.length > 99 ? '99+' : String(mine.length); b.classList.toggle('late', late > 0);
  updateMoreBadge();
  const tab = $('#dlg-more [data-go=tasks]');
  if (tab) tab.setAttribute('aria-label', mine.length ? `დავალებები: ღია ${mine.length}${late ? `, ვადაგადაცილებული ${late}` : ''}` : 'დავალებები');
}
setInterval(() => { if (ME) updateTaskBadge(); }, 60000);   // ვადა გადაცდა → ნიშანი წითლდება
function ensureTasksUI() {
  if (TF.ready) return;
  TF.ready = true;
  TF.who = isOwner() ? 'all' : 'mine';                          // თანამშრომელს თავიდან მისი დავალებები ჩანს
  const bind = (el, key, opts) => {
    el.innerHTML = chipsHtml(opts, TF[key]);
    el.addEventListener('click', e => { const b = e.target.closest('.chip'); if (!b) return; TF[key] = b.dataset.k; el.innerHTML = chipsHtml(opts, TF[key]); renderTasks(); });
  };
  bind($('#tf-who'), 'who', WHO_OPTS);
  const box = $('#tasks');
  box.addEventListener('toggle', e => { const d = e.target.closest?.('.tgroup'); if (d) TF.open[d.dataset.g] = d.open; }, true);
  box.addEventListener('click', e => {
    const dn = e.target.closest('[data-done]'); if (dn) { toggleDone(dn.dataset.done); return; }
    const c = e.target.closest('.tcard'); if (c) openTask(c.dataset.id);
  });
  $('#tasks-note').addEventListener('click', e => {
    if (!e.target.closest('[data-showall]')) return;
    TF.who = 'all'; $('#tf-who').innerHTML = chipsHtml(WHO_OPTS, 'all'); renderTasks();
  });
  $('#task-quick').addEventListener('submit', async e => {
    e.preventDefault();
    const inp = $('#tq-title'), title = inp.value.trim(); if (!title) { inp.focus(); return; }
    inp.value = '';
    const body = { title };
    if (isOwner() && TF.who === 'mine') body.assigneeId = ME.id;
    try { const { task } = await api('tasks', { method: 'POST', body }); replaceTask(task); refreshTaskViews(); toast('დავალება დაემატა.'); }
    catch (err) { inp.value = title; toast(err.message); }
  });
  $('#tq-more').addEventListener('click', () => openTaskForm(null, { title: $('#tq-title').value.trim() }));
  setInterval(() => { updateTaskBadge(); if (document.body.dataset.view === 'tasks' && !document.hidden) { maybeSync(15000); renderTasks(); } }, 30000);
}
function taskGroups() {
  const now = new Date(), today = toDateInput(now), g = { late: [], today: [], future: [], done: [] };
  for (const t of db.tasks) {
    if (TF.who === 'mine' && t.assigneeId !== ME.id) continue;
    if (t.status === 'done') g.done.push(t);
    else if (t.dueAt && new Date(t.dueAt) < now) g.late.push(t);
    else if (t.dueAt && toDateInput(new Date(t.dueAt)) !== today) g.future.push(t);
    else g.today.push(t);                                                  // ვადის გარეშე დავალება „დღეს“ ჩანს
  }
  const open = (a, b) => PRIO_RANK[a.priority] - PRIO_RANK[b.priority] || String(a.dueAt || '9').localeCompare(String(b.dueAt || '9')) || b.id - a.id;
  for (const k of ['late', 'today', 'future']) g[k].sort(open);
  g.done.sort((a, b) => String(b.doneAt || '').localeCompare(String(a.doneAt || '')) || b.id - a.id);
  return g;
}
const TGROUPS = [['late', 'ვადაგადაცილი'], ['today', 'დღეს'], ['future', 'მომავალი'], ['done', 'შესრულებული']];
function tCard(t) {
  const done = t.status === 'done', can = canChangeT(t);
  return `<article class="tcard${done ? ' done' : ''} pr-${t.priority}" data-id="${t.id}">
    <button type="button" class="tchk" data-done="${t.id}" aria-label="${done ? 'თავიდან გახსნა' : 'შესრულებულად მონიშვნა'}" aria-pressed="${done}"${can ? '' : ' disabled'}><svg class="ic"><use href="#i-check"/></svg></button>
    <div class="tc-main">
      <div class="tc-title">${esc(t.title)}</div>
      <div class="tc-meta">
        ${t.priority !== 'normal' ? `<span class="prio ${t.priority}">${PRIO_KA[t.priority]}</span>` : ''}
        ${t.status === 'doing' ? '<span class="st st-doing">მუშავდება</span>' : ''}
        ${dueChip(t)}
        ${t.assigneeName ? `<span class="asg">${avatar(t.assigneeName, t.assigneeId)}${esc(t.assigneeName)}</span>` : '<span class="asg none">ნებისმიერი</span>'}
        ${t.photoRequired ? `<span class="mini${t.photos ? ' ok' : ''}" title="ფოტო სავალდებულოა"><svg class="ic"><use href="#i-cam"/></svg>${t.photos ? t.photos : ''}</span>` : (t.photos ? `<span class="mini"><svg class="ic"><use href="#i-cam"/></svg>${t.photos}</span>` : '')}
        ${t.comments ? `<span class="mini"><svg class="ic"><use href="#i-note"/></svg>${t.comments}</span>` : ''}
        ${t.orderId ? `<span class="mini">გაყიდვა${t.orderNumber != null ? ' №' + t.orderNumber : ''}</span>` : ''}
        ${done && t.doneByName ? `<span class="mini">შეასრულა: ${esc(t.doneByName)}</span>` : ''}
      </div>
    </div>
  </article>`;
}
function renderTasks() {
  ensureTasksUI(); ensureClUI(); updateTaskBadge(); renderChecklistCard();
  const g = taskGroups(), box = $('#tasks');
  const total = TGROUPS.reduce((s, [k]) => s + g[k].length, 0);
  box.innerHTML = total ? TGROUPS.filter(([k]) => g[k].length).map(([k, title]) =>
    `<details class="tgroup g-${k}" data-g="${k}"${TF.open[k] ? ' open' : ''}><summary><h3>${title}</h3><span class="cnt">${g[k].length}</span></summary><div class="tlist">${g[k].map(tCard).join('')}</div></details>`).join('')
    : `<p class="muted-card">${TF.who === 'mine' ? 'შენი დავალება ჯერ არ არის.' : 'დავალება ჯერ არ არის.'}</p>`.replace('შენი', 'თქვენი');
  const free = TF.who === 'mine' ? db.tasks.filter(t => t.status !== 'done' && t.assigneeId == null).length : 0;
  const note = $('#tasks-note'); note.hidden = !free;
  if (free) note.innerHTML = `თავისუფალი დავალება, რომლის აღებაც შეგიძლიათ: ${free}. <button type="button" class="link" data-showall>ყველას ჩვენება</button>`;
}
function refreshTaskViews() {
  updateTaskBadge();
  if (document.body.dataset.view === 'tasks') renderTasks(); else if (document.body.dataset.view === 'orders') renderOrders();
  if ($('#dlg-task').open) renderTaskDialog();
}

// ცვლილება (სტატუსი / „ავიღებ“ / „მოვიხსენი“): სია მაშინვე იცვლება, შეცდომისას ბრუნდება
async function setTask(id, patch) {
  const t = taskById(id); if (!t) return false;
  const prev = { ...t };
  if (patch.status !== undefined) {
    t.status = patch.status;
    if (patch.status === 'done') { t.doneBy = ME.id; t.doneByName = ME.name; t.doneAt = new Date().toISOString(); } else { t.doneBy = null; t.doneByName = null; t.doneAt = null; }
    if (patch.status === 'doing' && t.assigneeId == null && !isOwner() && patch.assigneeId === undefined) { t.assigneeId = ME.id; t.assigneeName = ME.name; }
  }
  if (patch.assigneeId !== undefined) { t.assigneeId = patch.assigneeId; t.assigneeName = patch.assigneeId == null ? null : (db.team.find(m => m.id === patch.assigneeId)?.name || (patch.assigneeId === ME.id ? ME.name : null)); }
  refreshTaskViews();
  let ok = false;
  try {
    const { task } = await api(`tasks/${id}`, { method: 'PATCH', body: patch });
    replaceTask(task); ok = true;
    toast(patch.status === 'done' ? 'დავალება შესრულებულია.' : patch.status !== undefined ? `სტატუსი: ${T_STATUS_KA[task.status]}.` : patch.assigneeId == null ? 'შემსრულებელი მოიხსნა.' : `შემსრულებელი: ${task.assigneeName}.`);
  } catch (err) {
    Object.assign(t, prev); toast(err.message);
    if (err.status === 404) { dropTask(id); if ($('#dlg-task').open && sameId(TD.id, id)) $('#dlg-task').close(); }
  }
  refreshTaskViews();
  return ok;
}
function toggleDone(id) {
  const t = taskById(id); if (!t) return;
  if (t.status === 'done') { setTask(id, { status: 'todo' }); return; }
  if (t.photoRequired && !t.photos) { askProof(id, true); return; }
  setTask(id, { status: 'done' });
}

/* ---------- ფოტოები ---------- */
// ბრაუზერში ფოტოს წინასწარ ვამცირებთ (გრძელი გვერდი ≤ 1600 px, JPEG): მობილურ ინტერნეტზე სწრაფად იტვირთება; ვერ გაიხსნა → ორიგინალი იგზავნება
// small — კიდევ უფრო მსუბუქი ვერსია (≤ 720 px) საუბრისა და სიებისთვის; თუ ფოტო თვითონაა მსუბუქი, აღარ სჭირდება
function jpegOf(img, w, h, max, q) {
  const k = Math.min(1, max / Math.max(w, h)), c = document.createElement('canvas'), x = c.getContext('2d');
  c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
  x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.imageSmoothingQuality = 'high'; x.drawImage(img, 0, 0, c.width, c.height);
  return new Promise(r => c.toBlob(blob => r({ blob, w: c.width, h: c.height }), 'image/jpeg', q));
}
async function prepPhoto(file) {
  const type = guessType(file) || 'image/jpeg', name = file.name || 'photo.jpg';
  if (!type.startsWith('image/') || /svg|xml/.test(type)) throw new Error('ეს ფაილი ფოტო არ არის.');
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImg(url), w = img.naturalWidth, h = img.naturalHeight, out = { blob: file, type, name, w, h };
    if (Math.max(w, h) > 1600 || file.size > 1.5 * 1024 * 1024 || /hei[cf]/.test(type)) {
      const j = await jpegOf(img, w, h, 1600, 0.82);
      if (j.blob) Object.assign(out, j, { type: 'image/jpeg', name: name.replace(/\.[^.]+$/, '') + '.jpg' });
    }
    if (out.blob.size > 100 * 1024) { const s = (await jpegOf(img, w, h, 720, 0.7)).blob; if (s && s.size < out.blob.size / 2) out.small = s; }
    return out;
  } catch {
    if (file.size > 25 * 1024 * 1024) throw new Error('ფოტო ძალიან დიდია (მაქსიმუმ 25 MB).');
    return { blob: file, type, name, w: null, h: null };
  } finally { URL.revokeObjectURL(url); }
}
// ფოტო და მისი მსუბუქი ვერსია ერთ მოთხოვნად მიდის: ჯერ ფოტო, ბოლო t ბაიტი კი მსუბუქია
async function sendPhoto(path, file, extra = {}) {
  const p = await prepPhoto(file), q = new URLSearchParams({ name: p.name, type: p.type, w: p.w || '', h: p.h || '', ...extra });
  if (p.small) q.set('t', p.small.size);
  return (await xhrSend('POST', `/api/${path}?${q}`, p.small ? new Blob([p.blob, p.small]) : p.blob, { 'content-type': p.type })).photo;
}
async function sendTaskPhoto(id, file, commentId) {
  return sendPhoto(`tasks/${id}/photos`, file, commentId ? { commentId } : {});
}
async function uploadTaskPhotos(id, files, commentId) {
  const ok = [];
  toast(files.length > 1 ? 'ფოტოები იტვირთება…' : 'ფოტო იტვირთება…');
  for (const f of files) { try { ok.push(await sendTaskPhoto(id, f, commentId)); } catch (e) { toast(e.message); } }
  const t = taskById(id); if (t) { t.photos = (t.photos || 0) + ok.length; refreshTaskViews(); }
  return ok;
}
let PROOF = null;   // { id, thenDone }
function askProof(id, thenDone) {
  PROOF = { id, thenDone };
  if (thenDone) toast('ამ დავალებას ფოტო სჭირდება. გადაიღეთ ან აირჩიეთ ფოტო.');
  $('#task-photo-input').click();
}
$('#task-photo-input').onchange = async e => {
  const files = [...e.target.files]; e.target.value = ''; const p = PROOF; PROOF = null;
  if (!p || !files.length) return;
  const ok = await uploadTaskPhotos(p.id, files);
  if ($('#dlg-task').open && sameId(TD.id, p.id)) loadTaskDetail();
  if (ok.length) { if (p.thenDone) await setTask(p.id, { status: 'done' }); else toast(ok.length > 1 ? 'ფოტოები დაემატა.' : 'ფოტო დაემატა.'); }
};
// ფოტო სრულ ზომაზე: მსუბუქი ვერსია მაშინვე ჩანს, მკაფიო კი მის ადგილს იკავებს, როცა ბოლომდე ჩაიტვირთება. ph — ფოტო, რომელსაც დააჭირეს
let phUrl = '';
function showPhoto(url, ph) {
  const img = $('#ph-img'), small = ph && $('img', ph); phUrl = url;
  if (small?.naturalWidth) { img.src = small.src; img.style.width = `min(100%, ${(86 * small.naturalWidth / small.naturalHeight).toFixed(2)}vh)`; }
  if (!small?.naturalWidth || small.src !== new URL(url, location.href).href) phFull(url); else phState('');
  $('#dlg-photo').showModal();
}
function phState(s) { const e = $('#ph-state'); e.hidden = !s; e.textContent = s === 'bad' ? 'ვერ ჩაიტვირთა. თავიდან ცდა' : 'იტვირთება…'; e.disabled = s !== 'bad'; }
function phFull(url) {
  phState('load');
  loadImg(url).then(() => { if (phUrl === url) { $('#ph-img').src = url; $('#ph-img').style.width = ''; phState(''); } }, () => { if (phUrl === url) phState('bad'); });
}
$('#ph-state').onclick = () => phFull(phUrl);
// ფოტო სიასა და საუბარში: სანამ იტვირთება, ადგილი ციმციმებს; ვერ ჩაიტვირთა — თავისით ცდის, დაჭერა კი მაშინვე ცდის (load/error არ ბუშტავს, ამიტომ capture)
const phOf = e => e.target.tagName === 'IMG' && e.target.closest('.pth');
function phRetry(p) { const img = $('img', p); if (!p.isConnected || !p.classList.contains('bad')) return; p.classList.remove('bad'); img.src = img.src; }
document.addEventListener('load', e => { const p = phOf(e); if (p) { p.classList.add('ok'); p.classList.remove('bad'); } }, true);
document.addEventListener('error', e => {
  const p = phOf(e); if (!p) return;
  p.classList.remove('ok'); p.classList.add('bad');
  const n = p._n = (p._n || 0) + 1; if (n <= 6) setTimeout(phRetry, 2000 * 2 ** n, p);
}, true);
const phRetryAll = () => { if (document.visibilityState === 'visible') $$('.pth.bad').forEach(phRetry); };
addEventListener('online', phRetryAll); document.addEventListener('visibilitychange', phRetryAll);
document.addEventListener('click', e => { const p = e.target.closest('.pth.bad'); if (p) { e.preventDefault(); e.stopPropagation(); phRetry(p); } }, true);
$('#dlg-photo').addEventListener('click', e => { if (e.target === $('#dlg-photo') || e.target === $('.ph-box', $('#dlg-photo'))) $('#dlg-photo').close(); });
$('#dlg-photo').addEventListener('close', () => { phUrl = ''; $('#ph-img').removeAttribute('src'); $('#ph-img').style.width = ''; phZoom.reset(); });
// გახსნილი ფოტო ორი თითით დიდდება, ერთით კი გადაადგილდება: თვითონ სურათი, არა მთელი გვერდი
const phZoom = (() => {
  const img = $('#ph-img'), z = { s: 1, x: 0, y: 0 }; let last = null;
  const draw = () => { img.style.transform = z.s === 1 ? '' : `translate(${z.x}px, ${z.y}px) scale(${z.s})`; };
  const reset = () => { Object.assign(z, { s: 1, x: 0, y: 0 }); last = null; draw(); };
  const point = e => { const [a, b = a] = e.touches; return { n: e.touches.length, x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2, d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) }; };
  const start = e => { last = e.touches.length ? point(e) : null; if (!last && z.s < 1.05) reset(); };
  for (const t of ['touchstart', 'touchend', 'touchcancel']) img.addEventListener(t, start, { passive: true });
  img.addEventListener('touchmove', e => {
    e.preventDefault(); if (!last) return;
    const p = point(e), box = img.parentElement.getBoundingClientRect(), ox = box.left + img.offsetLeft, oy = box.top + img.offsetTop;
    const s = p.n > 1 && last.d ? Math.min(5, Math.max(1, z.s * p.d / last.d)) : z.s, k = s / z.s;
    // თითების შუა წერტილი სურათის იმავე ადგილზე რჩება; კიდეები ჩარჩოს შიგნით არ შემოდის
    z.x = p.x - ox - (last.x - ox - z.x) * k; z.y = p.y - oy - (last.y - oy - z.y) * k; z.s = s;
    z.x = Math.min(0, Math.max(img.offsetWidth * (1 - s), z.x)); z.y = Math.min(0, Math.max(img.offsetHeight * (1 - s), z.y));
    last = p; draw();
  }, { passive: false });
  return { reset };
})();

/* ---------- დავალების დეტალები, კომენტარები ---------- */
const TD = { id: null, photos: [], comments: [], loaded: false, err: '', pend: [] };
const photoThumbs = (tid, list) => list.map(p => `<button type="button" class="pth" data-photo="${p.id}" aria-label="ფოტოს გახსნა"><img loading="lazy" decoding="async" alt="" src="${taskUrl(tid, p.id)}${SMALL}"></button>`).join('');
function openTask(id) {
  const t = taskById(id); if (!t) return;
  TD.id = t.id; TD.photos = []; TD.comments = []; TD.loaded = false; TD.err = ''; clearPending();
  $('#td-ctext').value = ''; $('#td-ctext').style.height = '';
  renderTaskDialog(); $('#dlg-task').showModal(); loadTaskDetail();
}
async function loadTaskDetail() {
  const id = TD.id;
  try {
    const d = await apiRaw(`tasks/${id}`, 'GET');
    if (id !== TD.id) return;
    TD.photos = d.photos; TD.comments = d.comments; TD.loaded = true; TD.err = ''; replaceTask(d.task); updateTaskBadge();
    if (document.body.dataset.view === 'tasks') renderTasks();
  } catch (e) {
    if (id !== TD.id) return;
    if (e.status === 404) { dropTask(id); toast(e.message); $('#dlg-task').close(); refreshTaskViews(); return; }
    if (TD.loaded) toast(e.message); else TD.err = e.message;
  }
  renderTaskDialog();
}
function renderTaskDialog() {
  const t = taskById(TD.id);
  if (!t) { $('#dlg-task').close(); return; }
  $('#td-title').textContent = t.title;
  const can = canChangeT(t), mgr = isOwner(), mine = t.assigneeId === ME.id;
  const direct = TD.photos.filter(p => !p.commentId);
  const asgSel = `<select id="td-asg" aria-label="შემსრულებელი"><option value="">ნებისმიერი</option>${db.team.map(m => `<option value="${m.id}"${m.id === t.assigneeId ? ' selected' : ''}>${esc(m.name)}</option>`).join('')}${t.assigneeId && !db.team.some(m => m.id === t.assigneeId) ? `<option value="${t.assigneeId}" selected>${esc(t.assigneeName || '—')}</option>` : ''}</select>`;
  const asgView = t.assigneeName ? `<span class="asg">${avatar(t.assigneeName, t.assigneeId)}${esc(t.assigneeName)}</span>` : '<span class="asg none">ნებისმიერი</span>';
  const canTake = !mgr && can && !mine && t.assigneeId == null, canRelease = !mgr && mine;
  const ord = t.orderId ? db.orders.find(o => sameId(o.id, t.orderId)) : null;
  $('#td-main').innerHTML = `
    <div class="od-top"><span class="st st-${t.status}">${T_STATUS_KA[t.status]}</span>${t.priority !== 'normal' ? `<span class="prio ${t.priority}">${PRIO_KA[t.priority]}</span>` : ''}${dueChip(t)}</div>
    ${t.description ? `<div class="note"><svg class="ic"><use href="#i-note"/></svg><span>${esc(t.description)}</span></div>` : ''}
    <div class="meta">
      ${t.cbn ? `<span class="who"><svg class="ic"><use href="#i-user"/></svg>დაამატა: ${esc(t.cbn)}</span>` : ''}
      ${t.orderId ? (ord ? `<button type="button" class="link" data-order="${t.orderId}">${orderTitle(ord)}</button>` : `<span>გაყიდვა${t.orderNumber != null ? ' №' + t.orderNumber : ''}</span>`) : ''}
      ${t.status === 'done' && t.doneByName ? `<span class="who">შეასრულა: ${esc(t.doneByName)}${t.doneAt ? ', ' + fmtWhen(t.doneAt) : ''}</span>` : ''}
    </div>
    ${t.photoRequired ? `<div class="proof ${t.photos ? 'ok' : ''}"><svg class="ic"><use href="#i-cam"/></svg><span>${t.photos ? 'ფოტო დართულია — დავალების დასრულება შეიძლება.' : 'ფოტო სავალდებულოა: ფოტოს გარეშე დავალებას ვერ მონიშნავთ შესრულებულად.'}</span></div>` : ''}
    ${can ? `<div class="td-actions">${t.status === 'done'
      ? '<button type="button" class="btn ghost full" data-reopen>თავიდან გახსნა</button>'
      : `<button type="button" class="btn primary full" data-complete><svg class="ic"><use href="#i-check"/></svg>შესრულებულია</button>`}</div>
    ${t.status === 'done' ? '' : `<div class="od-sec">სტატუსი</div>
    <div class="od-status">${['todo', 'doing'].map(s => `<button type="button" class="stb st-${s}${s === t.status ? ' on' : ''}" data-st="${s}"${s === t.status ? ' disabled' : ''}>${T_STATUS_KA[s]}</button>`).join('')}</div>`}` : ''}
    <div class="od-sec">შემსრულებელი</div>
    ${mgr ? asgSel : `<div class="od-asg">${asgView}${canTake ? '<button type="button" class="btn ghost sm" data-take>ავიღებ</button>' : ''}${canRelease ? '<button type="button" class="btn ghost sm" data-release>მოვიხსენი</button>' : ''}</div>`}
    <div class="od-sec">ფოტოები${direct.length ? ` · ${direct.length}` : ''}</div>
    ${direct.length ? `<div class="pgrid">${photoThumbs(t.id, direct)}</div>` : `<p class="meta">${!TD.loaded && t.photos ? 'ფოტოები იტვირთება…' : 'ფოტო ჯერ არ არის დართული.'}</p>`}
    ${can ? '<button type="button" class="btn ghost sm" data-addphoto><svg class="ic"><use href="#i-cam"/></svg>ფოტოს დამატება</button>' : ''}
    ${canEditT(t) || canDeleteT(t) ? `<div class="td-foot">${canEditT(t) ? '<button type="button" class="btn ghost sm" data-edit-task><svg class="ic"><use href="#i-edit"/></svg>რედაქტირება</button>' : ''}${canDeleteT(t) ? '<button type="button" class="btn danger sm" data-del-task><svg class="ic"><use href="#i-trash"/></svg>წაშლა</button>' : ''}</div>` : ''}`;
  $('#td-comments').innerHTML = !TD.loaded ? `<li class="meta">${TD.err ? failed('task', () => { TD.err = ''; renderTaskDialog(); loadTaskDetail(); }, TD.err) : 'იტვირთება…'}</li>` : TD.comments.length ? TD.comments.map(c => {
    const ph = TD.photos.filter(p => p.commentId === c.id);
    return `<li data-cid="${c.id}"><div class="c-h">${avatar(c.by || '?', c.userId)}<b>${esc(c.by || '—')}</b><small>${fmtWhen(c.at)}</small>${c.userId === ME.id || isOwner() ? `<button type="button" class="c-del" data-cdel="${c.id}" aria-label="კომენტარის წაშლა"><svg class="ic"><use href="#i-x"/></svg></button>` : ''}</div>${c.text ? `<div class="c-t">${esc(c.text)}</div>` : ''}${ph.length ? `<div class="pgrid sm">${photoThumbs(t.id, ph)}</div>` : ''}</li>`;
  }).join('') : '<li class="meta">კომენტარი ჯერ არ არის.</li>';
}
$('#td-main').addEventListener('click', async e => {
  const t = taskById(TD.id); if (!t) return;
  const b = n => e.target.closest(n);
  if (b('[data-complete]')) { toggleDone(t.id); }
  else if (b('[data-reopen]')) setTask(t.id, { status: 'todo' });
  else if (b('[data-st]') && !b('[data-st]').disabled) setTask(t.id, { status: b('[data-st]').dataset.st });
  else if (b('[data-take]')) setTask(t.id, { assigneeId: ME.id });
  else if (b('[data-release]')) setTask(t.id, { assigneeId: null });
  else if (b('[data-addphoto]')) askProof(t.id, false);
  else if (b('[data-photo]')) showPhoto(taskUrl(t.id, b('[data-photo]').dataset.photo), b('[data-photo]'));
  else if (b('[data-order]')) { $('#dlg-task').close(); openOrder(b('[data-order]').dataset.order); }
  else if (b('[data-edit-task]')) { $('#dlg-task').close(); openTaskForm(t); }
  else if (b('[data-del-task]')) {
    const pts = ptOn() && t.status === 'done' && t.dueAt && t.assigneeId !== t.cb && db.team.find(m => m.id === t.cb)?.role === 'owner';
    if (!confirm(`წავშალოთ დავალება „${t.title}“? კომენტარები და ფოტოებიც წაიშლება.${pts ? ' ფლორისტს ამ დავალების ქულაც დააკლდება.' : ''}`)) return;
    const id = t.id;
    try { await api(`tasks/${id}`, { method: 'DELETE' }); dropTask(id); $('#dlg-task').close(); refreshTaskViews(); toast('დავალება წაიშალა.'); }
    catch (err) { toast(err.message); if (err.status === 404) { dropTask(id); $('#dlg-task').close(); refreshTaskViews(); } }
  }
});
$('#td-main').addEventListener('change', e => { if (e.target.id === 'td-asg') setTask(TD.id, { assigneeId: e.target.value ? Number(e.target.value) : null }); });
$('#td-comments').addEventListener('click', async e => {
  const ph = e.target.closest('[data-photo]'); if (ph) { showPhoto(taskUrl(TD.id, ph.dataset.photo), ph); return; }
  const d = e.target.closest('[data-cdel]'); if (!d) return;
  if (!confirm('წავშალოთ კომენტარი?')) return;
  try { await api(`tasks/${TD.id}/comments/${d.dataset.cdel}`, { method: 'DELETE' }); await loadTaskDetail(); }
  catch (err) { toast(err.message); }
});
// კომენტარის ფორმა: ტექსტი და/ან ფოტოები
function clearPending() { TD.pend.forEach(p => URL.revokeObjectURL(p.url)); TD.pend = []; renderPending(); }
function renderPending() {
  const box = $('#td-cprev'); box.hidden = !TD.pend.length;
  box.innerHTML = TD.pend.map((p, i) => `<span class="pv"><img alt="" src="${p.url}"><button type="button" data-rm="${i}" aria-label="ფოტოს მოხსნა"><svg class="ic"><use href="#i-x"/></svg></button></span>`).join('');
}
$('#td-cphoto').onclick = () => $('#td-cinput').click();
$('#td-cinput').onchange = e => { for (const f of e.target.files) TD.pend.push({ file: f, url: URL.createObjectURL(f) }); e.target.value = ''; renderPending(); };
$('#td-cprev').addEventListener('click', e => { const r = e.target.closest('[data-rm]'); if (!r) return; const [p] = TD.pend.splice(Number(r.dataset.rm), 1); URL.revokeObjectURL(p.url); renderPending(); });
$('#td-ctext').addEventListener('input', e => { const el = e.target; el.style.height = 'auto'; el.style.height = Math.min(el.scrollHeight, 120) + 'px'; });
$('#td-cform').addEventListener('submit', async e => {
  e.preventDefault();
  const text = $('#td-ctext').value.trim(), files = TD.pend.map(p => p.file), id = TD.id;
  if (!text && !files.length) return;
  const btn = $('#td-csend'); btn.disabled = true;
  try {
    const { comment } = await api(`tasks/${id}/comments`, { method: 'POST', body: { text, withPhotos: files.length > 0 } });
    if (files.length) {
      const ok = await uploadTaskPhotos(id, files, comment.id);
      if (!ok.length && !text) { await api(`tasks/${id}/comments/${comment.id}`, { method: 'DELETE' }).catch(() => {}); toast('ფოტო ვერ აიტვირთა, კომენტარი არ დაემატა.'); return; }
    }
    $('#td-ctext').value = ''; $('#td-ctext').style.height = ''; clearPending();
    if (id === TD.id) await loadTaskDetail();
  } catch (err) { toast(err.message); } finally { btn.disabled = false; }
});
$('#dlg-task').addEventListener('close', () => { TD.id = null; clearPending(); });

/* ---------- დავალების ფორმა ---------- */
let editingTask = null;
const orderOpt = o => `<option value="${o.id}">${esc(o.number != null ? `№${o.number} · ` : '')}${esc(fmtDay(o.date))} · ${itemsLine(o, 2).replace(/<[^>]+>/g, '')}${o.price ? ` · ${money(o.price)}` : ''}</option>`;
function openTaskForm(t, pre = {}) {
  editingTask = t || null;
  $('#tf-title').textContent = t ? 'დავალების რედაქტირება' : 'ახალი დავალება';
  $('#tfm-title').value = t ? t.title : (pre.title || '');
  $('#tfm-desc').value = t ? t.description : '';
  $('#tfm-due').value = t ? toLocalInput(t.dueAt) : '';
  $('#tfm-prio').value = t ? t.priority : 'normal';
  $('#tfm-photo').checked = t ? t.photoRequired : false;
  const asg = $('#tfm-asg');
  if (isOwner()) {
    const list = db.team.map(m => `<option value="${m.id}">${esc(m.name)}</option>`).join('');
    const extra = t && t.assigneeId && !db.team.some(m => m.id === t.assigneeId) ? `<option value="${t.assigneeId}">${esc(t.assigneeName || '—')}</option>` : '';
    asg.innerHTML = `<option value="">ნებისმიერი</option>${list}${extra}`;
    asg.value = t ? (t.assigneeId == null ? '' : String(t.assigneeId)) : (TF.who === 'mine' ? String(ME.id) : '');
    asg.disabled = false;
  } else {                                                       // ფლორისტი: ახალ დავალებას თავის თავს ან მფლობელს აძლევს; რედაქტირებისას შემსრულებელი არ იცვლება
    const owners = t ? [] : db.team.filter(m => m.role === 'owner');
    asg.innerHTML = `<option value="${ME.id}">მე (${esc(ME.name)})</option>` + owners.map(m => `<option value="${m.id}">${nameRole(m)}</option>`).join('');
    asg.value = String(ME.id); asg.disabled = !owners.length;
  }
  const ord = $('#tfm-order'), cur = t?.orderId;
  const list = db.orders.filter(o => !isFinal(o.status)).concat(db.orders.filter(o => isFinal(o.status)).sort(byDayDesc).slice(0, 30));
  if (cur && !list.some(o => sameId(o.id, cur))) { const o = db.orders.find(x => sameId(x.id, cur)); if (o) list.push(o); }
  ord.innerHTML = '<option value="">არ არის</option>' + list.map(orderOpt).join('') + (cur && !list.some(o => sameId(o.id, cur)) ? `<option value="${cur}">გაყიდვა${t.orderNumber != null ? ' №' + t.orderNumber : ''}</option>` : '');
  ord.value = cur ? String(cur) : '';
  $('#tfm-err').textContent = ''; tfmHint();
  $('#dlg-taskform').showModal();
  if (!t) $('#tfm-title').focus();
}
// Boss-ის დავალება ქულას მხოლოდ ვადასთან ერთად იძლევა (functions/_lib/points.js): ფორმა ამას მანამდე ამბობს
function tfmHint() {
  const a = $('#tfm-asg').value, who = a ? db.team.find(m => sameId(m.id, a)) : null;
  $('#tfm-pts').hidden = !(isOwner() && ptOn() && !$('#tfm-due').value && (!a || who?.role === 'florist'));
}
for (const id of ['#tfm-asg', '#tfm-due']) $(id).addEventListener('input', tfmHint);
$('#task-form').addEventListener('submit', async e => {
  e.preventDefault();
  const title = $('#tfm-title').value.trim(), err = $('#tfm-err');
  if (!title) { err.textContent = 'ჩაწერეთ დავალების სათაური.'; $('#tfm-title').focus(); return; }
  const body = { title, description: $('#tfm-desc').value.trim(), dueAt: fromLocalInput($('#tfm-due').value), priority: $('#tfm-prio').value,
    photoRequired: $('#tfm-photo').checked, orderId: $('#tfm-order').value ? Number($('#tfm-order').value) : null };
  if (isOwner() || !editingTask) body.assigneeId = $('#tfm-asg').value ? Number($('#tfm-asg').value) : null;
  const btn = $('#tfm-save'); btn.disabled = true; err.textContent = '';
  try {
    const { task } = await api(editingTask ? `tasks/${editingTask.id}` : 'tasks', { method: editingTask ? 'PUT' : 'POST', body });
    replaceTask(task); $('#dlg-taskform').close(); refreshTaskViews();
    if (editingTask && document.body.dataset.view === 'tasks') { /* სია უკვე განახლდა */ }
    toast(editingTask ? 'დავალება განახლდა.' : !isOwner() && task.assigneeId !== ME.id ? `დავალება დაემატა. შემსრულებელი: ${task.assigneeName}.` : 'დავალება დაემატა.');
    if (!editingTask) $('#tq-title').value = '';
  } catch (ex) { err.textContent = ex.message; } finally { btn.disabled = false; }
});

/* ---------- შეჯამება ---------- */
function flowerTotals(records) {
  const totals = new Map();
  records.forEach(o => o.items.forEach(i => {
    const name = i.name;
    totals.set(name, (totals.get(name) || 0) + i.qty);
  }));
  return [...totals].sort((a, b) => b[1] - a[1]);
}
function barsCard(rows, cls = '') {
  const total = rows.reduce((t, r) => t + r[1], 0), max = rows[0][1];
  return `
    <div class="card table-card ${cls}">
      <div class="t-head"><span>ყვავილი</span><span>რაოდენობა</span></div>
      <ul class="bars">${rows.map(([n, q]) => `
        <li><div class="bar-l"><span>${esc(n)}</span><b>${q}</b></div>
        <div class="bar"><i style="width:${Math.max(4, Math.round(q / max * 100))}%"></i></div></li>`).join('')}
      </ul>
      <div class="t-foot"><span>სულ</span><b>${total}</b></div>
    </div>`;
}
function renderSummary() {
  const inRange = r => summaryRange.has(r);
  const orders = db.orders.filter(o => inRange(o) && isSold(o)); // მოსამზადებელი და გაუქმებული არ ითვლება
  const wos = db.writeoffs.filter(inRange);
  if (!orders.length && !wos.length) { $('#summary').innerHTML = empty('🌱', 'ამ პერიოდში გაყიდვა და ჩამოწერა არ არის.'); return; }
  const sold = flowerTotals(orders), lost = flowerTotals(wos);
  const stems = sold.reduce((t, r) => t + r[1], 0);
  const lostStems = lost.reduce((t, r) => t + r[1], 0);
  const revenue = orders.reduce((t, o) => t + (o.price || 0), 0);
  $('#summary').innerHTML = `
    <div class="stats">
      <div class="stat"><b>${orders.length}</b><span>გაყიდვა</span></div>
      <div class="stat"><b>${nf(stems)}</b><span>ღერო</span></div>
      <div class="stat accent"><b>${nf(revenue.toFixed(0))} ₾</b><span>შემოსავალი</span></div>
    </div>
    <h3 class="sec-h">გაყიდული</h3>
    ${sold.length ? barsCard(sold) : `<div class="card muted-card">ამ პერიოდში გაყიდვა არ არის.</div>`}
    <h3 class="sec-h">ჩამოწერილი${lostStems ? ` <span class="sec-n">${lostStems} ღერო</span>` : ''}</h3>
    ${lost.length ? barsCard(lost, 'loss') : `<div class="card muted-card">ამ პერიოდში ჩამოწერა არ არის.</div>`}`;
}


/* ---------- CSV ---------- */
/* ---------- ფაილის შენახვა (საცავის ფოტო/ვიდეო, CSV, სარეზერვო ასლი) ----------
   კომპიუტერსა და Android-ზე ჩვეულებრივი ჩამოტვირთვაა. iPhone-ზე ეკრანიდან გახსნილ აპს ჩამოტვირთვის ბმული ფაილის გვერდზე გადაჰყავს,
   საიდანაც უკან ვეღარ ბრუნდები, ამიტომ იქ ტელეფონის გაზიარების ფანჯარას ვხსნით (Save Image, Save to Files). ის მხოლოდ ახალი დაჭერის მერე
   იხსნება: თუ ფაილმა დიდხანს იტვირთა და დაჭერას ვადა გაუვიდა, ფანჯარაში „შენახვა“ ჩნდება და კიდევ ერთხელ დაჭერას ელოდება. */
const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const inApp = () => navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
const SHARE_MAX = 200e6;   // გაზიარებისას ფაილი მთლიანად მეხსიერებაშია; ამაზე დიდს iPhone შეიძლება ვერ გაუძლოს
const SV = { n: 0, f: null, file: null, ac: null, state: '' };
const svKind = t => t.startsWith('image/') ? ['ფოტო', 'Save Image: ფოტო გალერეაში შეინახება'] : t.startsWith('video/') ? ['ვიდეო', 'Save Video: ვიდეო გალერეაში შეინახება'] : ['ფაილი', 'Save to Files: ფაილი ტელეფონში შეინახება'];
// სახელს გაფართოება სჭირდება: iPhone მისით ხვდება, რომ ფოტოა
const extName = (name, type) => /\.[a-z0-9]{2,5}$/i.test(name) ? name : name + '.' + (Object.entries(EXT_TYPES).find(([, t]) => t === type)?.[0] || 'bin');
// f: { name, type, size?, url (საიდან იკითხება), dl (ჩვეულებრივი ჩამოტვირთვის მისამართი) } ან { name, type, blob }
function saveFile(f) {
  let can = false;
  if (isIOS()) try { can = (f.size || 0) <= SHARE_MAX && navigator.canShare({ files: [new File(['x'], extName(f.name, f.type), { type: f.type })] }); } catch { /* ძველი iOS */ }
  if (can) return shareFile(f);
  if (isIOS() && inApp()) { SV.n++; SV.f = f; svShow('no'); return; }
  const a = document.createElement('a'), tmp = f.blob && URL.createObjectURL(f.blob);
  a.href = tmp || f.dl; a.download = f.name;
  document.body.appendChild(a); a.click(); a.remove();
  if (tmp) setTimeout(() => URL.revokeObjectURL(tmp), 1000);
}
function svShow(state, msg) {
  const { f } = SV, [what, how] = svKind(f.type), go = $('#sv-go'), bar = $('#sv-bar'), d = $('#dlg-save');
  SV.state = state;
  $('#sv-t').textContent = { load: `${what} იტვირთება…`, ready: `${what} მზადაა`, bad: 'შენახვა ვერ მოხერხდა', no: 'აპიდან ვერ შეინახება' }[state];
  $('#sv-name').textContent = f.name;
  bar.hidden = state !== 'load'; if (state === 'load') bar.removeAttribute('value');
  $('#sv-msg').textContent = msg ?? { load: '', ready: `შეეხეთ „შენახვას“ და აირჩიეთ ${how}.`, bad: '', no: `${(f.size || 0) > SHARE_MAX ? `ფაილი დიდია (${fmtSize(f.size)}).` : 'ტელეფონს ძველი iOS აქვს.'} გახსენით ${location.host} Safari-ში და იქიდან ჩამოტვირთეთ.` }[state];
  go.hidden = state === 'load' || state === 'no'; go.textContent = state === 'bad' ? 'თავიდან ცდა' : 'შენახვა';
  if (!d.open) d.showModal();
}
async function shareFile(f) {
  SV.ac?.abort();
  const n = ++SV.n, live = () => SV.n === n; Object.assign(SV, { f, file: null, ac: new AbortController() });
  const ac = SV.ac, slow = f.blob ? 0 : setTimeout(() => live() && svShow('load'), 250);   // უკვე ჩატვირთული ფოტო მაშინვე მზადაა: ზედმეტი ფანჯარა არ აციმციმდება
  try {
    const blob = f.blob || await readFile(f, ac, (got, all) => {
      if (!live() || SV.state !== 'load' || !$('#dlg-save').open) return;
      $('#sv-bar').value = Math.min(100, got / all * 100); $('#sv-msg').textContent = `${fmtSize(got)} / ${fmtSize(all)}`;
    });
    if (!live()) return;
    SV.file = new File([blob], extName(f.name, f.type), { type: f.type });
  } catch (e) {
    if (live() && !(e instanceof ApiError && e.status === 401)) svShow('bad', e instanceof ApiError ? e.message : 'ინტერნეტთან კავშირი გაწყდა. შეამოწმეთ ინტერნეტი და სცადეთ თავიდან.');
    return;
  } finally { clearTimeout(slow); }
  if (navigator.userActivation?.isActive === false) return svShow('ready');
  if ($('#dlg-save').open) svShow('ready');
  svShare(false);
}
// tapped: ახლახან დააჭირეს „შენახვას“, ანუ უარი უკვე ნამდვილი შეცდომაა და არა ვადაგასული დაჭერა
async function svShare(tapped) {
  const n = SV.n, d = $('#dlg-save');
  try { await navigator.share({ files: [SV.file] }); }
  catch (e) {
    if (SV.n !== n) return;
    if (e.name === 'NotAllowedError' && !tapped) return svShow('ready');
    if (e.name !== 'AbortError') return svShow('bad', 'ტელეფონმა შენახვის ფანჯარა ვერ გახსნა. სცადეთ თავიდან, ან აპი დახურეთ და ხელახლა გახსენით.');   // AbortError: უბრალოდ დახურეს
  }
  if (SV.n !== n) return;
  if (d.open) d.close(); else svDrop();
}
function svDrop() { SV.n++; SV.ac?.abort(); Object.assign(SV, { f: null, file: null, ac: null, state: '' }); }
$('#dlg-save').addEventListener('close', svDrop);
$('#sv-go').onclick = () => { if (SV.state === 'ready') svShare(true); else if (SV.state === 'bad') shareFile(SV.f); };
// მთლიანი ფაილი: 30 წამით გაჩერებული ჩამოტვირთვა წყდება; ნაკლული ფაილი არასოდეს ინახება. ჯერ ბრაუზერის მეხსიერება იკითხება (გახსნილი ფოტო უკვე იქაა)
async function readFile(f, ac, prog) {
  for (const cache of ['default', 'reload']) {
    let t; const tick = () => { clearTimeout(t); t = setTimeout(() => ac.abort(), 30000); };
    try {
      tick();
      const r = await fetch(f.url, { credentials: 'same-origin', cache, signal: ac.signal });
      if (r.status === 401) { clearCache().then(() => { location.href = '/login'; }); throw new ApiError('სესია ამოიწურა. შედით თავიდან.', 401); }
      if (!r.ok) throw new ApiError((await r.json().catch(() => null))?.error || `შეცდომა (${r.status}). სცადეთ თავიდან.`, r.status);
      const all = f.size || Number(r.headers.get('content-length')) || 0, rd = r.body.getReader(), parts = []; let got = 0;
      for (;;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); got += value.length; tick(); if (all) prog(got, all); }
      if (got && (!all || got === all)) return new Blob(parts, { type: f.type });
    } finally { clearTimeout(t); }
  }
  throw new Error('short');
}

$('#btn-csv').onclick = () => {
  const list = visibleOrders();
  if (!list.length) { toast(db.orders.length ? 'არჩეულ პერიოდში ჩამოსატვირთი გაყიდვა არ არის.' : 'ჩამოსატვირთი გაყიდვა ჯერ არ არის.'); return; }
  const head = ['ნომერი', 'თარიღი', 'ყვავილი', 'რაოდენობა', 'ფასი (₾)', 'შენიშვნა', 'სტატუსი', 'გადახდა', 'შემკვეთი', 'შემკვეთის ტელეფონი', 'მიმღები', 'მიმღების ტელეფონი', 'მისამართი', 'ვინ ჩაწერა'];
  const paidKa = v => v === true ? 'გადახდილია' : v === false ? 'გადასახდელია' : '';
  const cell = v => { const s = String(v ?? ''); return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const lines = [head.map(cell).join(',')];
  [...list].sort((a, b) => (a.number ?? Infinity) - (b.number ?? Infinity) || dayOf(a.date).localeCompare(dayOf(b.date))).forEach(o => {
    o.items.forEach((i, idx) => lines.push([
      o.number ?? '', dayOf(o.date),
      i.name, i.qty, idx === 0 ? (o.price ?? '') : '', idx === 0 ? o.note : '', idx === 0 ? statusKa(o.status) : '',
      ...(idx === 0 ? [paidKa(o.paid), o.customerName, o.customerPhone, o.recipientName, o.recipientPhone, o.address, o.cbn || ''] : ['', '', '', '', '', '', '']),
    ].map(cell).join(',')));
  });
  saveFile({ name: `gayidvebi-${ordersRange.slug()}.csv`, type: 'text/csv', blob: new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }) });
};

/* ---------- საცავი (ფოტო/ვიდეო; ფაილები Cloudflare R2-ში ინახება) ---------- */
const MEDIA = { items: [], next: null, kind: '', stats: null, loaded: false, loading: false, at: 0, gen: 0, err: '' };
const SINGLE_LIMIT = 50 * 1024 * 1024;   // ამაზე დიდი ფაილი ნაწილ-ნაწილ (multipart) იტვირთება
const MAX_UPLOAD = 2 * 1024 ** 3;
const fmtSize = b => b >= 1e9 ? (b / 1e9).toFixed(2) + ' GB' : b >= 1e6 ? (b / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1e3)) + ' KB';
const fmtDur = s => { s = Math.round(s || 0); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60); return (h ? h + ':' + pad(m) : m) + ':' + pad(s % 60); };
const fileUrl = (it, dl) => `/api/media/${it.id}/file${dl ? '?download=1' : ''}`;
const thumbUrl = it => `/api/media/${it.id}/thumb`;
const EXT_TYPES = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', heic: 'image/heic', heif: 'image/heif',
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mkv: 'video/x-matroska', '3gp': 'video/3gpp' };
const guessType = f => f.type || EXT_TYPES[(/\.([a-z0-9]+)$/i.exec(f.name) || [])[1]?.toLowerCase()] || '';

async function loadMedia(reset) {
  if (reset) { MEDIA.gen++; MEDIA.loading = false; MEDIA.next = null; MEDIA.loaded = false; }
  else if (MEDIA.loading || !MEDIA.loaded || MEDIA.next == null) return;
  const gen = MEDIA.gen; MEDIA.loading = true; MEDIA.err = '';
  if (reset && !MEDIA.items.length) renderMedia();
  try {
    const q = new URLSearchParams({ limit: '60' });
    if (MEDIA.kind) q.set('kind', MEDIA.kind);
    if (!reset) q.set('before', MEDIA.next);
    const d = await apiRaw('media?' + q, 'GET');
    if (gen !== MEDIA.gen) return;
    const from = reset ? 0 : MEDIA.items.length;
    if (reset) MEDIA.items = d.items;
    else { const have = new Set(MEDIA.items.map(i => i.id)); MEDIA.items.push(...d.items.filter(i => !have.has(i.id))); }
    MEDIA.next = d.next; MEDIA.loaded = true; MEDIA.at = Date.now();
    if (d.stats) MEDIA.stats = d.stats;
    MEDIA.loading = false;
    renderMedia(reset ? undefined : from);
    if (V.open) vRender(false);
  } catch (e) {
    if (gen === MEDIA.gen) { MEDIA.loading = false; MEDIA.err = MEDIA.loaded ? '' : e.message; if (MEDIA.loaded) toast(e.message); renderMedia(); }
  }
}
function mediaEnter() {
  if (!MEDIA.loaded && !MEDIA.loading && !MEDIA.err) loadMedia(true);
}

const mcell = it => `<button type="button" class="mcell" data-id="${it.id}" aria-label="${esc(it.name)}">
  <span class="ph"><svg class="ic"><use href="#${it.kind === 'video' ? 'i-play' : 'i-media'}"/></svg></span>
  ${it.kind === 'video' && !it.thumb ? '' : `<img loading="lazy" decoding="async" alt="" src="${it.thumb ? thumbUrl(it) : fileUrl(it)}">`}
  ${it.kind === 'video' ? `<span class="vb"><svg class="ic"><use href="#i-play"/></svg>${it.dur ? fmtDur(it.dur) : 'ვიდეო'}</span>` : ''}
</button>`;

function renderMedia(appendFrom) {
  const grid = $('#media-grid');
  if (typeof appendFrom === 'number' && appendFrom > 0) grid.insertAdjacentHTML('beforeend', MEDIA.items.slice(appendFrom).map(mcell).join(''));
  else grid.innerHTML = MEDIA.items.map(mcell).join('');
  const s = MEDIA.stats;
  $('#media-stats').textContent = s && (s.photos || s.videos) ? `${s.photos} ფოტო · ${s.videos} ვიდეო · ${fmtSize(s.bytes)}` : '';
  const empty = $('#media-empty');
  if (!MEDIA.items.length) {
    empty.hidden = false;
    if (MEDIA.err) empty.innerHTML = failed('media', () => loadMedia(true), MEDIA.err); else empty.textContent = !MEDIA.loaded ? 'იტვირთება…'
      : MEDIA.kind === 'photo' ? 'ფოტო ჯერ არ არის ატვირთული.' : MEDIA.kind === 'video' ? 'ვიდეო ჯერ არ არის ატვირთული.'
      : 'საცავი ჯერ ცარიელია. ფოტოების ან ვიდეოების ასატვირთად დააჭირეთ ღილაკს „ფაილების ატვირთვა“.';
  } else empty.hidden = true;
  $('#media-more').hidden = MEDIA.next == null;
  watchMore();
}
let moreObs;
function watchMore() {
  if (!('IntersectionObserver' in window)) return;
  moreObs ||= new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) loadMedia(false); }, { rootMargin: '600px' });
  moreObs.disconnect(); if (!$('#media-more').hidden) moreObs.observe($('#media-more'));
}
$('#btn-media-more').onclick = () => loadMedia(false);
// მინიატურის ჩატვირთვის/შეცდომის დამუშავება (load/error არ ბუშტავს — capture)
$('#media-grid').addEventListener('load', e => { if (e.target.tagName === 'IMG') { e.target.classList.add('ok'); } }, true);
$('#media-grid').addEventListener('error', e => {
  const img = e.target; if (img.tagName !== 'IMG') return;
  const it = MEDIA.items.find(i => String(i.id) === img.closest('.mcell')?.dataset.id);
  const n = Number(img.dataset.n || 0) + 1;
  if (it?.thumb && n <= 4) { img.dataset.n = n; setTimeout(() => { if (img.isConnected) img.src = img.src; }, 2000 * n); } else img.remove();   // მინიატურას თავიდან ვცდით; რამდენიმე მეგაბაიტიან ორიგინალს სიაში არ ვტვირთავთ
}, true);
$('#media-grid').addEventListener('click', e => {
  const c = e.target.closest('.mcell'); if (!c) return;
  const i = MEDIA.items.findIndex(x => String(x.id) === c.dataset.id);
  if (i >= 0) vOpen(i);
});
$('#media-filter').addEventListener('click', e => {
  const b = e.target.closest('.chip'); if (!b || b.dataset.kind === MEDIA.kind) return;
  MEDIA.kind = b.dataset.kind;
  $$('.chip', $('#media-filter')).forEach(c => { const on = c === b; c.classList.toggle('active', on); c.setAttribute('aria-selected', on); });
  MEDIA.items = []; loadMedia(true);
});

/* --- ატვირთვა --- */
function xhrSend(method, url, body, headers = {}, onProgress) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open(method, url); x.withCredentials = true;
    for (const [k, v] of Object.entries(headers)) x.setRequestHeader(k, v);
    if (onProgress) x.upload.onprogress = e => { if (e.lengthComputable) onProgress(e.loaded, e.total); };
    x.onerror = x.ontimeout = () => reject(new ApiError('ინტერნეტთან კავშირი ვერ მოხერხდა. შეამოწმეთ ინტერნეტი და სცადეთ თავიდან.', 0));
    x.onload = () => {
      let d = null; try { d = JSON.parse(x.responseText); } catch {}
      if (x.status === 401) { clearCache().then(() => { location.href = '/login'; }); return reject(new ApiError('სესია ამოიწურა. შედით თავიდან.', 401)); }
      if (x.status >= 200 && x.status < 300) resolve(d);
      else reject(new ApiError(d?.error || `შეცდომა (${x.status}). სცადეთ თავიდან.`, x.status));
    };
    x.send(body);
  });
}
const loadImg = (src) => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('img')); i.src = src; });
function thumbBlob(source, w, h) {
  const k = Math.min(1, 480 / Math.max(w, h)), c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
  c.getContext('2d').drawImage(source, 0, 0, c.width, c.height);
  return new Promise(res => c.toBlob(b => res(b), 'image/jpeg', 0.78));
}
// ზომები + JPEG მინიატურა (ვიდეოსთვის — პირველი კადრი). შეცდომისას მინიატურის გარეშე გრძელდება.
async function probe(file, type) {
  const info = { w: null, h: null, dur: null, thumb: null };
  const url = URL.createObjectURL(file);
  try {
    if (type.startsWith('image/')) {
      const img = await loadImg(url);
      info.w = img.naturalWidth; info.h = img.naturalHeight;
      if (info.w && info.h) info.thumb = await thumbBlob(img, info.w, info.h);
    } else {
      await new Promise(resolve => {
        const v = document.createElement('video');
        v.muted = true; v.playsInline = true; v.preload = 'auto'; v.setAttribute('playsinline', ''); v.setAttribute('muted', '');
        const done = () => { clearTimeout(t); v.removeAttribute('src'); v.load(); resolve(); };
        const t = setTimeout(done, 12000);
        v.onerror = done;
        v.onloadedmetadata = () => {
          info.w = v.videoWidth || null; info.h = v.videoHeight || null; info.dur = isFinite(v.duration) ? v.duration : null;
          try { v.currentTime = Math.min(1, (v.duration || 2) / 10); } catch { done(); }
        };
        v.onseeked = async () => {
          try { if (v.videoWidth) info.thumb = await thumbBlob(v, v.videoWidth, v.videoHeight); } catch {}
          done();
        };
        v.src = url;
      });
    }
  } catch {} finally { URL.revokeObjectURL(url); }
  return info;
}

const UP = { queue: [], busy: false, ok: 0, fail: 0 };
window.addEventListener('beforeunload', e => { if (UP.busy) { e.preventDefault(); e.returnValue = ''; } });
$('#btn-upload').onclick = () => $('#media-input').click();
$('#media-input').onchange = e => { const files = [...e.target.files]; e.target.value = ''; enqueueUploads(files); };
function enqueueUploads(files) {
  const box = $('#up-list');
  for (const file of files) {
    const el = document.createElement('div');
    el.className = 'up-item';
    el.innerHTML = `<div class="up-row"><span class="up-name">${esc(file.name)}</span><span class="up-st">ელოდება</span></div><div class="up-bar"><i></i></div>`;
    box.prepend(el);
    UP.queue.push({ file, el });
  }
  box.hidden = !box.children.length;
  if (!UP.busy) runUploads();
}
const upSet = (t, text, pct, cls) => {
  if (text != null) $('.up-st', t.el).textContent = text;
  if (pct != null) $('.up-bar i', t.el).style.width = pct + '%';
  if (cls) t.el.classList.add(cls);
};
async function runUploads() {
  UP.busy = true; UP.ok = 0; UP.fail = 0;
  while (UP.queue.length) {
    const t = UP.queue.shift();
    try { await uploadOne(t); UP.ok++; }
    catch (e) {
      UP.fail++;
      t.el.classList.add('err'); upSet(t, e.message, 100);
      const b = document.createElement('button'); b.type = 'button'; b.className = 'up-retry'; b.textContent = 'თავიდან ცდა';
      b.onclick = () => { b.remove(); t.el.classList.remove('err'); upSet(t, 'ელოდება', 0); UP.queue.push(t); if (!UP.busy) runUploads(); };
      t.el.appendChild(b);
    }
  }
  UP.busy = false;
  if (UP.ok && !UP.fail) toast(UP.ok === 1 ? 'ფაილი აიტვირთა.' : `აიტვირთა ${UP.ok} ფაილი.`);
  else if (UP.fail) toast(UP.ok ? `აიტვირთა ${UP.ok}, ვერ აიტვირთა ${UP.fail}.` : (UP.fail === 1 ? 'ფაილი ვერ აიტვირთა.' : `ვერ აიტვირთა ${UP.fail} ფაილი.`));
}
async function uploadOne(t) {
  const f = t.file, type = guessType(f);
  if (!/^(image|video)\//.test(type) || /svg|xml/.test(type)) throw new Error('ფოტო ან ვიდეო არ არის.');
  if (!f.size) throw new Error('ფაილი ცარიელია.');
  if (f.size > MAX_UPLOAD) throw new Error('ძალიან დიდია (მაქსიმუმ 2 GB).');
  upSet(t, 'მზადდება…', 0);
  const info = await probe(f, type);
  const meta = { w: info.w || '', h: info.h || '', d: info.dur || '' };
  const prog = (loaded, total) => { const p = Math.min(99, Math.floor(loaded / total * 100)); upSet(t, `${p}%`, p); };
  let item;
  if (f.size <= SINGLE_LIMIT) {
    const q = new URLSearchParams({ name: f.name, type, ...meta });
    item = (await xhrSend('POST', '/api/media?' + q, f, { 'content-type': type }, prog)).item;
  } else item = await uploadMulti(f, type, meta, prog);
  if (info.thumb) {
    try { item = (await xhrSend('PUT', `/api/media/${item.id}/thumb`, info.thumb, { 'content-type': 'image/jpeg' })).item; } catch {}
  }
  upSet(t, 'დასრულდა', 100, 'done');
  setTimeout(() => { t.el.remove(); $('#up-list').hidden = !$('#up-list').children.length; }, 5000);
  mediaAdded(item);
}
async function uploadMulti(f, type, meta, prog) {
  const init = await apiRaw('media/multipart', 'POST', { name: f.name, type, size: f.size });
  const ps = init.partSize, total = Math.ceil(f.size / ps), parts = [];
  const q = n => `?key=${encodeURIComponent(init.key)}${n ? '&part=' + n : ''}`;
  try {
    let sent = 0;
    for (let n = 1; n <= total; n++) {
      const blob = f.slice((n - 1) * ps, n * ps);
      for (let attempt = 1; ; attempt++) {
        try {
          parts.push(await xhrSend('PUT', `/api/media/multipart/${init.uploadId}${q(n)}`, blob, {}, (l) => prog(sent + l, f.size)));
          break;
        } catch (e) {
          if (e.status === 401 || (e.status >= 400 && e.status < 500) || attempt >= 4) throw e;
          await new Promise(r => setTimeout(r, 800 * attempt));
        }
      }
      sent += blob.size;
    }
    const d = await apiRaw(`media/multipart/${init.uploadId}${q()}`, 'POST', { parts, name: f.name, type, ...meta });
    return d.item;
  } catch (e) {
    apiRaw(`media/multipart/${init.uploadId}${q()}`, 'DELETE').catch(() => {});
    throw e;
  }
}
function mediaAdded(item) {
  if (!MEDIA.loaded && !MEDIA.loading) { MEDIA.items = []; }
  if (!MEDIA.kind || MEDIA.kind === item.kind) {
    if (!MEDIA.items.some(i => i.id === item.id)) MEDIA.items.unshift(item);
  }
  const s = MEDIA.stats ||= { photos: 0, videos: 0, bytes: 0 };
  s[item.kind === 'video' ? 'videos' : 'photos']++; s.bytes += item.size;
  if (document.body.dataset.view === 'media' || MEDIA.loaded) renderMedia();
}

/* --- სრულეკრანიანი ნახვა --- */
const V = { open: false, idx: -1, id: null };
const vEl = $('#viewer'), vStage = $('#v-stage'), vNote = $('#v-note');
const vItem = () => MEDIA.items[V.idx];
function vClear() {
  const vid = $('video', vStage); if (vid) { vid.pause(); vid.removeAttribute('src'); vid.load(); }
  vStage.innerHTML = '';
}
function vTotal() { const s = MEDIA.stats; if (!s) return MEDIA.items.length; return MEDIA.kind === 'photo' ? s.photos : MEDIA.kind === 'video' ? s.videos : s.photos + s.videos; }
function vRender(fresh = true, dir = 0) {
  const it = vItem(); if (!it) return;
  V.id = it.id;
  vEl.classList.toggle('is-video', it.kind === 'video');
  $('#v-count').textContent = `${V.idx + 1} / ${Math.max(vTotal(), MEDIA.items.length)}`;
  const d = new Date(it.at);
  $('#v-meta').textContent = [it.name, `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}, ${pad(d.getHours())}:${pad(d.getMinutes())}`, fmtSize(it.size), it.w && it.h ? `${it.w}×${it.h}` : '', it.cbn ? `დაამატა: ${it.cbn}` : ''].filter(Boolean).join(' · ');
  $('#v-del').hidden = !can.del(it);
  $('#v-prev').hidden = V.idx <= 0;
  $('#v-next').hidden = V.idx >= MEDIA.items.length - 1 && MEDIA.next == null;
  if (!fresh) return;
  vNote.value = it.note || ''; vNote.blur();
  vClear();
  if (it.kind === 'video') {
    vStage.innerHTML = `<video controls playsinline webkit-playsinline preload="metadata" ${it.thumb ? `poster="${thumbUrl(it)}"` : ''} src="${fileUrl(it)}"></video>`;
  } else {
    vStage.innerHTML = `<div class="v-spin"></div><img alt="${esc(it.name)}" draggable="false" src="${fileUrl(it)}">`;
    const img = $('img', vStage);
    img.onload = img.onerror = () => $('.v-spin', vStage)?.remove();
  }
  if (dir) vStage.firstElementChild?.animate([{ transform: `translateX(${dir * 40}px)`, opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 200, easing: 'ease-out' });
  // მეზობელი ფოტოები წინასწარ
  [MEDIA.items[V.idx + 1], MEDIA.items[V.idx - 1]].forEach(n => { if (n && n.kind === 'photo') new Image().src = fileUrl(n); });
}
function vOpen(i) {
  V.open = true; V.idx = i;
  vEl.hidden = false; document.body.classList.add('v-open');
  history.pushState({ v: 1 }, '');
  vRender();
}
function vHide() {
  if (!V.open) return;
  V.open = false; vEl.hidden = true; document.body.classList.remove('v-open'); vClear();
}
function vClose() { flushNote(); if (history.state && history.state.v) history.back(); else vHide(); }
window.addEventListener('popstate', () => { if (V.open) { flushNote(); vHide(); } });
async function vGo(dir) {
  flushNote();
  let i = V.idx + dir;
  if (i < 0) return;
  if (i >= MEDIA.items.length) {
    if (MEDIA.next == null) return;
    await loadMedia(false);
    if (i >= MEDIA.items.length) return;
  }
  V.idx = i; vRender(true, dir);
  if (MEDIA.next != null && V.idx >= MEDIA.items.length - 6) loadMedia(false);
}
$('#v-close').onclick = vClose;
$('#v-prev').onclick = () => vGo(-1);
$('#v-next').onclick = () => vGo(1);
document.addEventListener('keydown', e => {
  if (!V.open || $('#dlg-save').open) return;
  if (e.key === 'Escape') vClose();
  else if (e.target.tagName !== 'INPUT' && e.key === 'ArrowLeft') vGo(-1);
  else if (e.target.tagName !== 'INPUT' && e.key === 'ArrowRight') vGo(1);
});
// გადაფურცვლა (swipe)
let tx = null;
vStage.addEventListener('touchstart', e => {
  if (e.touches.length !== 1) { tx = null; return; }
  const t = e.touches[0], r = vStage.getBoundingClientRect();
  const onControls = vItem()?.kind === 'video' && t.clientY > r.bottom - 90; // ვიდეოს კონტროლების ზოლზე გადაფურცვლა არ ვრცელდება
  tx = onControls ? null : { x: t.clientX, y: t.clientY };
}, { passive: true });
vStage.addEventListener('touchend', e => {
  if (!tx) return;
  const t = e.changedTouches[0], dx = t.clientX - tx.x, dy = t.clientY - tx.y; tx = null;
  if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) vGo(dx < 0 ? 1 : -1);
}, { passive: true });

// შენიშვნა
let noteSaving = Promise.resolve();
function flushNote() {
  const it = vItem(); if (!it || vNote.value.trim() === (it.note || '')) return;
  const v = vNote.value.trim(), id = it.id;
  noteSaving = apiRaw(`media/${id}`, 'PATCH', { note: v }).then(d => {
    const x = MEDIA.items.find(i => i.id === id); if (x) x.note = d.item.note;
    toast('შენიშვნა შენახულია.');
  }).catch(e => toast(e.message));
}
vNote.addEventListener('change', flushNote);
vNote.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); vNote.blur(); } });

$('#v-dl').onclick = () => { const it = vItem(); if (it) saveFile({ name: it.name, type: it.mime, size: it.size, url: fileUrl(it), dl: fileUrl(it, true) }); };

// წაშლა
$('#v-del').onclick = async () => {
  const it = vItem(); if (!it) return;
  if (!confirm(`წაიშალოს ${it.kind === 'video' ? 'ვიდეო' : 'ფოტო'}? ამ მოქმედებას ვეღარ გააუქმებთ.`)) return;
  const btn = $('#v-del'); btn.disabled = true;
  try {
    await apiRaw(`media/${it.id}`, 'DELETE');
    const s = MEDIA.stats; if (s) { s[it.kind === 'video' ? 'videos' : 'photos'] = Math.max(0, s[it.kind === 'video' ? 'videos' : 'photos'] - 1); s.bytes = Math.max(0, s.bytes - it.size); }
    MEDIA.items.splice(V.idx, 1);
    renderMedia();
    toast(it.kind === 'video' ? 'ვიდეო წაიშალა.' : 'ფოტო წაიშალა.');
    if (!MEDIA.items.length) vClose();
    else { V.idx = Math.min(V.idx, MEDIA.items.length - 1); vRender(); }
  } catch (e) { toast(`ვერ წაიშალა: ${e.message}`); }
  finally { btn.disabled = false; }
};

/* ---------- გასვლა ---------- */
async function doLogout() {
  if (!confirm('გამოხვიდეთ ანგარიშიდან?')) return;
  await clearCache();
  await window.pushOff?.();   // ამ მოწყობილობაზე შეტყობინებებიც წყდება
  try { await fetch('/api/logout', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', credentials: 'same-origin' }); } catch {}
  location.replace('/login');
}

/* ---------- ანგარიში: სათაური, როლები, პაროლის შეცვლა ---------- */
const initial = n => [...String(n || '?').trim()][0]?.toUpperCase() || '?';
function applyRole() {
  if (!ME) return;
  const rk = ROLE_KA[ME.role] || ME.role;
  document.body.dataset.role = ME.role;
  $('#who-av').textContent = initial(ME.name);
  $('#acct-av').textContent = initial(ME.name); $('#acct-name').textContent = ME.name; $('#acct-meta').textContent = ME.name === rk ? ME.login : `${rk} · ${ME.login}`;
  $('#btn-account').title = ME.name;
  $('#btn-acct-staff').hidden = !can.users;
  updateTaskBadge();
  $('#btn-flowers').hidden = db.flowapp;   // სია FlowApp-იდან მოდის: დამატება და გადარქმევა იქ ხდება
  $('#order-form').hidden = !can.write; $('#fab-new').hidden = !can.write;
  if (!canSee(document.body.dataset.view)) show('orders');
}
const dlgClose = d => d.close();
document.addEventListener('click', e => { const b = e.target.closest('[data-close]'); if (b) dlgClose(b.closest('dialog')); });
// ფონზე დაჭერით დახურვა
$$('dialog').forEach(d => d.addEventListener('click', e => { if (e.target === d) d.close(); }));
$('#btn-account').onclick = () => $('#dlg-account').showModal();
$('#btn-acct-logout').onclick = () => { $('#dlg-account').close(); doLogout(); };
$('#btn-acct-staff').onclick = () => { $('#dlg-account').close(); show('staff'); };

// ადვილად წასაკითხი შემთხვევითი პაროლი (გამოსარიცხია ერთმანეთს მსგავსი სიმბოლოები)
function genPassword(n = 10) {
  const A = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789', r = new Uint32Array(n); crypto.getRandomValues(r);
  return [...r].map(x => A[x % A.length]).join('');
}
document.addEventListener('click', e => { const b = e.target.closest('[data-gen]'); if (b) { const i = $('#' + b.dataset.gen); i.value = genPassword(); i.dispatchEvent(new Event('input')); } });
const setBusy = (btn, on, label) => { btn.disabled = on; if (label) btn.textContent = on ? 'ინახება…' : label; };

$('#btn-chpw').onclick = () => {
  $('#dlg-account').close();
  $('#chpw-form').reset(); $('#chpw-err').textContent = ''; $('#chpw-user').value = ME.login;
  $('#dlg-chpw').showModal();
};
$('#chpw-form').addEventListener('submit', async e => {
  e.preventDefault();
  const err = $('#chpw-err'), cur = $('#chpw-cur').value, n1 = $('#chpw-new').value, n2 = $('#chpw-new2').value, btn = $('#chpw-save');
  err.textContent = '';
  if (!cur) { err.textContent = 'ჩაწერეთ მიმდინარე პაროლი.'; return; }
  if (n1.length < 8) { err.textContent = 'ახალი პაროლი მინიმუმ 8 სიმბოლოსგან უნდა შედგებოდეს.'; return; }
  if (n1 !== n2) { err.textContent = 'ახალი პაროლები ერთმანეთს არ ემთხვევა.'; return; }
  setBusy(btn, true, 'შენახვა');
  try {
    await api('me/password', { method: 'POST', body: { current: cur, next: n1 } });
    $('#dlg-chpw').close(); toast('პაროლი შეიცვალა.'); window.pushRefresh?.();
  } catch (ex) { err.textContent = ex.message; }
  setBusy(btn, false, 'შენახვა');
});

/* ---------- თანამშრომლები (მხოლოდ მფლობელი) ---------- */
const STAFF = { users: null, loading: false, err: '' };
async function loadStaff() {
  if (STAFF.loading) return;
  STAFF.loading = true;
  try { STAFF.users = (await apiRaw('users', 'GET')).users; STAFF.err = ''; }
  catch (e) { STAFF.err = e.message; }
  STAFF.loading = false;
  renderStaff(true);
}
function renderStaff(fromLoad) {
  if (!fromLoad) loadBackups();
  const box = $('#staff-list');
  if (!STAFF.users) { box.innerHTML = STAFF.err && !STAFF.loading ? failed('staff', () => { STAFF.err = ''; renderStaff(); }, STAFF.err) : loading; if (!fromLoad) loadStaff(); return; }
  if (!fromLoad && !STAFF.loading) loadStaff(); // ყოველ გახსნაზე ფონური განახლება
  box.innerHTML = STAFF.users.map(u => `
    <article class="card user${u.active ? '' : ' off'}" data-id="${u.id}">
      <div class="card-h">
        <div class="num">${esc(u.name)}</div>
        <span class="role r-${esc(u.role)}">${esc(ROLE_KA[u.role] || u.role)}</span>
      </div>
      <div class="meta">
        <span><svg class="ic"><use href="#i-user"/></svg>${esc(u.login)}</span>
        ${u.id === ME.id ? '<span class="badge you">ეს თქვენ ხართ</span>' : ''}${u.active ? '' : '<span class="badge off">გათიშულია</span>'}${u.hasPassword ? '' : '<span class="badge">პაროლი არ აქვს</span>'}
      </div>
      <div class="card-a">
        <button class="btn ghost sm" data-uedit="${u.id}" aria-label="${esc(u.name)}: რედაქტირება" title="რედაქტირება"><svg class="ic"><use href="#i-edit"/></svg></button>
        ${u.id === ME.id ? '' : `<button class="btn ${u.hasPassword ? 'ghost' : 'primary'} sm" data-ureset="${u.id}">${u.hasPassword ? 'პაროლის შეცვლა' : 'პაროლის დაყენება'}</button>
        <button class="btn ${u.active ? 'danger' : 'ghost'} sm" data-utoggle="${u.id}">${u.active ? 'გათიშვა' : 'გააქტიურება'}</button>`}
      </div>
    </article>`).join('') || empty('👥', 'თანამშრომლები ჯერ არ არის.');
}
/* ---------- სარეზერვო ასლები (მხოლოდ მფლობელი; „თანამშრომლების“ გვერდის ბოლოს) ---------- */
const BK = { data: null, loading: false, err: '' };
const BK_KIND = { daily: 'დღიური', monthly: 'თვიური', manual: 'ხელით შექმნილი' };
async function loadBackups() {
  if (BK.loading) return;
  BK.loading = true;
  try { BK.data = await apiRaw('backups', 'GET'); BK.err = ''; }
  catch (e) { BK.err = e.message; }
  BK.loading = false;
  renderBackups();
}
function renderBackups() {
  const box = $('#backup-box');
  if (!BK.data) { box.innerHTML = BK.err ? failed('backups', () => { BK.err = ''; renderBackups(); loadBackups(); }, BK.err) : loading; return; }
  const s = BK.data.status, items = BK.data.items;
  const head = !s ? '<p class="bk-st">ასლი ჯერ არ შექმნილა. პირველი დღეს გაკეთდება.</p>'
    : s.ok ? `<p class="bk-st ok">ბოლო ასლი: ${esc(fmtWhen(s.at))} · ${esc(String(s.rows))} ჩანაწერი · ${esc(fmtSize(s.size))}</p>`
    : `<p class="bk-st err">ბოლო ასლი ვერ შეიქმნა (${esc(fmtWhen(s.at))}): ${esc(s.error || '')}</p>`;
  box.innerHTML = `<article class="card bk">${head}
    ${items.length ? `<ul class="bk-list">${items.slice(0, 8).map(i => `<li>
      <span class="bk-n">${esc(BK_KIND[i.kind] || i.kind)}<small>${esc(fmtWhen(i.at))} · ${esc(fmtSize(i.size))}</small></span>
      <button type="button" class="btn ghost sm" data-bk="${esc(i.key)}"><svg class="ic"><use href="#i-download"/></svg>ჩამოტვირთვა</button></li>`).join('')}</ul>
      ${items.length > 8 ? `<p class="bk-more">კიდევ ${items.length - 8} ძველი ასლი ინახება.</p>` : ''}` : ''}
    <div class="card-a"><button class="btn ghost sm" id="btn-backup-now">ასლის ახლავე შექმნა</button></div></article>`;
}
$('#backup-box').addEventListener('click', async e => {
  const i = BK.data?.items.find(x => x.key === e.target.closest('[data-bk]')?.dataset.bk);
  if (i) { const url = `/api/backups/file?key=${encodeURIComponent(i.key)}`; saveFile({ name: 'flowtracker-' + i.key.split('/').slice(1).join('-'), type: 'application/gzip', size: i.size, url, dl: url }); return; }
  const btn = e.target.closest('#btn-backup-now');
  if (!btn || btn.disabled) return;
  btn.disabled = true; btn.textContent = 'იქმნება…';
  try { BK.data = await api('backups', { method: 'POST' }); toast('ასლი შეიქმნა.'); }
  catch (err) { toast(err.message); loadBackups(); }
  renderBackups();
});

const staffById = id => STAFF.users?.find(u => sameId(u.id, id));
const upsertStaff = u => { const i = STAFF.users.findIndex(x => x.id === u.id); if (i >= 0) STAFF.users[i] = u; else STAFF.users.push(u); };
let editingUser = null;
function openUserDialog(u) {
  editingUser = u || null;
  $('#user-form').reset(); $('#user-err').textContent = '';
  $('#user-title').textContent = u ? 'თანამშრომლის რედაქტირება' : 'ფლორისტის დამატება';
  $('#u-pw-wrap').hidden = !!u;
  if (u) { $('#u-name').value = u.name; $('#u-login').value = u.login; }
  $('#dlg-user').showModal();
}
$('#btn-user-add').onclick = () => { if (STAFF.users) openUserDialog(null); else renderStaff(); };
// ლათინურად ჩაწერილი სახელიდან მომხმარებლის სახელი თავისით ივსება, სანამ ხელით არ შეცვლით
let loginAuto = '';
$('#u-name').addEventListener('input', () => {
  const l = $('#u-login'); if (editingUser || (l.value && l.value !== loginAuto)) return;
  l.value = loginAuto = $('#u-name').value.trim().toLowerCase().replace(/\s+/g, '.').replace(/[^a-z0-9._-]/g, '');
});
$('#user-form').addEventListener('submit', async e => {
  e.preventDefault();
  const err = $('#user-err'), btn = $('#user-save'), name = $('#u-name').value.trim(), login = $('#u-login').value.trim().toLowerCase();
  err.textContent = '';
  if (!name) { err.textContent = 'ჩაწერეთ თანამშრომლის სახელი.'; return; }
  if (!/^[a-z0-9][a-z0-9._-]{2,31}$/.test(login)) { err.textContent = 'მომხმარებლის სახელი 3–32 სიმბოლოსგან უნდა შედგებოდეს: ლათინური ასოები, ციფრები, წერტილი, ტირე ან ქვედა ტირე.'; return; }
  const body = { name, login };   // როლი: ახალი — ფლორისტი, არსებულს არ ეცვლება
  if (!editingUser) {
    body.password = $('#u-pw').value;
    if (body.password && body.password.length < 8) { err.textContent = 'პაროლი მინიმუმ 8 სიმბოლოსგან უნდა შედგებოდეს.'; return; }
  }
  setBusy(btn, true, 'შენახვა');
  try {
    const { user } = editingUser ? await api(`users/${editingUser.id}`, { method: 'PUT', body }) : await api('users', { method: 'POST', body });
    upsertStaff(user);
    if (sameId(user.id, ME.id)) { ME = { ...ME, name: user.name, login: user.login }; applyRole(); saveCache(); }
    $('#dlg-user').close(); renderStaff(true);
    toast(editingUser ? 'ცვლილებები შენახულია.' : `თანამშრომელი „${user.name}“ დაემატა.`);
  } catch (ex) { err.textContent = ex.message; }
  setBusy(btn, false, 'შენახვა');
});
let resetFor = null;
$('#reset-form').addEventListener('submit', async e => {
  e.preventDefault();
  const err = $('#reset-err'), btn = $('#reset-save'), pw = $('#r-pw').value;
  err.textContent = '';
  if (pw.length < 8) { err.textContent = 'პაროლი მინიმუმ 8 სიმბოლოსგან უნდა შედგებოდეს.'; return; }
  setBusy(btn, true, 'შენახვა');
  try {
    const { user } = await api(`users/${resetFor.id}`, { method: 'PUT', body: { password: pw } });
    upsertStaff(user); renderStaff(true);
    $('#dlg-reset').close(); toast(resetFor.hasPassword ? `„${resetFor.name}“ ახალი პაროლით შევა. ძველი სესიები დასრულდა.` : `პაროლი დაყენებულია. „${resetFor.name}“ უკვე შეძლებს შესვლას.`);
  } catch (ex) { err.textContent = ex.message; }
  setBusy(btn, false, 'შენახვა');
});
$('#staff-list').addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.uedit) { const u = staffById(b.dataset.uedit); if (u) openUserDialog(u); }
  else if (b.dataset.ureset) {
    resetFor = staffById(b.dataset.ureset); if (!resetFor) return;
    $('#reset-form').reset(); $('#reset-err').textContent = ''; $('#reset-title').textContent = `${resetFor.hasPassword ? 'პაროლის განახლება' : 'პაროლის დაყენება'}: ${resetFor.name}`;
    $('#dlg-reset').showModal();
  } else if (b.dataset.utoggle) {
    const u = staffById(b.dataset.utoggle); if (!u) return;
    const off = u.active;
    if (off && !confirm(`გაითიშოს „${u.name}“? ის ვეღარ შევა, ღია სესიები კი მაშინვე დასრულდება.`)) return;
    b.disabled = true;
    try {
      const { user } = await api(`users/${u.id}`, { method: 'PUT', body: { active: !off } });
      upsertStaff(user); renderStaff(true); toast(off ? `„${u.name}“ გაითიშა.` : `„${u.name}“ გააქტიურდა.`);
    } catch (ex) { b.disabled = false; toast(ex.message); }
  }
});

/* ---------- ჩატვირთვა ---------- */
document.body.dataset.view = 'orders';

/* ---------- ჩეკლისტები ---------- */
// უფლებებს (ვის რა ჩეკლისტი ჩანს, ვინ რას ცვლის) სერვერი ამოწმებს; აქ მხოლოდ ზედმეტი ღილაკები იმალება
const CL = { run: null, other: new Map(), log: [], busy: new Set(), proof: null, hist: { days: 7, runs: null, err: '' }, tpl: { list: null, err: '', editing: null, draft: null }, ready: false };
const WD_KA = [[1, 'ორშ'], [2, 'სამ'], [3, 'ოთხ'], [4, 'ხუთ'], [5, 'პარ'], [6, 'შაბ'], [0, 'კვი']];
const clPhotoUrl = (iid, pid) => `/api/checklists/items/${iid}/photos/${pid}`;
const tbNow = () => new Date(Date.now() + 4 * 3600e3);            // თბილისის დრო (UTC+4) UTC-ველებში
const tbToday = () => tbNow().toISOString().slice(0, 10);
const hmMin = s => { const [h, m] = String(s).split(':').map(Number); return h * 60 + m; };
const clRuns = () => (db.cl.date === tbToday() ? db.cl.runs : []);
const clRunById = id => db.cl.runs.find(r => sameId(r.id, id)) || CL.other.get(Number(id)) || null;
const clRecount = r => { r.total = r.items.length; r.done = r.items.filter(i => i.checked).length; };
const clPct = r => r.total ? Math.round(100 * r.done / r.total) : 0;
// მდგომარეობა: done — ყველაფერი მონიშნულია; late — ვადა გადაცდა (ან გასული დღე დაუსრულებელია); soon — ვადამდე ≤ 60 წთ; wait — დაწყების დრო ჯერ არ დამდგარა
function clState(r) {
  if (r.total && r.done === r.total) return { cls: 'done', text: 'შესრულებულია' };
  const today = tbToday(), n = tbNow(), now = n.getUTCHours() * 60 + n.getUTCMinutes();
  if (r.date < today) return { cls: 'late', text: 'დაუსრულებელია' };
  if (r.date > today) return { cls: 'wait', text: '' };
  if (r.due) {
    const left = hmMin(r.due) - now;
    if (left < 0) return { cls: 'late', text: `ვადა გადაცდა (${r.due})` };
    if (left <= 60) return { cls: 'soon', text: `${r.due}-მდე · ${left} წთ` };
  }
  if (r.start && now < hmMin(r.start)) return { cls: 'wait', text: `${r.start}-დან` };
  return { cls: '', text: r.due ? `${r.due}-მდე` : '' };
}
const clWindow = r => r.start && r.due ? `${r.start}–${r.due}` : r.due ? `${r.due}-მდე` : r.start ? `${r.start}-დან` : '';
const clBar = r => `<span class="cl-bar" role="progressbar" aria-valuemin="0" aria-valuemax="${r.total}" aria-valuenow="${r.done}"><i style="width:${clPct(r)}%"></i></span>`;
const clChip = r => { const s = clState(r); return s.text ? `<span class="due ${s.cls}"><svg class="ic"><use href="#${s.cls === 'done' ? 'i-check' : 'i-clock'}"/></svg>${esc(s.text)}</span>` : ''; };

// დღის ჩეკლისტები: თითო სია თითო მწკრივია და ერთი დაჭერით იხსნება. მწკრივი ამბობს, რა ვადა აქვს და რა დარჩა
function clLeft(r) {   // დარჩენილს მხოლოდ ფოტო აკლია: ეს ყველაზე ხშირად რჩება დაუსრულებელი, ამიტომ ცალკე წერია
  const left = r.items.filter(i => !i.checked), photo = left.length && left.every(i => i.photoRequired && !i.photos.length);
  return !left.length || !r.done ? '' : photo ? (left.length > 1 ? `დარჩა ${left.length} ფოტო` : 'დარჩა მხოლოდ ფოტო') : `დარჩა ${left.length}`;
}
function clLine(r) {
  const s = clState(r), left = clLeft(r);
  return `<button type="button" class="cl-line ${s.cls}" data-run="${r.id}">
    <span class="cl-dot"><svg class="ic"><use href="#i-check"/></svg></span>
    <span class="cl-lt"><b>${esc(r.name)}</b>${s.text || left ? `<small>${[s.text, left].filter(Boolean).map(esc).join(' · ')}</small>` : ''}</span>
    <span class="cl-n">${r.done}/${r.total}</span><svg class="ic chev"><use href="#i-chev-r"/></svg></button>`;
}
function renderChecklistCard() {
  const runs = clRuns(), tot = runs.reduce((s, r) => s + r.total, 0), dn = runs.reduce((s, r) => s + r.done, 0), all = tot > 0 && dn === tot;
  for (const box of [$('#cl-card'), $('#td-cl')]) {
    box.hidden = !runs.length; box.classList.toggle('done', all);
    box.innerHTML = !runs.length ? '' : `<div class="td-h"><h3>დღის ჩეკლისტები</h3><span class="cnt">${all ? 'შესრულებულია' : `${dn}/${tot}`}</span></div><div class="sale-list">${runs.map(clLine).join('')}</div>`;
  }
}
function ensureClUI() {
  if (CL.ready) return; CL.ready = true;
  $('#cl-card').addEventListener('click', e => { const b = e.target.closest('[data-run]'); if (b) openChecklist(b.dataset.run); });
  setInterval(() => { if (ME && ['tasks', 'orders'].includes(document.body.dataset.view) && !document.hidden) renderChecklistCard(); if ($('#dlg-cl').open) renderChecklist(); }, 30000);   // ვადა გადაცდა → ფერი იცვლება
}

/* --- ჩეკლისტის ფანჯარა --- */
function openChecklist(id, run) {
  if (run) CL.other.set(run.id, run);
  const r = clRunById(id); if (!r) return;
  CL.run = r.id; CL.log = [];
  renderChecklist(); $('#dlg-cl').showModal(); loadChecklistDetail();
}
async function loadChecklistDetail() {
  const id = CL.run;
  try {
    const d = await apiRaw(`checklists/runs/${id}`, 'GET');
    if (id !== CL.run) return;
    const i = db.cl.runs.findIndex(r => r.id === id);
    if (i >= 0 && db.cl.runs[i].date === d.run.date) db.cl.runs[i] = d.run; else CL.other.set(id, d.run);
    CL.log = d.log;
  } catch (e) {
    if (id !== CL.run) return;
    if (e.status === 404) { db.cl.runs = db.cl.runs.filter(r => r.id !== id); CL.other.delete(id); toast(e.message); $('#dlg-cl').close(); refreshClViews(); return; }
    toast(e.message);
  }
  renderChecklist(); renderChecklistCard();
}
function renderChecklist() {
  const r = clRunById(CL.run); if (!r) { $('#dlg-cl').close(); return; }
  const today = tbToday(), d = r.date === today ? 'დღეს' : fmtDate(r.date);
  $('#cl-title').textContent = r.name;
  $('#cl-sub').innerHTML = `<span class="cl-date">${esc(d)}</span>${clWindow(r) && (r.start || !clState(r).text) ? `<span class="cl-date">${esc(clWindow(r))}</span>` : ''}${clChip(r)}<span class="cl-n">${r.done}/${r.total}</span>`;
  const bar = $('#cl-bar'); bar.className = `cl-bar big ${clState(r).cls}`; bar.firstElementChild.style.width = clPct(r) + '%';
  bar.setAttribute('aria-valuenow', r.done); bar.setAttribute('aria-valuemax', r.total);
  const locked = !isOwner() && Math.abs((Date.parse(r.date) - Date.parse(today)) / 864e5) > 1;
  $('#cl-items').innerHTML = r.items.map(it => {
    const busy = CL.busy.has(it.id), need = it.photoRequired && !it.photos.length && !it.checked;
    const who = it.checked && it.at ? `<span class="cl-who">${avatar(it.by || '?', it.byId)}${esc(it.by || '')} · ${esc(fmtWhen(it.at))}</span>` : '';
    const ph = it.photos.length ? `<span class="cl-ph">${it.photos.map(pid => `<span class="cl-pw"><button type="button" class="pth" data-cph="${pid}" aria-label="ფოტოს გახსნა"><img loading="lazy" decoding="async" alt="" src="${clPhotoUrl(it.id, pid)}${SMALL}"></button>${locked || (it.checked && !isOwner()) ? '' : `<button type="button" class="cl-px" data-cpdel="${pid}" aria-label="ფოტოს წაშლა"><svg class="ic"><use href="#i-x"/></svg></button>`}</span>`).join('')}</span>` : '';
    return `<li class="cl-item${it.checked ? ' on' : ''}${need ? ' need' : ''}" data-id="${it.id}">
      <button type="button" class="cl-tap" data-ctoggle aria-pressed="${it.checked}"${busy || locked ? ' disabled' : ''}>
        <span class="cl-ck"><svg class="ic"><use href="#i-check"/></svg></span>
        <span class="cl-tx"><span class="cl-t">${esc(it.text)}</span>${it.photoRequired ? `<span class="cl-req${it.photos.length ? ' got' : ''}"><svg class="ic"><use href="#i-cam"/></svg>${it.photos.length ? 'ფოტო დართულია' : it.spot ? 'დღეს ამ პუნქტს ფოტო სჭირდება' : 'ფოტო სავალდებულოა'}</span>` : ''}${who}</span>
      </button>
      ${it.photoRequired || it.photos.length ? `<button type="button" class="cl-cam" data-ccam aria-label="ფოტოს დამატება"${locked || it.photos.length >= 10 ? ' hidden' : ''}><svg class="ic"><use href="#i-cam"/></svg></button>` : ''}
      ${ph}</li>`;
  }).join('') || '<li class="muted-card">პუნქტები არ არის.</li>';
  const lb = $('#cl-log-box'); lb.hidden = !isOwner() || !CL.log.length;
  $('#cl-log').innerHTML = CL.log.slice().reverse().map(l => `<li><span class="lg-${l.action}">${l.action === 'check' ? '✓' : '↩'}</span><span><b>${esc(l.by || '—')}</b> ${l.action === 'check' ? 'მონიშნა' : 'მოხსნა'}: ${esc(l.text || '')}<small>${esc(fmtWhen(l.at))}</small></span></li>`).join('');
}
function refreshClViews() {
  renderChecklistCard();
  if ($('#dlg-cl').open) renderChecklist();
}
function clLocate(iid) {
  const runs = [...db.cl.runs, ...CL.other.values()];
  for (const r of runs) { const it = r.items.find(i => i.id === iid); if (it) return { r, it }; }
  return null;
}
async function clToggle(iid, want) {
  const loc = clLocate(iid); if (!loc || CL.busy.has(iid)) return;
  const { r, it } = loc;
  if (want && it.photoRequired && !it.photos.length) { askClProof(iid, true); return; }
  const prev = { checked: it.checked, byId: it.byId, by: it.by, at: it.at };
  CL.busy.add(iid);
  Object.assign(it, { checked: want, byId: want ? ME.id : null, by: want ? ME.name : null, at: want ? new Date().toISOString() : null }); clRecount(r); refreshClViews();
  try {
    const res = await api(`checklists/items/${iid}`, { method: 'PATCH', body: { checked: want } });
    const now = clLocate(iid); if (now) { Object.assign(now.it, res.item); clRecount(now.r); }
    if (want && now && now.r.total && now.r.done === now.r.total) toast(`„${now.r.name}“ დასრულებულია.`);
    if (CL.run === r.id && $('#dlg-cl').open) loadChecklistDetail();
  } catch (e) {
    const now = clLocate(iid); if (now) { Object.assign(now.it, prev); clRecount(now.r); }
    toast(e.message);
    if (e.status === 404 || e.status === 403) { maybeSync(0); }
  } finally { CL.busy.delete(iid); refreshClViews(); }
}
async function sendClPhoto(iid, file) {
  return sendPhoto(`checklists/items/${iid}/photos`, file);
}
function askClProof(iid, thenCheck) {
  CL.proof = { iid, thenCheck };
  if (thenCheck) toast('ამ პუნქტს ფოტო სჭირდება. გადაიღეთ ან აირჩიეთ ფოტო.');
  $('#cl-photo-input').click();
}
$('#cl-photo-input').onchange = async e => {
  const files = [...e.target.files]; e.target.value = ''; const p = CL.proof; CL.proof = null;
  if (!p || !files.length) return;
  toast(files.length > 1 ? 'ფოტოები იტვირთება…' : 'ფოტო იტვირთება…');
  let n = 0;
  CL.busy.add(p.iid); refreshClViews();
  for (const f of files) {
    try { const ph = await sendClPhoto(p.iid, f); const loc = clLocate(p.iid); if (loc) loc.it.photos.push(ph.id); n++; } catch (err) { toast(err.message); }
  }
  CL.busy.delete(p.iid); refreshClViews();
  if (!n) return;
  if (p.thenCheck) await clToggle(p.iid, true); else toast(n > 1 ? 'ფოტოები დაემატა.' : 'ფოტო დაემატა.');
  if ($('#dlg-cl').open) loadChecklistDetail();
};
$('#cl-items').addEventListener('click', async e => {
  const li = e.target.closest('.cl-item'); if (!li) return;
  const iid = Number(li.dataset.id), loc = clLocate(iid); if (!loc) return;
  const ph = e.target.closest('[data-cph]');
  if (ph) { showPhoto(clPhotoUrl(iid, ph.dataset.cph), ph); return; }
  const del = e.target.closest('[data-cpdel]');
  if (del) {
    if (!confirm('წავშალოთ ფოტო?')) return;
    try { await api(`checklists/items/${iid}/photos/${del.dataset.cpdel}`, { method: 'DELETE' }); const n = clLocate(iid); if (n) n.it.photos = n.it.photos.filter(x => String(x) !== del.dataset.cpdel); refreshClViews(); }
    catch (err) { toast(err.message); loadChecklistDetail(); }
    return;
  }
  if (e.target.closest('[data-ccam]')) { askClProof(iid, false); return; }
  if (e.target.closest('[data-ctoggle]')) clToggle(iid, !loc.it.checked);
});

/* --- ისტორია (მფლობელი) --- */
const DAY_OPTS = [['7', '7 დღე'], ['14', '14 დღე'], ['30', '30 დღე']];
function openClHistory() { CL.hist.runs = null; CL.hist.err = ''; $('#clh-days').innerHTML = chipsHtml(DAY_OPTS, String(CL.hist.days)); renderClHistory(); $('#dlg-clhist').showModal(); loadClHistory(); }
$('#clh-days').addEventListener('click', e => { const b = e.target.closest('.chip'); if (!b) return; CL.hist.days = Number(b.dataset.k); $('#clh-days').innerHTML = chipsHtml(DAY_OPTS, b.dataset.k); CL.hist.runs = null; renderClHistory(); loadClHistory(); });
async function loadClHistory() {
  const days = CL.hist.days;
  try { const d = await apiRaw(`checklists/history?days=${days}`, 'GET'); if (days !== CL.hist.days) return; CL.hist.runs = d.runs; CL.hist.err = ''; }
  catch (e) { if (days !== CL.hist.days) return; CL.hist.err = e.message; }
  renderClHistory();
}
const dayTitle = d => { const t = tbToday(); return d === t ? 'დღეს' : d === new Date(Date.parse(t + 'T00:00:00Z') - 864e5).toISOString().slice(0, 10) ? 'გუშინ' : fmtDate(d); };
function renderClHistory() {
  const box = $('#clh-list'), rs = CL.hist.runs;
  if (!rs) { box.innerHTML = CL.hist.err ? failed('clhist', () => { CL.hist.err = ''; renderClHistory(); loadClHistory(); }, CL.hist.err) : loading; return; }
  if (!rs.length) { box.innerHTML = empty('✅', 'ამ პერიოდში ჩეკლისტები ჯერ არ არის.'); return; }
  const by = new Map(); for (const r of rs) (by.get(r.date) || by.set(r.date, []).get(r.date)).push(r);
  box.innerHTML = [...by].map(([d, list]) => `<div class="od-sec">${esc(dayTitle(d))}</div><div class="clh-day">${list.map(r => {
    const st = clState({ ...r, start: null, total: r.total, done: r.done });
    return `<button type="button" class="cl-row ${st.cls}" data-hrun="${r.id}"><span class="cl-top"><b>${esc(r.name)}</b><span class="cl-n">${r.done}/${r.total}</span><svg class="ic chev"><use href="#i-chev-r"/></svg></span>${clBar(r)}<span class="cl-meta">${st.cls === 'done' ? `<span class="due done"><svg class="ic"><use href="#i-check"/></svg>${r.lastAt ? 'დაასრულა ' + esc(fmtWhen(r.lastAt)) : 'შესრულებულია'}</span>` : st.cls === 'late' ? `<span class="due late"><svg class="ic"><use href="#i-clock"/></svg>${esc(st.text)}</span>` : `<span class="due">${r.lastAt ? 'ბოლოს: ' + esc(fmtWhen(r.lastAt)) : 'ჯერ არ დაწყებულა'}</span>`}</span></button>`;
  }).join('')}</div>`).join('');
}
$('#clh-list').addEventListener('click', async e => {
  const b = e.target.closest('[data-hrun]'); if (!b) return;
  try { const d = await apiRaw(`checklists/runs/${b.dataset.hrun}`, 'GET'); CL.other.set(d.run.id, d.run); $('#dlg-clhist').close(); openChecklist(d.run.id); }
  catch (err) { toast(err.message); }
});

/* --- შაბლონები (მფლობელი) --- */
const wdText = ws => ws.length === 7 ? 'ყოველდღე' : WD_KA.filter(([n]) => ws.includes(n)).map(([, t]) => t).join(', ');
async function openClTemplates() { CL.tpl.list = null; CL.tpl.err = ''; renderClTemplates(); $('#dlg-cltpl').showModal(); await loadClTemplates(); }
async function loadClTemplates() {
  try { CL.tpl.list = (await apiRaw('checklists/templates', 'GET')).templates; CL.tpl.err = ''; } catch (e) { CL.tpl.err = e.message; if (CL.tpl.list) toast(e.message); }
  renderClTemplates();
}
function renderClTemplates() {
  const box = $('#clt-list'), l = CL.tpl.list;
  if (!l) { box.innerHTML = CL.tpl.err ? failed('cltpl', () => { CL.tpl.err = ''; renderClTemplates(); loadClTemplates(); }, CL.tpl.err) : loading; return; }
  box.innerHTML = l.map(t => `<article class="card cl-tpl${t.active ? '' : ' off'}" data-id="${t.id}">
    <div class="card-h"><div class="num">${esc(t.name)}</div>${t.active ? '' : '<span class="badge off">გამორთულია</span>'}</div>
    <div class="meta"><span>${esc(wdText(t.weekdays))}</span>${t.start || t.due ? `<span><svg class="ic"><use href="#i-clock"/></svg>${esc(clWindow({ start: t.start, due: t.due }))}</span>` : ''}<span>${t.items.length} პუნქტი</span>${t.items.some(i => i.photoRequired) ? '<span><svg class="ic"><use href="#i-cam"/></svg>ფოტოთი</span>' : ''}</div>
    <div class="card-a"><button class="btn ghost sm" data-tedit="${t.id}"><svg class="ic"><use href="#i-edit"/></svg>რედაქტირება</button><button class="btn danger sm" data-tdel="${t.id}"><svg class="ic"><use href="#i-trash"/></svg>წაშლა</button></div>
  </article>`).join('') || empty('📋', 'შაბლონი ჯერ არ არის.');
}
$('#clt-new').onclick = () => openTplEditor(null);
$('#clt-list').addEventListener('click', async e => {
  const ed = e.target.closest('[data-tedit]'); if (ed) { openTplEditor(CL.tpl.list.find(t => sameId(t.id, ed.dataset.tedit))); return; }
  const dl = e.target.closest('[data-tdel]'); if (!dl) return;
  const t = CL.tpl.list.find(x => sameId(x.id, dl.dataset.tdel)); if (!t) return;
  if (!confirm(`წავშალოთ შაბლონი „${t.name}“? ძველი ჩეკლისტები ისტორიაში შენარჩუნდება, დღევანდელი ცარიელი ჩეკლისტი კი გაქრება.`)) return;
  try { await api(`checklists/templates/${t.id}`, { method: 'DELETE' }); CL.tpl.list = CL.tpl.list.filter(x => x.id !== t.id); renderClTemplates(); toast('შაბლონი წაიშალა.'); maybeSync(0); }
  catch (err) { toast(err.message); loadClTemplates(); }
});
function tplItemRows() {
  const d = CL.tpl.draft;
  $('#clte-items').innerHTML = d.items.map((it, i) => `<li class="cte-row" data-i="${i}">
    <input type="text" maxlength="120" value="${esc(it.text)}" placeholder="პუნქტი…" aria-label="პუნქტი ${i + 1}">
    <button type="button" class="icon-btn lg cte-ph${it.photoRequired ? ' on' : ''}" data-cte="ph" aria-pressed="${!!it.photoRequired}" aria-label="ფოტო სავალდებულოა" title="ფოტო სავალდებულოა"><svg class="ic"><use href="#i-cam"/></svg></button>
    <button type="button" class="icon-btn lg" data-cte="up" aria-label="ზემოთ"${i === 0 ? ' disabled' : ''}><svg class="ic" style="transform:rotate(90deg)"><use href="#i-chev-l"/></svg></button>
    <button type="button" class="icon-btn lg" data-cte="down" aria-label="ქვემოთ"${i === d.items.length - 1 ? ' disabled' : ''}><svg class="ic" style="transform:rotate(-90deg)"><use href="#i-chev-l"/></svg></button>
    <button type="button" class="icon-btn lg" data-cte="del" aria-label="წაშლა"><svg class="ic"><use href="#i-trash"/></svg></button></li>`).join('');
}
function openTplEditor(t) {
  CL.tpl.editing = t ? t.id : null;
  CL.tpl.draft = t ? { items: t.items.map(i => ({ ...i })) } : { items: [{ text: '', photoRequired: false }] };
  $('#clte-title').textContent = t ? 'შაბლონის რედაქტირება' : 'ახალი შაბლონი';
  $('#clte-name').value = t?.name || '';
  const days = t ? t.weekdays : [0, 1, 2, 3, 4, 5, 6];
  $('#clte-days').innerHTML = WD_KA.map(([n, tx]) => `<button type="button" class="wd${days.includes(n) ? ' on' : ''}" data-wd="${n}" aria-pressed="${days.includes(n)}">${tx}</button>`).join('');
  $('#clte-start').value = t?.start || ''; $('#clte-due').value = t?.due || '';
  $('#clte-active').checked = t ? t.active : true; $('#clte-err').textContent = '';
  tplItemRows(); $('#dlg-cltedit').showModal();
}
$('#clte-days').addEventListener('click', e => { const b = e.target.closest('[data-wd]'); if (!b) return; const on = !b.classList.contains('on'); b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
const syncDraft = () => { $$('#clte-items .cte-row').forEach((li, i) => { CL.tpl.draft.items[i].text = $('input', li).value; }); };
$('#clte-add').onclick = () => { syncDraft(); CL.tpl.draft.items.push({ text: '', photoRequired: false }); tplItemRows(); const ins = $$('#clte-items input'); ins[ins.length - 1]?.focus(); };
$('#clte-items').addEventListener('click', e => {
  const b = e.target.closest('[data-cte]'); if (!b) return;
  syncDraft(); const items = CL.tpl.draft.items, i = Number(b.closest('.cte-row').dataset.i), k = b.dataset.cte;
  if (k === 'ph') items[i].photoRequired = !items[i].photoRequired;
  else if (k === 'del') { items.splice(i, 1); if (!items.length) items.push({ text: '', photoRequired: false }); }
  else { const j = k === 'up' ? i - 1 : i + 1; if (j < 0 || j >= items.length) return; [items[i], items[j]] = [items[j], items[i]]; }
  tplItemRows();
});
$('#clt-form').addEventListener('submit', async e => {
  e.preventDefault();
  syncDraft();
  const err = $('#clte-err'), btn = $('#clte-save'); err.textContent = '';
  const name = $('#clte-name').value.trim(), weekdays = $$('#clte-days .wd.on').map(b => Number(b.dataset.wd));
  const start = $('#clte-start').value || null, due = $('#clte-due').value || null;
  const items = CL.tpl.draft.items.map(i => ({ text: i.text.trim(), photoRequired: !!i.photoRequired })).filter(i => i.text);
  if (!name) { err.textContent = 'ჩაწერეთ ჩეკლისტის სახელი.'; return; }
  if (!weekdays.length) { err.textContent = 'აირჩიეთ ერთი დღე მაინც.'; return; }
  if (start && due && start >= due) { err.textContent = 'დაწყების დრო ვადაზე ადრე უნდა იყოს.'; return; }
  if (!items.length) { err.textContent = 'დაამატეთ მინიმუმ ერთი პუნქტი.'; return; }
  const body = { name, weekdays, startTime: start, dueTime: due, active: $('#clte-active').checked, items };
  setBusy(btn, true, 'შენახვა');
  try {
    const id = CL.tpl.editing;
    const { template } = await api(id ? `checklists/templates/${id}` : 'checklists/templates', { method: id ? 'PUT' : 'POST', body });
    const l = CL.tpl.list || []; CL.tpl.list = id ? l.map(t => t.id === template.id ? template : t) : [...l, template];
    $('#dlg-cltedit').close(); renderClTemplates(); toast('შაბლონი შენახულია.'); maybeSync(0);
  } catch (ex) { err.textContent = ex.message; }
  finally { setBusy(btn, false, 'შენახვა'); }
});
$$('#dlg-more [data-act]').forEach(b => b.addEventListener('click', () => { $('#dlg-more').close(); b.dataset.act === 'cl-hist' ? openClHistory() : openClTemplates(); }));

/* ---------- ფლორისტების ქულები ----------
   ითვლის სერვერი (functions/_lib/points.js); აქ მხოლოდ ჩვენებაა. ფლორისტს მხოლოდ საკუთარი მონაცემები მოსდის.
   db.points — { start, trialEnd, payFrom, prices } ან null, სანამ Boss არ ჩართავს (მოდის bootstrap-ით). */
const PT = { data: null, month: null, at: 0, busy: false, open: new Set(), item: null, more: new Set() };
const M_STEM = ['იანვრ', 'თებერვლ', 'მარტ', 'აპრილ', 'მაის', 'ივნის', 'ივლის', 'აგვისტო', 'სექტემბრ', 'ოქტომბრ', 'ნოემბრ', 'დეკემბრ'];
const ptCase = (d, a, b) => { const s = M_STEM[Number(d.slice(5, 7)) - 1]; return `${Number(d.slice(8))} ${s}${s.endsWith('ო') ? b : a}`; };
const ptFrom = d => ptCase(d, 'იდან', 'დან'), ptTill = d => `${ptCase(d, 'ის', 'ს')} ჩათვლით`;
const ptPhoto = id => `/api/points/photos/${id}`;
const ptLari = t => money(t / 100), ptHm = iso => { const d = new Date(Date.parse(iso) + 4 * 3600e3); return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`; };
const ptDay = d => d === tbToday() ? 'დღეს' : d === ptAdd(tbToday(), -1) ? 'გუშინ' : fmtDay(d);
const ptN = (n, w = 'ქულა') => `${n} ${w}`;
const ptPrice = t => t % 100 ? `${t} თეთრი` : `${t / 100} ლარი`;
const ptOn = () => !!db.points && tbToday() >= db.points.start;
// რამე შეიცვალა, რაც ქულას ცვლის: შემდეგი ჩვენებისას თავიდან იკითხება
function ptTouch(path) {
  if (!/^(checklists|tasks|shifts|points)\b/.test(path)) return;
  PT.at = 0; if (booted && ['orders', 'points'].includes(document.body.dataset.view)) ptLoad();
}
async function ptLoad(maxAge = 0) {
  if (!ME || PT.busy || (PT.data && Date.now() - PT.at < maxAge) || !canSee('points')) return;
  PT.busy = true; const m = PT.month; PT.at = Date.now();
  try {
    const d = await apiRaw(`points${m ? `?month=${m}` : ''}`, 'GET');
    if (m === PT.month) { PT.data = d; PT.err = ''; }
  } catch (e) { PT.err = e.message; }
  PT.busy = false;
  if (m !== PT.month || !PT.at) { ptLoad(); return; }   // შუალედში სხვა თვე აირჩიეს ან რამე მონიშნეს
  ptPaint();
}
function ptPaint() { if (document.body.dataset.view === 'points') renderPoints(); else if (document.body.dataset.view === 'orders') ptHome(); }

// მთავარი ეკრანის ხაზი ფლორისტისთვის
const ptToday = () => { const d = PT.data; return d?.on && d.month === tbToday().slice(0, 7) ? d.users[0]?.days.find(x => x.date === tbToday()) || null : null; };
function ptHome() {
  const b = $('#home-points'); b.hidden = isOwner() || !db.points; if (b.hidden) return;
  if (!ptOn()) { b.innerHTML = `<b>ქულების დათვლა ${ptFrom(db.points.start)} იწყება</b><svg class="ic chev"><use href="#i-chev-r"/></svg>`; return; }
  const t = ptToday(), extra = t ? t.total - t.base : 0, off = PT.data?.month === tbToday().slice(0, 7) && !t?.shift;
  b.innerHTML = `<b>ჩემი ქულები</b><span class="cl-n">${off ? (extra ? `+${extra}` : 'დღეს ცვლა არ წერია') : PT.data ? `დღეს ${t ? t.base : 0}/${PT.data.rules.day}${extra ? ` +${extra}` : ''}` : ''}</span><svg class="ic chev"><use href="#i-chev-r"/></svg>`;
  if (!PT.month) ptLoad(60000);
}
$('#home-points').onclick = () => show('points');

/* --- მწკრივი: ერთი საქმე და მისი ქულა --- */
const PT_IC = { list: 'i-check', photo: 'i-cam', task: 'i-task' };
function ptNote(x, day) {
  const due = x.due ? (toDateInput(new Date(x.due)) === day.date ? ptHm(x.due) : fmtWhen(x.due)) : '';
  if (x.state === 'void') return `Boss-მა მოხსნა: ${esc(x.reason)}`;
  if (x.state === 'ok' && x.kind === 'photo') return ptHm(x.at);
  if (x.state === 'ok') return `${ptHm(x.at)}, ვადა ${due}`;
  if (x.state === 'late') return `დაგვიანდა: ${toDateInput(new Date(x.at)) === day.date ? ptHm(x.at) : fmtWhen(x.at)}, ვადა ${due}`;
  if (x.state === 'open') return `ვადა ${due}`;
  if (x.state === 'overdue') return `ვადა გადაცდა (${due}), ახლა ${PT.data.rules.late} ქულაა`;
  if (x.state === 'missed') return 'არ დასრულებულა';
  if (x.state === 'boss') return 'Boss-მა მონიშნა';
  if (x.state === 'extra') return `დღეში ${PT.data.rules.photos} ფოტო ითვლება`;
  return day.waiting ? 'ცვლა Boss-ის თანხმობას ელოდება' : 'ამ დღეს ცვლა არ წერია';
}
function ptRow(x, day, uid) {
  const got = x.pts > 0, wait = x.state === 'open' || x.state === 'overdue';
  const val = got ? `+${x.pts}` : wait ? `+${x.state === 'overdue' ? PT.data.rules.late : x.max}` : x.state === 'void' ? `<s>+${x.lost}</s> 0` : '0';
  return `<button type="button" class="pt-row${got ? ' on' : ''}${x.state === 'void' ? ' void' : ''}${x.state === 'late' || x.state === 'overdue' || x.state === 'missed' ? ' late' : ''}" data-pt="${x.kind}:${x.ref}" data-uid="${uid}" data-d="${day.date}">
    <span class="pt-ic"><svg class="ic"><use href="#${x.state === 'void' ? 'i-x' : PT_IC[x.kind]}"/></svg></span>
    <span class="pt-tx"><b>${esc(x.kind === 'photo' ? x.title : x.kind === 'list' ? `ჩეკლისტი „${x.title}“` : x.title)}</b><small>${ptNote(x, day)}</small></span><span class="pt-v">${val}</span></button>`;
}
const ptBar = (v, max) => `<span class="cl-bar" aria-hidden="true"><i style="width:${Math.min(100, 100 * v / max)}%"></i></span>`;
const ptSplit = t => `<p class="pt-split"><span>ჩეკლისტი <b>${t.lists}</b></span><span>ფოტო <b>${t.photos}</b></span><span>დავალება <b>${t.tasks}</b></span></p>`;
function ptDays(u, skipToday) {
  const d = PT.data, days = u.days.filter(x => x.items.length && !(skipToday && x.date === d.today)), all = PT.more.has(u.id), list = all ? days : days.slice(0, isOwner() ? 3 : 7);
  return list.map(x => { const k = `${u.id}:${x.date}`; return `<details class="pt-day" data-k="${k}"${PT.open.has(k) ? ' open' : ''}><summary><span>${esc(ptDay(x.date))}${x.trial && d.today >= d.payFrom ? '<small>მოსინჯვა</small>' : ''}</span><b>${x.total}</b><svg class="ic chev"><use href="#i-chev-r"/></svg></summary>${x.items.map(i => ptRow(i, x, u.id)).join('')}</details>`; }).join('')
    + (days.length > list.length ? `<button type="button" class="link" data-ptmore="${u.id}">კიდევ ${days.length - list.length} დღე</button>` : '');
}
function ptRules(d) {
  const r = d.rules;
  return `<details class="card more-f"><summary><span><b>წესები</b></span><svg class="ic chev"><use href="#i-chev-r"/></svg></summary><ul class="pt-rules">
    <li><b>ჩეკლისტი, ${r.lists} ქულა.</b> ცვლის ყველა სია ვადაში უნდა დასრულდეს. ორი სიიდან თითო ${r.lists / 2} ქულაა, დაგვიანებული კი ${r.late}. ქულას ყველა იღებს, ვინც ამ დროს ცვლაშია. ყოველ სიაში ერთი პუნქტი, დღის მიხედვით სხვადასხვა, ფოტოს ითხოვს.</li>
    <li><b>თაიგულის ფოტო, ${r.photo} ქულა.</b> დღეში ${r.photos} ითვლება. ერთი ფოტო მეორედ არ მიიღება.</li>
    <li><b>Boss-ის დავალება, ${r.task} ქულა.</b> ვადაში შესრულებული. დაგვიანებით ${r.late}. საკუთარი თავისთვის მიცემული დავალება არ ითვლება.</li>
    <li><b>არ ითვლება:</b> გაყიდვა, ჩამოწერა და ჩატი. ჩამოწერა ქულას არც აკლებს.</li>
    <li><b>ცვლა:</b> დღის დასრულების შემდეგ ჩაწერილ ან შეცვლილ ცვლაში ქულა Boss-ის თანხმობის მერე ითვლება. დასვენების დღე არაფერს აკლებს.</li>
    <li><b>მოხსნა:</b> Boss-ს ქულის მოხსნა ${r.voidDays} დღის განმავლობაში შეუძლია და მიზეზს წერს.</li>
    <li><b>თანხა:</b> ერთი ქულა ${ptPrice(d.price)}ა და ${ptFrom(d.payFrom)} ითვლება. მანამდე მოსინჯვაა.</li></ul></details>`;
}
function ptNav(d) {
  if (d.months.length < 2) return '';
  const i = d.months.indexOf(d.month), [y, m] = d.month.split('-');
  return `<div class="sh-nav"><button type="button" class="icon-btn lg" data-ptm="${d.months[i - 1] || ''}" aria-label="წინა თვე"${i > 0 ? '' : ' disabled'}><svg class="ic"><use href="#i-chev-l"/></svg></button><div class="sh-nav-mid"><b>${MONTHS[m - 1]} ${y}</b></div><button type="button" class="icon-btn lg" data-ptm="${d.months[i + 1] || ''}" aria-label="შემდეგი თვე"${i < d.months.length - 1 ? '' : ' disabled'}><svg class="ic"><use href="#i-chev-r"/></svg></button></div>`;
}
// მოსინჯვის დღეები თანხაში არ შედის. თვე, რომელშიც ორივეა, თანხიან ქულებს აჩვენებს, მოსინჯვას კი ცალკე ხაზად
function ptSum(d, us) {
  const add = k => us.reduce((a, u) => a + u[k].points, 0), trial = add('trial'), paid = add('paid'), amount = us.reduce((a, u) => a + u.amount, 0), only = d.today < d.payFrom;
  const label = d.closed ? 'დამტკიცებულია' : only ? `მოსინჯვა ${ptTill(d.trialEnd)}` : MONTHS[d.month.slice(5) - 1];
  return `<div class="pt-sum"><small>${label}${us.length > 1 ? ', ყველა ერთად' : ''}</small><div><b>${ptN(only ? trial : paid)}</b>${only ? '' : `<i>${ptLari(amount)}</i>`}</div>${only ? `<p>თანხა ${ptFrom(d.payFrom)} ითვლება, ნულიდან.</p>` : trial ? `<p>მოსინჯვისას ${ptN(trial)} დაგროვდა, თანხაში არ შედის.</p>` : ''}</div>`;
}
function renderPoints() {
  const box = $('#pt'), d = PT.data;
  if (!d) { box.innerHTML = PT.err ? `<p class="muted-card">${esc(PT.err)}</p><button type="button" class="btn ghost full" data-ptretry>თავიდან ცდა</button>` : empty('⏳', 'იტვირთება…'); return; }
  if (isOwner() && box.contains(document.activeElement) && document.activeElement.matches('input')) return;   // ახლა ივსება
  if (!d.on) { box.innerHTML = isOwner() ? ptSetup() : ''; if (!isOwner()) show('orders'); return; }
  const before = d.today < d.start;
  box.innerHTML = ptNav(d) + (before ? `<div class="pt-sum"><small>ჯერ არ დაწყებულა</small><div><b>${ptFrom(d.start)}</b></div><p>პირველი ორი კვირა მოსინჯვაა. თანხა ${ptFrom(d.payFrom)} ითვლება.</p></div>${isOwner() ? ptNoShift(d.start, 'ქულა მხოლოდ იმ დღეს ითვლება, როცა ფლორისტს ცვლა უწერია. ცვლები დაწყებამდე ჩაწერეთ.') : ''}` : isOwner() ? ptBoss(d) : ptMine(d)) + (isOwner() ? ptSettings(d) : '') + ptRules(d);
}
function ptMine(d) {
  const u = d.users[0]; if (!u) return '';
  const t = d.month === d.today.slice(0, 7) ? u.days.find(x => x.date === d.today) || { date: d.today, items: [], base: 0, shift: null } : null;
  let now = '';
  if (t) {
    const live = t.items.filter(x => x.kind === 'photo' && x.state !== 'void').length, core = t.items.filter(x => x.kind !== 'task'), tasks = t.items.filter(x => x.kind === 'task');
    const slots = t.shift && !t.waiting ? Array.from({ length: Math.max(0, d.rules.photos - live) }, () => `<button type="button" class="pt-row" data-ptadd><span class="pt-ic"><svg class="ic"><use href="#i-cam"/></svg></span><span class="pt-tx"><b>თაიგულის ფოტო</b><small>გადაუღეთ გაგზავნამდე</small></span><span class="pt-v">+${d.rules.photo}</span></button>`).join('') : '';
    now = `<section class="card pt-card"><div class="td-h"><h3>დღეს</h3>${t.shift ? `<span class="cnt">${t.base}/${d.rules.day}</span>` : ''}</div>
      ${t.shift ? ptBar(t.base, d.rules.day) : `<p class="hint">დღეს ცვლა არ გიწერიათ, ამიტომ ჩეკლისტი და ფოტო არ ითვლება. <button type="button" class="link" data-ptshift>ცვლის ჩაწერა</button></p>`}
      ${core.map(x => ptRow(x, t, u.id)).join('')}${slots}</section>${tasks.length ? `<section class="card pt-card"><div class="td-h"><h3>Boss-ის დავალებები</h3></div>${tasks.map(x => ptRow(x, t, u.id)).join('')}</section>` : ''}`;
  }
  const days = ptDays(u, true);
  return ptSum(d, d.users) + now + (days ? `<section class="card pt-card"><div class="td-h"><h3>${t ? 'წინა დღეები' : 'დღეები'}</h3></div>${days}</section>` : '');
}
const ptNoShift = (day, text) => `<section class="card pt-card"><p class="hint">${text}</p><button type="button" class="btn ghost full" data-ptshift="${day}">ცვლების ჩაწერა</button></section>`;
function ptBoss(d) {
  const recent = d.users.flatMap(u => u.days.flatMap(x => x.items.filter(i => i.kind === 'photo').map(i => ({ i, u, x })))).filter(p => (Date.parse(d.today) - Date.parse(p.x.date)) / 864e5 <= d.rules.voidDays).sort((a, b) => b.i.at.localeCompare(a.i.at));
  const key = d.today < d.payFrom ? 'trial' : 'paid', max = Math.max(1, ...d.users.map(u => u[key].points));
  const nobody = d.month === d.today.slice(0, 7) && !d.users.some(u => u.days.some(x => x.date === d.today && x.shift));
  return ptSum(d, d.users) + (nobody ? ptNoShift(d.today, 'დღეს ფლორისტებს ცვლა არ უწერიათ. თუ ვინმე მუშაობს, ცვლა ჩაუწერეთ, თორემ ჩეკლისტის და ფოტოს ქულა არ ჩაითვლება.') : '')
    + (d.pending.length && !d.closed ? `<section class="card pt-card"><div class="td-h"><h3>დაგვიანებით ჩაწერილი ცვლა</h3><span class="cnt">${d.pending.length}</span></div><p class="hint">დღის დასრულების შემდეგ ჩაიწერა ან შეიცვალა. თუ სწორია, დაადასტურეთ და ქულები ჩაითვლება. თუ არა, შეცვალეთ ცვლებში.</p>${d.pending.map(p => `<div class="pt-pend"><span><b>${esc(p.name)}</b><small>${esc(ptDay(p.date))}, ${p.start}–${p.end}</small></span><button type="button" class="btn primary sm" data-ptok="${p.id}" data-uid="${p.userId}" data-d="${p.date}">დადასტურება</button></div>`).join('')}</section>` : '')
    + d.users.map(u => `<section class="card pt-card"><div class="pt-user">${avatar(u.name, u.id)}<b>${esc(u.name)}</b><span>${ptN(u[key].points)}${key === 'paid' ? ` · ${ptLari(u.amount)}` : ''}</span></div>${ptBar(u[key].points, max)}${ptSplit(u[key])}${ptDays(u) || '<p class="hint">ქულა ჯერ არ არის.</p>'}</section>`).join('')
    + (recent.length ? `<section class="card pt-card"><div class="td-h"><h3>თაიგულის ფოტოები</h3><span class="cnt">${recent.length}</span></div><div class="pt-pics">${recent.map(({ i, u, x }) => `<button type="button" class="pt-pic${i.state === 'void' ? ' void' : ''}" data-pt="photo:${i.ref}" data-uid="${u.id}" data-d="${x.date}"><span class="pth"><img loading="lazy" decoding="async" alt="" src="${ptPhoto(i.ref)}${SMALL}"></span><b>${esc(i.title)}</b><small>${esc(u.name)}, ${x.date === d.today ? '' : `${esc(ptDay(x.date))}, `}${ptHm(i.at)}</small></button>`).join('')}</div></section>` : '')
    + (d.closed ? `<section class="card pt-card"><p class="hint">თვე დამტკიცებულია ${fmtWhen(d.closed.at)}. ფლორისტებმა შეტყობინება მიიღეს. თანხას თქვენ გადასცემთ, აპი მხოლოდ ჯამს აჩვენებს.</p><button type="button" class="btn ghost full" data-ptreopen>დამტკიცების გაუქმება</button></section>`
      : d.canClose ? `<section class="card pt-card"><div class="td-h"><h3>თვის დასრულება</h3></div><p class="hint">დამტკიცების შემდეგ ჯამი აღარ შეიცვლება და ფლორისტებს შეტყობინება მიუვათ. თანხას თქვენ გადასცემთ.</p><button type="button" class="btn primary full" data-ptclose>${ptLari(d.users.reduce((a, u) => a + u.amount, 0))}: ვამტკიცებ</button></section>` : '');
}
const ptMin = d => new Date(Date.parse(tbToday() + 'T00:00:00Z') + d * 864e5).toISOString().slice(0, 10);
const ptPlan = s => `მოსინჯვა ${ptTill(ptAdd(s, 13))}, თანხა ${ptFrom(ptAdd(s, 14))}.`;
const ptAdd = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
function ptSetup() {
  const s = ptMin(1) < '2027-01-04' ? '2027-01-04' : ptMin(1);
  return `<form class="card pt-card" id="pt-start"><div class="td-h"><h3>ქულების ჩართვა</h3></div><p class="hint">დაწყებამდე გასული დღეები არ ითვლება. პირველი ორი კვირა მოსინჯვაა: ქულები ჩანს, თანხად კი არ იქცევა და მერე ნულიდან იწყება.</p>
    <label>პირველი დღე<input type="date" id="pt-date" value="${s}" min="${ptMin(0)}" max="${ptMin(90)}" required></label><label>ერთი ქულის ფასი, თეთრი<input type="number" id="pt-tetri" value="50" min="1" max="1000" inputmode="numeric" required></label>
    <p class="hint" id="pt-plan">${ptPlan(s)}</p><button type="submit" class="btn primary full">ჩართვა</button></form>${ptNoShift(s, 'ქულა მხოლოდ იმ დღეს ითვლება, როცა ფლორისტს ცვლა უწერია. ცვლები წინასწარ ჩაწერეთ.')}`;
}
function ptSettings(d) {
  const next = d.prices.find(p => p.from > d.today.slice(0, 7)), free = d.today < d.payFrom, before = d.today < d.start;
  return `<details class="card more-f"><summary><span><b>ქულის ფასი</b><small>${ptPrice(d.price)}${next ? `, შემდეგი თვიდან ${ptPrice(next.tetri)}` : ''}</small></span><svg class="ic chev"><use href="#i-chev-r"/></svg></summary>
    <form id="pt-price"><label>ერთი ქულა, თეთრი<input type="number" id="pt-tetri" value="${(next?.tetri ?? d.price)}" min="1" max="1000" inputmode="numeric" required></label><p class="hint">${free ? 'თანხა ჯერ არ ითვლება, ამიტომ ახალი ფასი მაშინვე ძალაშია.' : 'ახალი ფასი მხოლოდ მომდევნო თვიდან იმოქმედებს.'}</p><button type="submit" class="btn primary full">შენახვა</button></form>
    ${before ? '<button type="button" class="btn danger full" data-ptoff>ჩართვის გაუქმება</button>' : ''}</details>`;
}
const ptSend = async (path, method, body, ok) => { try { await api('points/' + path, { method, body }); toast(ok); return true; } catch (e) { toast(e.message); PT.at = 0; ptLoad(); return false; } };
const ptFind = (kind, ref, uid, date) => { const u = PT.data?.users.find(x => x.id === uid), day = u?.days.find(x => x.date === date); return { u, day, x: day?.items.find(i => i.kind === kind && i.ref === ref) }; };
$('#pt').addEventListener('toggle', e => { const k = e.target.dataset?.k; if (k) PT.open[e.target.open ? 'add' : 'delete'](k); }, true);
$('#pt').addEventListener('input', e => { if (e.target.id === 'pt-date' && e.target.value) $('#pt-plan').textContent = ptPlan(e.target.value); });
$('#pt').addEventListener('submit', async e => {
  e.preventDefault(); const f = e.target, tetri = Number($('#pt-tetri').value), btn = $('[type=submit]', f); btn.disabled = true;
  const start = f.id === 'pt-start' ? $('#pt-date').value : null; document.activeElement?.blur();
  if (await ptSend('settings', 'PUT', start ? { start, tetri } : { tetri }, start ? 'ქულები ჩაირთო. ფლორისტებს შეტყობინება მიუვათ.' : 'ფასი შენახულია.') && start) maybeSync(0);
  btn.disabled = false;
});
$('#pt').addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b) return; const s = b.dataset;
  if ('ptretry' in s) { PT.err = ''; renderPoints(); ptLoad(); }
  else if (s.ptm) { PT.month = s.ptm === tbToday().slice(0, 7) ? null : s.ptm; PT.data = null; renderPoints(); ptLoad(); }
  else if (s.ptmore) { PT.more.add(Number(s.ptmore)); renderPoints(); }
  else if ('ptadd' in s) ptAskPhoto();
  else if ('ptshift' in s) openShiftDay(s.ptshift || tbToday());
  else if (s.ptok) { b.disabled = true; await ptSend('marks', 'POST', { userId: Number(s.uid), kind: 'shift', ref: Number(s.ptok), date: s.d }, 'ცვლა დადასტურდა, ქულები ჩაითვალა.'); b.disabled = false; }
  else if ('ptclose' in s) { if (confirm('დავამტკიცოთ თვის ბონუსი?')) await ptSend('months', 'POST', { month: PT.data.month }, 'თვე დამტკიცდა.'); }
  else if ('ptreopen' in s) { if (confirm('გავაუქმოთ დამტკიცება? ჯამი ისევ ჩანაწერებიდან დაითვლება.')) await ptSend('months/' + PT.data.month, 'DELETE', undefined, 'დამტკიცება გაუქმდა.'); }
  else if ('ptoff' in s) { if (confirm('გავაუქმოთ ქულების ჩართვა?') && await ptSend('settings', 'PUT', { start: null }, 'ჩართვა გაუქმდა.')) maybeSync(0); }
  else if (s.pt) {
    const [kind, ref] = s.pt.split(':'), hit = ptFind(kind, Number(ref), Number(s.uid), s.d); if (!hit.x) return;
    if (!isOwner() && kind === 'task') { if (taskById(ref)) openTask(ref); return; }
    if (!isOwner() && kind === 'list') { if (clRunById(ref)) openChecklist(ref); return; }
    ptOpenItem(hit, kind, Number(ref));
  }
});

/* --- ერთი ჩანაწერი: ფოტო დიდად; Boss აქ ხსნის ან აბრუნებს ქულას --- */
const PT_WHY = { photo: ['თაიგული არ ჩანს', 'ფოტო მეორდება'], list: ['საქმე გაკეთებული არ იყო', 'ფოტო არ შეესაბამება', 'ამ საქმეში არ მონაწილეობდა'], task: ['ბოლომდე არ გაკეთდა'] };
function ptOpenItem({ u, day, x }, kind, ref) {
  const d = PT.data, can = isOwner() && !d.closed && x.pts > 0 && (Date.parse(d.today) - Date.parse(day.date)) / 864e5 <= d.rules.voidDays, own = !isOwner() && kind === 'photo' && day.date === d.today && x.state !== 'void';
  PT.item = { kind, ref, uid: u.id, date: day.date, markId: x.markId };
  $('#pti-title').textContent = kind === 'list' ? `ჩეკლისტი „${x.title}“` : x.title;
  $('#pti-body').innerHTML = `${kind === 'photo' ? `<img class="pt-big" alt="" src="${ptPhoto(ref)}">` : ''}
    <p class="hint">${isOwner() ? `${esc(u.name)}, ` : ''}${esc(ptDay(day.date))}. ${ptNote(x, day)}. ${x.pts ? `+${ptN(x.pts)}` : 'ქულა არ ითვლება'}.</p>
    ${isOwner() && kind !== 'photo' ? `<button type="button" class="btn ghost full" data-ptgo>${kind === 'list' ? 'ჩეკლისტის ნახვა' : 'დავალების ნახვა'}</button>` : ''}
    ${can ? `<div class="od-sec">რატომ უნდა მოიხსნას?</div><div class="pt-why">${PT_WHY[kind].map(w => `<button type="button" data-why="${w}">${w}</button>`).join('')}</div><label>მიზეზი<input id="pti-why" maxlength="200" enterkeyhint="done" placeholder="ფლორისტი ამას დაინახავს"></label><button type="button" class="btn danger full" data-ptvoid>${ptN(x.pts, 'ქულის')} მოხსნა</button>` : ''}
    ${isOwner() && x.state === 'void' && !d.closed ? '<button type="button" class="btn primary full" data-ptback>ქულის დაბრუნება</button>' : ''}
    ${own ? '<button type="button" class="btn danger full" data-ptdel>ფოტოს წაშლა</button>' : ''}`;
  $('#dlg-pti').showModal();
}
$('#pti-body').addEventListener('click', async e => {
  const b = e.target.closest('button'), i = PT.item; if (!b || !i) return; const s = b.dataset, close = () => $('#dlg-pti').close();
  if (s.why) { $('#pti-why').value = s.why; $$('#pti-body [data-why]').forEach(x => x.setAttribute('aria-pressed', String(x === b))); }
  else if ('ptgo' in s) { close(); if (i.kind === 'list') openDashChecklist(i.ref); else openDashTask(i.ref); }
  else if ('ptvoid' in s) {
    const reason = $('#pti-why').value.trim(); if (!reason) { toast('ჯერ მიზეზი აირჩიეთ ან ჩაწერეთ.'); return; }
    b.disabled = true; if (await ptSend('marks', 'POST', { userId: i.uid, kind: i.kind, ref: i.ref, date: i.date, reason }, 'ქულა მოიხსნა.')) close(); b.disabled = false;
  }
  else if ('ptback' in s) { b.disabled = true; if (await ptSend('marks/' + i.markId, 'DELETE', undefined, 'ქულა დაბრუნდა.')) close(); b.disabled = false; }
  else if ('ptdel' in s) { if (confirm('წავშალოთ ფოტო?') && await ptSend('photos/' + i.ref, 'DELETE', undefined, 'ფოტო წაიშალა.')) close(); }
});

/* --- თაიგულის ფოტო: ჯერ სახელი, მერე კამერა --- */
function ptNames() {   // სია FlowApp-იდან შეიძლება ცოტა მოგვიანებით მოვიდეს: უკვე არჩეული რჩება
  const sel = $('#ptp-name'), was = sel.value, names = [...new Set(STOCK.bouquets.map(b => b.name))].sort((a, b) => a.localeCompare(b));
  sel.innerHTML = `<option value="">${!names.length && STOCK.busy ? 'სია იტვირთება…' : 'აირჩიეთ თაიგული'}</option>${names.map(n => `<option>${esc(n)}</option>`).join('')}<option value="*">სხვა თაიგული…</option>`;
  sel.value = was; if (sel.selectedIndex < 0) sel.value = '';
  if (!names.length && !STOCK.busy) sel.value = '*';
  ptpSync();
}
async function ptAskPhoto() {   // ფანჯარა მაშინვე იხსნება, სიას არ ელოდება
  $('#ptp-name').value = ''; $('#ptp-own').value = '';
  const load = loadStock(300000); ptNames(); $('#dlg-ptp').showModal();
  await load; if ($('#dlg-ptp').open) ptNames();
}
const ptpSync = () => { $('#ptp-own-l').hidden = $('#ptp-name').value !== '*'; };
const ptpName = () => $('#ptp-name').value === '*' ? $('#ptp-own').value.trim() : $('#ptp-name').value;
$('#ptp-name').onchange = ptpSync;
$('#ptp-go').onclick = () => { if (!ptpName()) { toast('ჯერ თაიგული აირჩიეთ.'); return; } $('#ptp-input').click(); };
$('#ptp-input').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  const b = $('#ptp-go'); b.disabled = true; toast('ფოტო იტვირთება…');
  try { await sendPhoto('points/photos', f, { bouquet: ptpName() }); $('#dlg-ptp').close(); toast(`ფოტო დაემატა: +${PT.data?.rules?.photo ?? 2} ქულა.`); }
  catch (err) { toast(err.message); }
  b.disabled = false; PT.at = 0; ptLoad();
};

/* ---------- ცვლების განრიგი ---------- */
const SH = { week: null, shifts: [], presets: null, loaded: false, at: 0, busy: null, err: '', past: false, last: new Map(), who: 'all', ready: false, editing: null, preEdit: null };
const DAY_KA = ['კვირა', 'ორშაბათი', 'სამშაბათი', 'ოთხშაბათი', 'ხუთშაბათი', 'პარასკევი', 'შაბათი'];
const shWeekStart = d => { const n = new Date(d + 'T00:00:00Z').getUTCDay(); return new Date(Date.parse(d + 'T00:00:00Z') - ((n + 6) % 7) * 864e5).toISOString().slice(0, 10); };
const shShift = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const shDays = mon => Array.from({ length: 7 }, (_, i) => shShift(mon, i));
const shWd = d => new Date(d + 'T00:00:00Z').getUTCDay();
const shRange = s => `${s.start}–${s.end}`;
const shMine = s => sameId(s.userId, ME.id);
const shCanEdit = s => isOwner() || !s || shMine(s);   // ფლორისტი მხოლოდ საკუთარ ცვლას წერს და ცვლის (სერვერიც ამოწმებს)
// იკვეთება, თუ საათები იკვეთება (15:00-ზე გადაბმა გადაფარვა არ არის)
const shOverlap = (a, b) => a.userId === b.userId && a.date === b.date && a.id !== b.id && a.start < b.end && b.start < a.end;
const shHasOverlap = s => SH.shifts.some(x => shOverlap(s, x));
const shOverlapsOf = s => SH.shifts.filter(x => shOverlap(s, x));
const shVisible = () => SH.shifts.filter(s => SH.who !== 'mine' || shMine(s));

function shWeekTitle(mon) {
  const sun = shShift(mon, 6), a = new Date(mon + 'T00:00:00Z'), b = new Date(sun + 'T00:00:00Z');
  const same = a.getUTCMonth() === b.getUTCMonth();
  const left = `${a.getUTCDate()} ${same ? '' : MONTHS[a.getUTCMonth()] + ' '}`;
  return `${left}– ${b.getUTCDate()} ${MONTHS[b.getUTCMonth()]}`;
}
function ensureShiftsUI() {
  if (SH.ready) return;
  SH.ready = true;
  SH.week = shWeekStart(tbToday());
  const bind = (el, key, opts) => {
    el.innerHTML = chipsHtml(opts, SH[key]);
    el.addEventListener('click', e => { const b = e.target.closest('.chip'); if (!b) return; SH[key] = b.dataset.k; el.innerHTML = chipsHtml(opts, SH[key]); renderShifts(); });
  };
  bind($('#sh-who'), 'who', [['all', 'ყველა'], ['mine', 'ჩემი ცვლები']]);
  $('#sh-prev').onclick = () => { SH.week = shShift(SH.week, -7); loadShifts(); };
  $('#sh-next').onclick = () => { SH.week = shShift(SH.week, 7); loadShifts(); };
  $('#sh-this').onclick = () => { SH.week = shWeekStart(tbToday()); loadShifts(); };
  $('#sh-add').onclick = () => openShiftForm(null, { date: SH.week === shWeekStart(tbToday()) ? tbToday() : SH.week });
  $('#sh-repeat').onclick = openRepeatForm;
  $('#sh-copy').onclick = copyPrevWeek;
  $('#sh-presets').onclick = openPresets;
  $('#sh-grid').addEventListener('toggle', e => { if (e.target.matches('.sh-past')) SH.past = e.target.open; }, true);
  $('#sh-grid').addEventListener('click', e => {
    const chip = e.target.closest('[data-sid]'); if (chip) { openShiftForm(SH.shifts.find(s => sameId(s.id, chip.dataset.sid))); return; }
    const add = e.target.closest('[data-shadd]'); if (add) openShiftForm(null, { date: add.dataset.date });
  });
}
// კონკრეტული დღის კვირა (შეტყობინებიდან); სია თავიდან იტვირთება, რომ ახალი ცვლაც ჩანდეს
function openShiftDay(date) { ensureShiftsUI(); SH.week = shWeekStart(date); SH.loaded = false; show('shifts'); }
// არჩეული კვირა მაშინვე ჩანს, სერვერიდან კი ახლდება, რომ სხვის ჩაწერილი ცვლაც გამოჩნდეს (არაუმეტეს 15 წამში ერთხელ)
const shReady = () => SH.loaded && SH.from === SH.week;
async function loadShifts(force) {
  ensureShiftsUI();
  if (force) CAL.shifts = {};   // კალენდარიც ახალ ცვლებს აჩვენებს
  const mon = SH.week, sun = shShift(mon, 6);
  if (!shReady() && SH.busy !== mon) SH.err = '';
  renderShifts();
  if (!force && (SH.busy === mon || (shReady() && Date.now() - SH.at < 15000))) return;
  SH.busy = mon;
  try {
    const d = await apiRaw(`shifts?from=${mon}&to=${sun}`, 'GET');
    if (SH.week !== mon) return;
    SH.shifts = d.shifts; SH.presets = d.presets; SH.from = mon; SH.loaded = true; SH.at = Date.now(); SH.err = '';
    for (const s of d.shifts) if (!(SH.last.get(s.userId)?.date > s.date)) SH.last.set(s.userId, s);
    const today = tbToday();
    if (mon <= today && today <= sun) db.shifts = { date: today, today: d.shifts.filter(s => s.date === today) };
  } catch (e) { if (SH.week !== mon) return; if (!shReady()) SH.err = e.message; else if (force) toast(e.message); }
  finally { if (SH.busy === mon) SH.busy = null; }
  renderShifts();
}
function renderShifts() {
  ensureShiftsUI();
  $('#sh-week-label').textContent = shWeekTitle(SH.week);
  $('#sh-this').hidden = SH.week === shWeekStart(tbToday());
  $('#sh-copy').hidden = $('#sh-presets').hidden = !isOwner();
  if (!shReady()) { $('#sh-grid').innerHTML = SH.err ? failed('shifts', () => { SH.err = ''; loadShifts(); }, SH.err) : loading; return; }
  const mon = SH.week, days = shDays(mon), today = tbToday(), list = shVisible();
  const chipsOf = date => list.filter(s => s.date === date).map(shChip).join('');
  const add = date => `<button type="button" class="sh-add" data-shadd data-date="${date}" aria-label="ცვლის დამატება: ${esc(DAY_KA[shWd(date)])}"><svg class="ic"><use href="#i-plus"/></svg></button>`;
  const cell = date => `<div class="sh-cell${date === today ? ' today' : ''}">${chipsOf(date)}${add(date)}</div>`;
  // ფართო ეკრანი: ცხრილი; ვიწრო: დღეების სია
  const head = days.map(d => {
    const dt = new Date(d + 'T00:00:00Z');
    return `<div class="sh-h${d === today ? ' today' : ''}"><span class="sh-dn">${DAY_KA[shWd(d)].slice(0, 3)}</span><span class="sh-dd">${dt.getUTCDate()}</span></div>`;
  }).join('');
  const desk = `<div class="sh-desk">${head}${days.map(cell).join('')}</div>`;
  const card = d => {
    const dt = new Date(d + 'T00:00:00Z'), items = chipsOf(d);
    return `<section class="sh-day${d === today ? ' today' : ''}">
      <div class="sh-day-h"><b>${esc(DAY_KA[shWd(d)])}, ${dt.getUTCDate()} ${MONTHS[dt.getUTCMonth()]}</b>${d === today ? '<span class="badge you">დღეს</span>' : ''}${add(d)}</div>
      ${items ? `<div class="sh-block">${items}</div>` : ''}
    </section>`;
  };
  // ამ კვირაში დღევანდელი დღე პირველია, გასული დღეები კი ბოლოში იკეცება
  const past = mon === shWeekStart(today) ? days.filter(d => d < today) : [], n = list.filter(s => past.includes(s.date)).length;
  const mob = `<div class="sh-mob">${days.filter(d => !past.includes(d)).map(card).join('')}${past.length ? `<details class="sh-past"${SH.past ? ' open' : ''}><summary><b>გასული დღეები</b><span class="cnt">${n ? `${n} ცვლა` : ''}</span><svg class="ic chev"><use href="#i-chev-r"/></svg></summary>${past.map(card).join('')}</details>` : ''}</div>`;
  const empty = !list.length ? `<p class="muted-card">${SH.who === 'mine' ? 'ამ კვირაში თქვენი ცვლა არ არის.' : 'ამ კვირაში ცვლა ჯერ არ არის.'}</p>` : '';
  $('#sh-grid').innerHTML = empty + desk + mob;
}

const shChip = s => {
  const ov = shHasOverlap(s);
  return `<button type="button" class="sh-chip${ov ? ' ov' : ''}${shMine(s) ? ' mine' : ''}" data-sid="${s.id}" ${ov ? 'title="ეს ცვლა სხვა ცვლას ემთხვევა"' : ''}>
    ${avatar(s.name, s.userId)}<span class="sh-cn">${esc(s.name)}</span><span class="sh-ct">${esc(shRange(s))}</span>
    ${ov ? '<span class="sh-ov" aria-label="გადაფარვა">!</span>' : ''}</button>`;
};

const fillUserSel = (sel, picked) => {
  const extra = picked && !db.team.some(t => sameId(t.id, picked.userId)) ? `<option value="${picked.userId}" selected>${esc(picked.name)}</option>` : '';
  sel.innerHTML = `<option value="">თანამშრომელი…</option>${db.team.map(t => `<option value="${t.id}"${picked && sameId(t.id, picked.userId) ? ' selected' : ''}>${esc(t.name)}</option>`).join('')}${extra}`;
};
const fillPresets = (el, startEl, endEl) => {
  el.innerHTML = (SH.presets || []).map(p => `<button type="button" class="chip" data-ps="${p.start}|${p.end}">${esc(p.name)}<small>${p.start}–${p.end}</small></button>`).join('');
  el.onclick = e => {
    const b = e.target.closest('[data-ps]'); if (!b) return;
    const [a, c] = b.dataset.ps.split('|'); startEl.value = a; endEl.value = c;
    $$('.chip', el).forEach(x => x.classList.toggle('active', x === b));
    startEl.dispatchEvent(new Event('input'));
  };
};
// ახალ ცვლას იმ თანამშრომლის ბოლო ცვლის საათები უკვე უწერია; სხვა საათი ერთი დაჭერით ან ხელით იცვლება
function shFill(userId) {
  const l = SH.last.get(Number(userId)), a = $('#shf-start'), b = $('#shf-end'), auto = `${a.value}|${b.value}`;
  if (!l || (auto !== '|' && auto !== SH.auto)) return;
  a.value = l.start; b.value = l.end; SH.auto = `${l.start}|${l.end}`; shMark();
}
const shMark = () => $$('#shf-presets .chip').forEach(b => b.classList.toggle('active', b.dataset.ps === `${$('#shf-start').value}|${$('#shf-end').value}`));
function openShiftForm(s, seed = {}) {
  const can = shCanEdit(s);
  SH.editing = s ? s.id : null; SH.can = can;
  $('#shf-title').textContent = !can ? 'ცვლა' : s ? 'ცვლის რედაქტირება' : isOwner() ? 'ახალი ცვლა' : 'ჩემი ახალი ცვლა';
  fillUserSel($('#shf-user'), s || (isOwner() ? null : { userId: ME.id, name: ME.name }));
  $('#shf-user-l').hidden = can && !isOwner();   // საკუთარ ცვლაზე ფლორისტი თანამშრომელს არ ირჩევს
  $('#shf-date').value = s?.date || seed.date || tbToday();
  $('#shf-start').value = s?.start || ''; $('#shf-end').value = s?.end || '';
  $('#shf-note').value = s?.note || ''; $('#shf-err').textContent = '';
  fillPresets($('#shf-presets'), $('#shf-start'), $('#shf-end'));
  SH.auto = '|'; if (!s && !isOwner()) shFill(ME.id);
  shMark();
  $('#shf-del').hidden = !s || !can;
  $('#shf-save').hidden = $('#shf-presets').hidden = $('#shf-pre-h').hidden = !can;
  $$('#sh-form select, #sh-form input').forEach(i => { i.disabled = !can; });
  $('#shf-warn').hidden = true;
  updateShiftWarn();
  $('#dlg-shift').showModal();
}
function updateShiftWarn() {
  const box = $('#shf-warn'); if (!box) return;
  if (!SH.can) { box.hidden = true; return; }
  const userId = Number($('#shf-user').value), date = $('#shf-date').value, start = $('#shf-start').value, end = $('#shf-end').value;
  if (!userId || !date || !start || !end || start >= end) { box.hidden = true; return; }
  const draft = { id: SH.editing || 0, userId, date, start, end };
  const ov = SH.shifts.filter(x => shOverlap(draft, x) || (x.date === date && x.userId === userId && x.id !== draft.id && start < x.end && x.start < end));
  // also consider draft vs loaded; if week doesn't include date, we may miss — server still returns
  if (!ov.length) { box.hidden = true; return; }
  box.hidden = false;
  box.textContent = 'ეს ცვლა იმავე თანამშრომლის სხვა ცვლას ემთხვევა: ' + ov.map(s => `${s.name}, ${s.start}–${s.end}`).join('; ') + '. შენახვა მაინც შეიძლება.';
}
['shf-user', 'shf-date', 'shf-start', 'shf-end'].forEach(id => {
  const el = $('#' + id); if (el) el.addEventListener('input', updateShiftWarn);
});
$('#shf-user').addEventListener('change', () => { if (!SH.editing) shFill($('#shf-user').value); updateShiftWarn(); });
for (const id of ['#shf-start', '#shf-end']) $(id).addEventListener('input', shMark);
$('#sh-form').addEventListener('submit', async e => {
  e.preventDefault();
  if (!SH.can) return;
  const err = $('#shf-err'), btn = $('#shf-save'); err.textContent = '';
  const body = { userId: Number($('#shf-user').value), date: $('#shf-date').value, start: $('#shf-start').value, end: $('#shf-end').value, note: $('#shf-note').value };
  if (!body.userId) { err.textContent = 'აირჩიეთ თანამშრომელი.'; return; }
  if (!body.date) { err.textContent = 'მიუთითეთ თარიღი.'; return; }
  if (!body.start || !body.end) { err.textContent = 'მიუთითეთ დაწყების და დასრულების დრო.'; return; }
  if (body.start >= body.end) { err.textContent = 'დასრულების დრო დაწყების დროზე გვიან უნდა იყოს.'; return; }
  setBusy(btn, true, 'შენახვა');
  try {
    const id = SH.editing;
    const res = await api(id ? `shifts/${id}` : 'shifts', { method: id ? 'PUT' : 'POST', body });
    $('#dlg-shift').close();
    await loadShifts(true);
    toast(res.overlaps?.length ? 'ცვლა შენახულია. ყურადღება: სხვა ცვლას ემთხვევა.' : 'ცვლა შენახულია.');
  } catch (ex) { err.textContent = ex.message; }
  finally { setBusy(btn, false, 'შენახვა'); }
});
$('#shf-del').onclick = async () => {
  if (!SH.editing || !confirm('წავშალოთ ეს ცვლა? ამ მოქმედებას ვეღარ გააუქმებთ.')) return;
  try { await api(`shifts/${SH.editing}`, { method: 'DELETE' }); $('#dlg-shift').close(); await loadShifts(true); toast('ცვლა წაიშალა.'); }
  catch (e) { $('#shf-err').textContent = e.message; }
};

function openRepeatForm() {
  fillUserSel($('#shr-user'), isOwner() ? null : { userId: ME.id, name: ME.name });
  $('#shr-user-l').hidden = !isOwner();
  $('#shr-hint').textContent = `აირჩიეთ ${isOwner() ? 'თანამშრომელი, ' : ''}კვირის დღეები და საათები. ცვლები ამ კვირის შესაბამის დღეებზე დაემატება.`;
  // ფლორისტს გასული დღეები წინასწარ არ ენიშნება
  const today = tbToday(), pre = n => n >= 1 && n <= 5 && (isOwner() || shShift(SH.week, n - 1) >= today);
  $('#shr-days').innerHTML = WD_KA.map(([n, tx]) => `<button type="button" class="wd${pre(n) ? ' on' : ''}" data-wd="${n}" aria-pressed="${pre(n)}">${tx}</button>`).join('');
  $('#shr-start').value = ''; $('#shr-end').value = ''; $('#shr-note').value = ''; $('#shr-err').textContent = ''; $('#shr-warn').hidden = true;
  fillPresets($('#shr-presets'), $('#shr-start'), $('#shr-end'));
  $('#dlg-shrep').showModal();
}
$('#shr-days').addEventListener('click', e => { const b = e.target.closest('[data-wd]'); if (!b) return; const on = !b.classList.contains('on'); b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
$('#shr-form').addEventListener('submit', async e => {
  e.preventDefault();
  const err = $('#shr-err'), btn = $('#shr-save'), warn = $('#shr-warn'); err.textContent = ''; warn.hidden = true;
  const userId = Number($('#shr-user').value), weekdays = $$('#shr-days .wd.on').map(b => Number(b.dataset.wd));
  const start = $('#shr-start').value, end = $('#shr-end').value;
  if (!userId) { err.textContent = 'აირჩიეთ თანამშრომელი.'; return; }
  if (!weekdays.length) { err.textContent = 'აირჩიეთ ერთი დღე მაინც.'; return; }
  if (!start || !end) { err.textContent = 'მიუთითეთ დაწყების და დასრულების დრო.'; return; }
  if (start >= end) { err.textContent = 'დასრულების დრო დაწყების დროზე გვიან უნდა იყოს.'; return; }
  const mon = SH.week, sun = shShift(mon, 6);
  const dates = shDays(mon).filter(d => weekdays.includes(shWd(d)));
  const dups = dates.filter(d => SH.shifts.some(s => s.userId === userId && s.date === d && s.start === start && s.end === end));
  const ovDates = dates.filter(d => !dups.includes(d) && SH.shifts.some(s => s.userId === userId && s.date === d && start < s.end && s.start < end));
  if (ovDates.length || dups.length) {
    const bits = [];
    if (dups.length) bits.push(`${dups.length} დღეს იგივე ცვლა უკვე არის და გამოტოვდება`);
    if (ovDates.length) bits.push(`${ovDates.length} დღეს სხვა ცვლას ემთხვევა`);
    if (!warn.dataset.ok) {
      warn.hidden = false; warn.textContent = bits.join('. ') + '. დააჭირეთ „დამატებას“ კიდევ ერთხელ, თუ გსურთ გაგრძელება.';
      warn.dataset.ok = '1'; return;
    }
  }
  setBusy(btn, true, 'დამატება');
  try {
    const res = await api('shifts/repeat', { method: 'POST', body: { userId, weekdays, from: mon, to: sun, start, end, note: $('#shr-note').value } });
    $('#dlg-shrep').close(); delete warn.dataset.ok;
    await loadShifts(true);
    const n = res.created.length, sk = res.skipped.length, ov = res.overlaps.length;
    toast(n ? `დაემატა ${n} ცვლა.${sk ? ' გამოტოვდა ' + sk + '.' : ''}${ov ? ' ზოგი სხვა ცვლას ემთხვევა.' : ''}` : 'ახალი ცვლა არ დაემატა (ყველა უკვე არსებობდა).');
  } catch (ex) { err.textContent = ex.message; }
  finally { setBusy(btn, false, 'დამატება'); }
});
$('#dlg-shrep').addEventListener('close', () => { delete $('#shr-warn').dataset.ok; });

async function copyPrevWeek() {
  const mon = SH.week, prev = shShift(mon, -7);
  let preview;
  try { preview = await api('shifts/copy-week', { method: 'POST', body: { from: prev, to: mon, preview: true } }); }
  catch (e) { toast(e.message); return; }
  if (!preview.copy && !preview.skip) { toast('წინა კვირაში ცვლა არ არის.'); return; }
  const bits = [`წინა კვირის ${preview.copy} ცვლა დაემატება ამ კვირას`];
  if (preview.skip) bits.push(`${preview.skip} უკვე არსებობს და გამოტოვდება`);
  if (preview.overlaps?.length) bits.push(`${preview.overlaps.length} სხვა ცვლას ემთხვევა`);
  if (!confirm(bits.join('. ') + '. გავაგრძელოთ?')) return;
  try {
    const res = await api('shifts/copy-week', { method: 'POST', body: { from: prev, to: mon } });
    await loadShifts(true);
    toast(res.created.length ? `დაემატა ${res.created.length} ცვლა.` : 'ახალი ცვლა არ დაემატა.');
  } catch (e) { toast(e.message); }
}

async function openPresets() {
  renderPresets(); if (!$('#dlg-shpre').open) $('#dlg-shpre').showModal();
  if (!SH.presets) try { SH.presets = (await apiRaw('shifts/presets', 'GET')).presets; renderPresets(); } catch (e) { $('#shp-list').innerHTML = failed('presets', openPresets, e.message); }
}
function renderPresets() {
  const box = $('#shp-list'), l = SH.presets; if (!l) { box.innerHTML = loading; return; }
  box.innerHTML = l.map(p => `<article class="card cl-tpl" data-id="${p.id}">
    <div class="card-h"><div class="num">${esc(p.name)}</div><span class="meta">${esc(p.start)}–${esc(p.end)}</span></div>
    <div class="card-a"><button class="btn ghost sm" data-pedit="${p.id}"><svg class="ic"><use href="#i-edit"/></svg>რედაქტირება</button>
    <button class="btn danger sm" data-pdel="${p.id}"><svg class="ic"><use href="#i-trash"/></svg>წაშლა</button></div>
  </article>`).join('') || empty('🕒', 'მზა ცვლა ჯერ არ არის.');
}
$('#shp-new').onclick = () => openPresetEditor(null);
$('#shp-list').addEventListener('click', async e => {
  const ed = e.target.closest('[data-pedit]'); if (ed) { openPresetEditor(SH.presets.find(p => sameId(p.id, ed.dataset.pedit))); return; }
  const dl = e.target.closest('[data-pdel]'); if (!dl) return;
  const p = SH.presets.find(x => sameId(x.id, dl.dataset.pdel)); if (!p) return;
  if (!confirm(`წავშალოთ მზა ცვლა „${p.name}“? უკვე დანიშნულ ცვლებს ეს არ შეეხება.`)) return;
  try { await api(`shifts/presets/${p.id}`, { method: 'DELETE' }); SH.presets = SH.presets.filter(x => x.id !== p.id); renderPresets(); toast('მზა ცვლა წაიშალა.'); }
  catch (err) { toast(err.message); }
});
function openPresetEditor(p) {
  SH.preEdit = p ? p.id : null;
  $('#shpe-title').textContent = p ? 'მზა ცვლის რედაქტირება' : 'ახალი მზა ცვლა';
  $('#shpe-name').value = p?.name || ''; $('#shpe-start').value = p?.start || ''; $('#shpe-end').value = p?.end || '';
  $('#shpe-err').textContent = ''; $('#dlg-shpredit').showModal();
}
$('#shp-form').addEventListener('submit', async e => {
  e.preventDefault();
  const err = $('#shpe-err'), btn = $('#shpe-save'); err.textContent = '';
  const body = { name: $('#shpe-name').value.trim(), start: $('#shpe-start').value, end: $('#shpe-end').value };
  if (!body.name) { err.textContent = 'ჩაწერეთ ცვლის სახელი.'; return; }
  if (!body.start || !body.end) { err.textContent = 'მიუთითეთ დაწყების და დასრულების დრო.'; return; }
  if (body.start >= body.end) { err.textContent = 'დასრულების დრო დაწყების დროზე გვიან უნდა იყოს.'; return; }
  setBusy(btn, true, 'შენახვა');
  try {
    const id = SH.preEdit;
    const { preset } = await api(id ? `shifts/presets/${id}` : 'shifts/presets', { method: id ? 'PUT' : 'POST', body });
    const l = SH.presets || []; SH.presets = id ? l.map(p => p.id === preset.id ? preset : p) : [...l, preset];
    $('#dlg-shpredit').close(); renderPresets(); toast('მზა ცვლა შენახულია.');
  } catch (ex) { err.textContent = ex.message; }
  finally { setBusy(btn, false, 'შენახვა'); }
});


/* ---------- დღის მიმოხილვა (მფლობელი) ---------- */
const WEEKDAY_KA = ['კვირა', 'ორშაბათი', 'სამშაბათი', 'ოთხშაბათი', 'ხუთშაბათი', 'პარასკევი', 'შაბათი'];
const DASH = { date: '', data: null, loading: false, err: '', ready: false };
const weekdayOfDate = d => new Date(d + 'T00:00:00Z').getUTCDay();
const weekdayAt = d => { const w = WEEKDAY_KA[weekdayOfDate(d)]; return w.endsWith('ი') ? w.slice(0, -1) + 'ს' : w + 'ს'; };
const dayShiftLocal = (d, n) => { const x = new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5); return x.toISOString().slice(0, 10); };
function ensureDashUI() {
  if (DASH.ready) return;
  DASH.ready = true;
  DASH.date = tbToday();
  $('#dash-date').value = DASH.date;
  $('#dash-date').addEventListener('change', () => {
    const v = $('#dash-date').value; if (!v) return;
    DASH.date = v; loadDash(true);
  });
  $('#dash-prev').onclick = () => { DASH.date = dayShiftLocal(DASH.date || tbToday(), -1); $('#dash-date').value = DASH.date; loadDash(true); };
  $('#dash-next').onclick = () => { DASH.date = dayShiftLocal(DASH.date || tbToday(), 1); $('#dash-date').value = DASH.date; loadDash(true); };
  $('#dash-today').onclick = () => { DASH.date = tbToday(); $('#dash-date').value = DASH.date; loadDash(true); };
  $('#dash').addEventListener('click', e => {
    const o = e.target.closest('[data-doid]'); if (o) { openDashOrder(Number(o.dataset.doid)); return; }
    const t = e.target.closest('[data-dtid]'); if (t) { openDashTask(Number(t.dataset.dtid)); return; }
    const c = e.target.closest('[data-dcid]'); if (c) { openDashChecklist(Number(c.dataset.dcid)); }
  });
}
async function openDashOrder(id) {
  if (!db.orders.some(x => sameId(x.id, id))) {
    try { const d = await api('orders/' + id); if (d.order) db.orders.push(d.order); } catch (e) { toast(e.message); return; }
  }
  openOrder(id);
}
async function openDashTask(id) {
  if (!taskById(id)) {
    try { const d = await apiRaw('tasks/' + id, 'GET'); if (d.task) replaceTask(d.task); } catch (e) { toast(e.message); return; }
  }
  openTask(id);
}
async function openDashChecklist(id) {
  if (!clRunById(id)) {
    try { const d = await apiRaw('checklists/runs/' + id, 'GET'); if (d.run) CL.other.set(d.run.id, d.run); } catch (e) { toast(e.message); return; }
  }
  openChecklist(id);
}
async function loadDash(force) {
  if (!isOwner()) return;
  ensureDashUI();
  if (!DASH.date) DASH.date = tbToday();
  $('#dash-date').value = DASH.date;
  $('#dash-today').hidden = DASH.date === tbToday();
  const q = `dashboard?date=${DASH.date}`;
  if (DASH.loading === q && !force) return;
  DASH.loading = q; if (DASH.data?.for !== DASH.date) { DASH.err = ''; renderDash(); }   // სხვა დღის რიცხვები ახალ თარიღთან არ რჩება
  try {
    const d = await api(q);
    if (DASH.loading !== q) return;
    d.for = DASH.date; DASH.data = d; DASH.err = '';
    renderDash();
  } catch (e) {
    if (DASH.loading !== q) return;
    if (DASH.data?.for === DASH.date) toast(e.message); else { DASH.err = e.message; renderDash(); }
  } finally {
    if (DASH.loading === q) DASH.loading = false;
  }
}
function dashDelta(now, was, unit) {
  const d = now - was;
  if (d === 0) return 'იგივე';
  const sign = d > 0 ? '+' : '−';
  const abs = Math.abs(d);
  const val = unit === '₾' ? money(abs).replace(' ₾', '') : String(abs);
  return `${sign}${val} ${unit}`.trim();
}
function dashTrendSvg(trend) {
  const w = 280, h = 86, pad = 18, gap = 6;
  const max = Math.max(1, ...trend.map(t => t.revenue));
  const bw = (w - pad * 2 - gap * (trend.length - 1)) / trend.length;
  const bars = trend.map((t, i) => {
    const bh = Math.max(2, (t.revenue / max) * 48);
    const x = pad + i * (bw + gap), y = 58 - bh;
    const wd = WEEKDAY_KA[weekdayOfDate(t.date)].slice(0, 3);
    return `<rect x="${x}" y="${y}" width="${bw}" height="${bh}" rx="3" fill="var(--ac)" opacity="${t.date === DASH.date ? 1 : .55}"/>
      <text x="${x + bw / 2}" y="74" text-anchor="middle">${esc(wd)}</text>`;
  }).join('');
  const title = trend.map(t => `${t.date}: ${t.count} გაყიდვა, ${money(t.revenue) || '0.00 ₾'}`).join('; ');
  return `<svg class="dash-trend" viewBox="0 0 ${w} ${h}" role="img" aria-label="ბოლო 7 დღის შემოსავალი: ${esc(title)}">${bars}</svg>`;
}
function renderDash() {
  const d = DASH.data, box = $('#dash');
  $('#dash-next').disabled = DASH.date >= tbToday();   // მომავალ დღეს ანგარიში არ აქვს
  if (d?.for !== DASH.date) { box.innerHTML = DASH.err ? failed('dash', () => { DASH.err = ''; loadDash(true); }, DASH.err) : loading; return; }
  const o = d.orders, ago = d.weekAgo;
  const wd = weekdayAt(ago.date);
  const cmp = (o.count === ago.count && o.revenue === ago.revenue)
    ? `იგივე, რაც ერთი კვირის წინ, ${wd} (${fmtDate(ago.date)}): ${ago.count} გაყიდვა, ${money(ago.revenue) || '0.00 ₾'}.`
    : `ერთი კვირის წინ, ${wd} (${fmtDate(ago.date)}): ${ago.count} გაყიდვა, ${money(ago.revenue) || '0.00 ₾'}. სხვაობა: ${dashDelta(o.count, ago.count, 'გაყიდვა')}, ${dashDelta(o.revenue, ago.revenue, '₾')}.`;
  const overdue = o.overdue.length ? `<ul class="dash-list">${o.overdue.map(x =>
    `<li><button type="button" data-doid="${x.id}"><span class="grow"><b>${x.number == null ? 'წინასწარი შეკვეთა' : 'წინასწარი შეკვეთა №' + esc(x.number)}</b><small>${esc(fmtWhen(x.dueAt) || 'ვადა გადაცილებულია')}</small></span>${x.price == null ? '' : `<b>${money(x.price)}</b>`}</button></li>`).join('')}</ul>`
    : '';

  const wo = d.writeoffs;
  const woBlock = `<section class="card dash-card"><h3>ჩამოწერები</h3>
    ${wo.count ? `<div class="dash-kpis"><div class="dash-kpi"><b>${wo.count}</b><span>ჩამოწერა</span></div><div class="dash-kpi"><b>${wo.stems}</b><span>ღერო</span></div></div>
      <div class="dash-flowers">${wo.flowers.map(f => `<div class="dash-fl"><span>${esc(f.name)}</span><span class="dash-fl-bar"><i style="width:${Math.max(8, 100 * f.qty / wo.stems)}%"></i></span><b>${f.qty}</b></div>`).join('')}</div>`
      : '<p class="dash-cmp">ამ დღეს ჩამოწერა არ არის.</p>'}</section>`;

  const flMax = Math.max(1, ...d.flowers.map(f => f.qty));
  const flBlock = `<section class="card dash-card"><h3>ყველაზე გაყიდული ყვავილები</h3>
    ${d.flowers.length ? `<div class="dash-flowers">${d.flowers.map(f => `<div class="dash-fl"><span>${esc(f.name)}</span><span class="dash-fl-bar"><i style="width:${Math.max(8, 100 * f.qty / flMax)}%"></i></span><b>${f.qty}</b></div>`).join('')}</div>`
      : '<p class="dash-cmp">ამ დღეს გაყიდული ყვავილი არ არის.</p>'}</section>`;

  const t = d.tasks;
  const taskPeople = t.byPerson.length ? t.byPerson.map(p =>
    `<div class="dash-person"><div class="who">${avatar(p.name, p.id)}${esc(p.name)}</div>
      <div class="dash-meta">ღია ${p.open} · ვადაგადაცილებული ${p.overdue} · შესრულებული ${p.done}</div>
      ${p.late.length ? `<ul class="dash-list">${p.late.map(x => `<li><button type="button" data-dtid="${x.id}"><span class="grow"><b>${esc(x.title)}</b><small>${esc(fmtWhen(x.dueAt) || 'ვადა გადაცილებულია')}</small></span></button></li>`).join('')}</ul>` : ''}</div>`).join('')
    : '<p class="dash-cmp">ამ დღეს ღია ან შესრულებული დავალება არ არის.</p>';

  const cls = d.checklists.length ? `<ul class="dash-list">${d.checklists.map(r => {
    const pct = r.total ? Math.round(100 * r.done / r.total) : 0;
    return `<li><button type="button" class="dash-row" data-dcid="${r.id}"><span class="grow"><b>${esc(r.name)}</b><small>${r.done}/${r.total}${r.overdue ? ' · ვადა გადაცილებულია' : ''}</small><span class="dash-bar" role="progressbar" aria-valuemin="0" aria-valuemax="${r.total}" aria-valuenow="${r.done}"><i style="width:${pct}%"></i></span></span></button></li>`;
  }).join('')}</ul>` : '<p class="dash-cmp">ამ დღეს ჩეკლისტი არ არის.</p>';

  const sh = d.shifts.length ? `<ul class="dash-list">${d.shifts.map(s =>
    `<li class="dash-row"><span class="who">${avatar(s.name, s.userId)}<span class="grow"><b>${esc(s.name)}</b><small>${esc(s.start)}–${esc(s.end)}</small></span></span></li>`).join('')}</ul>`
    : '<p class="dash-cmp">ამ დღეს ცვლა არ არის.</p>';

  const staff = d.staff.length ? `<div class="dash-staff">${d.staff.map(u =>
    `<div class="dash-st"><div class="who">${avatar(u.name, u.id)}<span class="grow"><b>${esc(u.name)}</b>${u.name === (ROLE_KA[u.role] || u.role) ? "" : `<small>${esc(ROLE_KA[u.role] || u.role)}</small>`}</span></div><div class="dash-st-m"><span><b>${u.sales}</b> გაყიდვა</span><span><b>${money(u.revenue)}</b></span><span><b>${u.tasksDone}</b> დავალ.</span><span><b>${u.checklistChecks}</b> ჩეკლ.</span></div></div>`).join('')}</div>`
    : '<p class="dash-cmp">თანამშრომელი არ არის.</p>';

  box.innerHTML = `
    <section class="card dash-card"><h3>გაყიდვები</h3>
      <div class="dash-kpis"><div class="dash-kpi"><b>${o.count}</b><span>გაყიდვა</span></div><div class="dash-kpi"><b>${money(o.revenue) || '0.00 ₾'}</b><span>შემოსავალი</span></div></div>
      ${o.open || o.cancelled ? `<p class="dash-cmp">${[o.open ? `მოსამზადებელი: ${o.open}` : '', o.cancelled ? `გაუქმებული: ${o.cancelled}` : ''].filter(Boolean).join(', ')}. ესენი გაყიდვებში არ ითვლება.</p>` : ''}
      <p class="dash-cmp">${cmp}</p>
      <h3 style="margin-top:14px">ბოლო 7 დღე</h3>
      ${dashTrendSvg(d.trend)}
      ${overdue ? `<h3 style="margin-top:14px">მომზადების დრო გადაცდა</h3>${overdue}` : ''}
    </section>
    ${woBlock}
    ${flBlock}
    <section class="card dash-card"><h3>დავალებები</h3>
      <div class="dash-kpis"><div class="dash-kpi"><b>${t.open}</b><span>ღია</span></div><div class="dash-kpi"><b>${t.overdue}</b><span>ვადაგადაცილებული</span></div></div>
      <p class="dash-cmp">ამ დღეს შესრულებული: ${t.done}</p>
      ${taskPeople}
    </section>
    <section class="card dash-card${d.checklists.some(r => r.overdue) ? ' late' : ''}"><h3>ჩეკლისტები</h3>${cls}</section>
    <section class="card dash-card"><h3>დღის ცვლები</h3>${sh}</section>
    <section class="card dash-card"><h3>თანამშრომლები</h3>${staff}</section>`;
}

let booted = false;
/* ---------- გუნდის ჩატი ---------- */
// სია: მთელი გუნდი + გაყიდვების საუბრები. ღია საუბარი ახლდება ყოველ 3 წამში, სია და ნიშანი — ყოველ 30 წამში (ჩატის სიაზე — 10 წამში).
// newFrom — პირველი წაუკითხავი გახსნისას (ხაზი „ახალი“); stick — სია ბოლოშია და ბოლოში რჩება; below — რამდენი მოვიდა, სანამ ზემოთ ვკითხულობდით;
// out — გასაგზავნი: queued → sending → (გაიგზავნა) | wait (ინტერნეტს ელოდება) | failed (სერვერმა უარი თქვა). drafts — დაუსრულებელი ტექსტი თითო საუბარზე.
const CHAT = { list: null, listAt: 0, listErr: '', cur: null, msgs: [], more: false, readId: 0, order: null, now: null, loaded: false, err: '', busy: false /* რომელ საუბარს ველოდებით */, pend: [], editId: null, menu: null,
  newFrom: null, goto: null, opening: false, stick: true, below: 0, cache: new Map(), drafts: new Map(), out: [], sending: false, seen: [], want: new Map() /* ჩემი გულები, რომლებიც სერვერამდე ჯერ არ მისულა: id → { on, busy } */, keys: new Map(), local: new Map(), me: null };
const CH_NAMES = { all: 'მთელი გუნდი' };
const CH_SUB = { all: 'საერთო ჩატი' };
const isOrderCh = ch => /^order:\d+$/.test(ch || '');
const chOrderId = ch => Number(String(ch).slice(6));
// გაყიდვის საუბარს ყვავილებით ვცნობთ: ერთ დღეს რამდენიმე გაყიდვაა და მარტო თარიღი ვერ არჩევს
function chOrderTitle(o) {
  const full = db.orders.find(x => sameId(x.id, o.orderId ?? o.id));
  return full?.items?.length ? full.items.slice(0, 2).map(i => `${i.name} ×${i.qty}`).join(', ') + (full.items.length > 2 ? ` +${full.items.length - 2}` : '') : orderTitle(o);
}
const chOrderSub = o => `${esc(o.number == null ? fmtDay(o.date) : `№${o.number} · ${fmtDay(o.date)}`)} · <span class="${isFinal(o.status) ? '' : 'chr-open'}">${statusKa(o.status)}</span>`;
function chTitle(ch) {
  if (!isOrderCh(ch)) return CH_NAMES[ch] || ch;
  const o = db.orders.find(x => sameId(x.id, chOrderId(ch))) || CHAT.order;
  return o ? chOrderTitle(o) : 'გაყიდვა';
}
const firstName = n => String(n || '—').split(/\s+/)[0];
const hm = d => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
// დღის სახელი: დღეს, გუშინ, 23 დეკემბერი (წელი მხოლოდ მაშინ, თუ სხვაა)
function chDay(d) {
  const now = new Date(), y = new Date(now); y.setDate(y.getDate() - 1);
  return d.toDateString() === now.toDateString() ? 'დღეს' : d.toDateString() === y.toDateString() ? 'გუშინ' : `${d.getDate()} ${MONTHS[d.getMonth()]}${d.getFullYear() === now.getFullYear() ? '' : ` ${d.getFullYear()}`}`;
}
function chTime(iso) {
  const d = new Date(iso); if (isNaN(d)) return '';
  const day = chDay(d);
  return day === 'დღეს' ? hm(d) : day === 'გუშინ' ? day : `${d.getDate()} ${SHORT_M[d.getMonth()]}`;
}
function chPreview(ch, last) {
  if (CHAT.out.some(x => x.ch === ch && x.state !== 'sending' && x.state !== 'queued')) return '<span class="chr-bad">ბოლო შეტყობინება ჯერ არ გაგზავნილა</span>';
  const d = CHAT.drafts.get(ch); if (d) return `<span class="chr-open">დაუსრულებელი:</span> ${d.text.trim() ? esc(d.text) : 'ფოტო'}`;
  if (!last) return '<i>შეტყობინება ჯერ არ არის</i>';
  const who = last.byId === ME.id ? 'თქვენ' : esc(firstName(last.by));
  return `${who}: ${last.body ? esc(last.body) : 'ფოტო'}`;
}

function updateChatBadge() {
  const b = $('#chat-badge'), L = CHAT.list; if (!b || !L) return;
  b.hidden = !L.unread; b.textContent = L.unread > 99 ? '99+' : String(L.unread); b.classList.toggle('late', L.mentions > 0);
  chOtherBtn();
  $('.tab[data-view=chat]').setAttribute('aria-label', L.unread ? `ჩატი: წაუკითხავი ${L.unread}${L.mentions ? `, მოგიხსენიეს ${L.mentions}-ჯერ` : ''}` : 'ჩატი');
}
// მთავარი ჩატიდან გაყიდვების საუბრებში: ღილაკი ჩანს, თუ ასეთი საუბარი არსებობს, და იქაურ წაუკითხავს ითვლის
function chOtherBtn() {
  const b = $('#ch-other'), L = CHAT.list, n = L ? L.threads.reduce((s, t) => s + t.unread, 0) : 0, c = $('b', b);
  b.hidden = CHAT.cur !== 'all' || !L?.threads.length;
  c.hidden = !n; c.textContent = n > 99 ? '99+' : String(n); c.classList.toggle('at', !!L?.threads.some(t => t.mentions));
  b.setAttribute('aria-label', `სხვა საუბრები${n ? `: წაუკითხავი ${n}` : ''}`);
}
const onChatList = () => document.body.dataset.view === 'chat' && !CHAT.cur;
async function loadChatList() {
  if (!ME) return;
  try {
    CHAT.list = await api('chat'); CHAT.listAt = Date.now(); CHAT.listErr = '';
    updateChatBadge();
    if ($('#dlg-order').open) renderOrderChatBtn();
  } catch (e) { if (e.status === 401) return; CHAT.listErr = e.message; }
  if (onChatList()) renderChatList();
}
const chErr = (msg, attr) => `<div class="ch-empty"><p>${esc(msg)}</p><button type="button" class="btn ghost" ${attr}>თავიდან ცდა</button></div>`;
function chRow(ch, title, sub, last, unread, mentions, icon) {
  return `<button type="button" class="chr${unread ? ' unread' : ''}${ch === 'all' ? ' main' : ''}" data-ch="${esc(ch)}">
    <span class="chr-ic"><svg class="ic"><use href="#${icon}"/></svg></span>
    <span class="chr-main"><b>${title}</b>${sub ? `<span class="chr-sub">${sub}</span>` : ''}<small>${chPreview(ch, last)}</small></span>
    <span class="chr-side">${last ? `<small>${chTime(last.at)}</small>` : ''}${unread ? `<b class="cnt${mentions ? ' at' : ''}" aria-label="წაუკითხავი ${unread}">${mentions ? '@' : ''}${unread > 99 ? '99+' : unread}</b>` : ''}</span>
  </button>`;
}
function renderChatList() {
  const box = $('#chat-list'), L = CHAT.list;
  if (!L) { box.innerHTML = CHAT.listErr ? chErr(CHAT.listErr, 'data-chretry') : '<p class="meta">იტვირთება…</p>'; return; }
  const chans = L.channels.map(c => chRow(c.ch, esc(c.name), '', c.last, c.unread, c.mentions, c.ch === 'all' ? 'i-users' : 'i-chat')).join('');
  const threads = [...L.threads].sort((a, b) => (b.unread > 0) - (a.unread > 0) || (b.last?.id || 0) - (a.last?.id || 0));
  const th = threads.map(t => chRow(t.ch, esc(chOrderTitle(t)), chOrderSub(t), t.last, t.unread, t.mentions, 'i-list')).join('');
  box.innerHTML = `${chans}
    <div class="chat-sec">გაყიდვების საუბრები</div>
    ${th || '<p class="meta">ჯერ არცერთ გაყიდვაზე არ უსაუბრიათ. საუბარს გაყიდვის ბარათიდან დაიწყებთ, ღილაკით „საუბარი“.</p>'}`;
}
$('#chat-list').addEventListener('click', e => { if (e.target.closest('[data-chretry]')) { CHAT.listErr = ''; renderChatList(); loadChatList(); return; } const r = e.target.closest('[data-ch]'); if (r) openChat(r.dataset.ch); });

// საუბრის დატოვება: დაწერილი ტექსტი და უკვე ჩატვირთული შეტყობინებები რჩება, რომ დაბრუნებისას მაშინვე გამოჩნდეს
function chLeave() {
  if (!CHAT.cur) return;
  chStash();
  if (CHAT.loaded) CHAT.cache.set(CHAT.cur, { msgs: CHAT.msgs, more: CHAT.more, readId: CHAT.readId, order: CHAT.order, seen: CHAT.seen, now: CHAT.now });
  Object.assign(CHAT, { cur: null, menu: null, editId: null, newFrom: null, goto: null, opening: false, below: 0, stick: true, err: '' });
}
// msgId — შეტყობინება, რომლიდანაც გაიხსნა (ზარი ან ტელეფონის შეტყობინება)
function openChat(ch, msgId = null) {
  const from = document.body.dataset.view;
  if (from && from !== 'chat') { chFrom = from; chFromY = window.scrollY; }
  chList = from === 'chat' && (!CHAT.cur || chList);
  if (CHAT.cur !== ch) {
    chLeave();
    const c = CHAT.cache.get(ch);
    Object.assign(CHAT, { cur: ch, msgs: [], more: false, readId: 0, order: null, seen: [], now: null, loaded: false }, c && { ...c, loaded: true });
    chLoadDraft();
  }
  CHAT.goto = msgId; CHAT.opening = true; CHAT.stick = true;
  show('chat');
  if (CHAT.loaded) { toBottom(); pollThread(); } else loadThread();
}
// საუბრების სია: მთავარი ჩატიდან, ღილაკით „სხვა საუბრები“
function closeChat() { chLeave(); renderChat(); window.scrollTo(0, 0); loadChatList(); }
$('#ch-other').onclick = closeChat;
// „უკან“: სიიდან გახსნილი გაყიდვის საუბრიდან — სიაში; სხვა დროს იმ ეკრანზე და იმავე ადგილზე, საიდანაც ჩატში შევედით
let chFrom = 'orders', chFromY = 0, chList = false;
$('#ch-back').onclick = () => {
  if (chList && CHAT.cur !== 'all') { closeChat(); return; }
  const form = [backView, backY];
  chLeave(); show(chFrom); window.scrollTo(0, chFromY); loadChatList();
  if (chFrom === 'new') [backView, backY] = form;   // გაყიდვის ჩაწერა ჩატმა შეაწყვეტინა: ფორმა თავის „უკან“-ს ინარჩუნებს
};
$('#ch-order').onclick = () => { if (!isOrderCh(CHAT.cur)) return; const id = chOrderId(CHAT.cur); if (db.orders.some(o => sameId(o.id, id))) openOrder(id); else toast('ეს გაყიდვა სიაში ვერ მოიძებნა. განაახლეთ გვერდი.'); };

function renderChat() {
  const inThread = !!CHAT.cur;
  $('#chat-home').hidden = inThread; $('#chat-thread').hidden = !inThread;
  document.body.classList.toggle('in-thread', inThread && document.body.dataset.view === 'chat');
  if (inThread) renderThread(); else renderChatList();
}
/* შეტყობინებები თავის ჩარჩოში სრიალებს: სათაური და საწერი ველი ადგილზე რჩება, კლავიატურის დროსაც */
const chBox = $('#ch-msgs');
const toBottom = () => { CHAT.stick = true; CHAT.below = 0; chBox.scrollTop = chBox.scrollHeight; chDownBtn(); };
function chDownBtn() {
  const b = $('#ch-down'); b.hidden = CHAT.stick || !CHAT.loaded;
  $('b', b).textContent = CHAT.below ? String(CHAT.below) : ''; b.setAttribute('aria-label', CHAT.below ? `ბოლოში გადასვლა, ${CHAT.below} ახალი` : 'ბოლოში გადასვლა');
}
// stick მხოლოდ თითით გადახვევისას იცვლება. თუ სიის ან ჩარჩოს ზომა შეიცვალა, ბრაუზერმა თვითონ დაძრა სია და ვბრუნდებით იქ, სადაც ვიყავით
let chGeo = '', chReadT;
const chGeoNow = () => `${chBox.scrollHeight}/${chBox.clientHeight}`;
const chKeep = () => { chGeo = chGeoNow(); if (CHAT.cur && CHAT.stick) chBox.scrollTop = chBox.scrollHeight; };
chBox.addEventListener('scroll', () => {
  if (chGeo !== chGeoNow()) { chKeep(); return; }
  CHAT.stick = chBox.scrollHeight - chBox.scrollTop - chBox.clientHeight < 80; if (CHAT.stick) CHAT.below = 0; chDownBtn();
  clearTimeout(chReadT); chReadT = setTimeout(markChatRead, 200);
}, { passive: true });
$('#ch-down').onclick = toBottom;
// კლავიატურა გაიხსნა ან საწერი ველი გაიზარდა: თუ ბოლოში ვიყავით, ბოლო შეტყობინება ისევ ჩანს
if (window.ResizeObserver) new ResizeObserver(chKeep).observe(chBox);

async function loadThread(quiet = false) {
  const ch = CHAT.cur; if (!ch || CHAT.busy === ch) return;
  if (!quiet) { CHAT.err = ''; renderThread(); }
  CHAT.busy = ch;
  try {
    const r = await api(`chat/messages?ch=${encodeURIComponent(ch)}`);
    if (CHAT.cur !== ch) return;
    Object.assign(CHAT, { msgs: r.messages, more: r.more, readId: r.readId, order: r.order, seen: r.seen || [], now: r.now, loaded: true });
    await chSettle(ch);
  } catch (e) {
    if (CHAT.cur !== ch) return;
    if ([403, 404].includes(e.status)) { toast(e.message); closeChat(); return; }
    CHAT.err = e.message; renderThread();
  } finally { if (CHAT.busy === ch) CHAT.busy = false; }
}
async function loadOlder() {
  const ch = CHAT.cur; if (!ch || !CHAT.msgs.length) return;
  const r = await api(`chat/messages?ch=${encodeURIComponent(ch)}&before=${CHAT.msgs[0].id}`);
  if (CHAT.cur !== ch) return;
  const have = new Set(CHAT.msgs.map(m => m.id));
  CHAT.msgs = [...r.messages.filter(m => !have.has(m.id)), ...CHAT.msgs]; CHAT.more = r.more;
  CHAT.stick = false; renderThread();
}
// გახსნა: შეტყობინებიდან მოსული — იმ ადგილზე; წაუკითხავებით — პირველ წაუკითხავთან; სხვა შემთხვევაში — ბოლოში
async function chSettle(ch) {
  CHAT.opening = false;
  const first = CHAT.msgs.find(m => m.id > CHAT.readId && m.byId !== ME.id && !m.deleted);
  if (first) CHAT.newFrom = first.id;
  const go = CHAT.goto; CHAT.goto = null;
  try { for (let i = 0; go && i < 6 && CHAT.more && CHAT.msgs[0]?.id > go; i++) await loadOlder(); } catch { /* რაც ჩატვირთულია, იმას ვაჩვენებთ */ }
  if (CHAT.cur !== ch) return;
  if (!go && !CHAT.stick) { renderThread(); return; }   // ამასობაში ზემოთ ასრიალდა: ადგილს ვუტოვებთ
  renderThread(); toBottom();
  const row = go && $(`[data-mid="${go}"]`, chBox), line = $('.ch-new', chBox);
  const top = el => chBox.scrollTop + el.getBoundingClientRect().top - chBox.getBoundingClientRect().top;
  if (row && !(first && go >= first.id)) { chBox.scrollTop = top(row) - chBox.clientHeight / 3; row.classList.add('flash'); }
  else if (line) chBox.scrollTop = Math.min(chBox.scrollTop, top(line) - 10);
  CHAT.stick = chBox.scrollHeight - chBox.scrollTop - chBox.clientHeight < 80; chDownBtn();
  markChatRead();
}
async function pollThread() {
  const ch = CHAT.cur;
  if (ch && !CHAT.loaded && CHAT.err && document.visibilityState === 'visible') return loadThread(true);   // ვერ ჩაიტვირთა: ვცდით, სანამ არ გამოვა
  if (!ch || !CHAT.loaded || CHAT.busy === ch || document.body.dataset.view !== 'chat' || document.visibilityState !== 'visible') return;
  const after = CHAT.msgs.reduce((m, x) => Math.max(m, x.id), 0);
  CHAT.busy = ch;
  try {
    const r = await api(`chat/messages?ch=${encodeURIComponent(ch)}&after=${after}${CHAT.now ? `&since=${encodeURIComponent(CHAT.now)}` : ''}`);
    if (CHAT.cur !== ch) return;
    CHAT.now = r.now; CHAT.order = r.order || CHAT.order;
    let added = 0;
    const oldest = CHAT.more && CHAT.msgs.length ? CHAT.msgs[0].id : 0;   // ჯერ ჩაუტვირთავი ძველი შეტყობინება შეიცვალა: სიაში ცალკე არ ჩავსვამთ
    for (const m of r.messages) { if (m.id < oldest) continue; const i = CHAT.msgs.findIndex(x => x.id === m.id); if (i >= 0) CHAT.msgs[i] = m; else { CHAT.msgs.push(m); if (m.byId !== ME.id) added++; } }
    CHAT.msgs.sort((a, b) => a.id - b.id);
    const seenNew = JSON.stringify(r.seen || []) !== JSON.stringify(CHAT.seen); CHAT.seen = r.seen || [];
    if (CHAT.opening) return await chSettle(ch);
    if (!r.messages.length && !seenNew) return markChatRead();
    const stick = CHAT.stick;
    renderThread();
    if (stick) toBottom(); else { CHAT.below += added; chDownBtn(); }
    markChatRead();
  } catch (e) {
    if ([403, 404].includes(e.status) && CHAT.cur === ch) { toast(e.status === 404 ? 'ეს საუბარი აღარ არსებობს.' : e.message); closeChat(); }
  } finally { if (CHAT.busy === ch) CHAT.busy = false; }
}
function markChatRead() {
  const ch = CHAT.cur; if (!ch || !CHAT.loaded || document.visibilityState !== 'visible' || document.body.dataset.view !== 'chat' || $('dialog[open]')) return;
  // „ნახა“ სხვებსაც უჩანთ: წაკითხულია მხოლოდ ის, რაც ეკრანზე მართლა გამოჩნდა
  const end = chBox.getBoundingClientRect().bottom, row = $$('[data-mid]', chBox).reverse().find(e => { const b = e.getBoundingClientRect(); return b.top + Math.min(20, b.height) <= end; });
  const last = row ? Number(row.dataset.mid) : 0;
  // ღია საუბარში დანახული გული ზარშიც წაკითხულია
  const hs = NT.items.filter(n => !n.read && n.kind === 'heart' && n.link.startsWith(`chat:${ch}@`)).filter(n => { const b = $(`[data-mid="${n.link.split('@')[1]}"]`, chBox)?.getBoundingClientRect(); return b && b.bottom > chBox.getBoundingClientRect().top && b.top < end; });
  if (hs.length) { hs.forEach(n => { n.read = true; }); markNotifs({ ids: hs.map(n => n.id) }); }
  if (last <= CHAT.readId) return;
  CHAT.readId = last;
  api('chat/read', { method: 'POST', body: { ch, lastId: last } }).then(() => { if (NT.unread) loadNotifs(); }).catch(() => {});   // ზარშიც წაკითხულია
  const L = CHAT.list; if (!L) return;
  const item = L.channels.find(c => c.ch === ch) || L.threads.find(t => t.ch === ch);
  if (item) { const left = CHAT.msgs.filter(m => m.id > last && m.byId !== ME.id && !m.deleted); item.unread = left.length; item.mentions = left.filter(m => m.mentions.includes(ME.id)).length; }
  L.unread = [...L.channels, ...L.threads].reduce((s, c) => s + c.unread, 0);
  L.mentions = [...L.channels, ...L.threads].reduce((s, c) => s + c.mentions, 0);
  updateChatBadge();
}
// ტექსტი: უსაფრთხო HTML + მოხსენიებების გამოყოფა + ბმულები
function chBody(m) {
  const names = (m.mentions || []).map(uid => [uid, (db.team.find(u => u.id === uid) || (uid === ME.id ? ME : null))?.name]).filter(x => x[1]);
  const plain = s => names.reduce((h, [uid, n]) => h.split('@' + esc(n)).join(`<span class="ment${uid === ME.id ? ' me' : ''}">@${esc(n)}</span>`), esc(s));
  return String(m.body).split(/(https?:\/\/[^\s<>"]*[^\s<>".,!?;:)])/).map((s, i) => i % 2 ? `<a href="${esc(s)}" target="_blank" rel="noopener noreferrer">${esc(s)}</a>` : plain(s)).join('');
}
const chPhotoUrl = (mid, pid, small) => CHAT.local.get(pid) || `/api/chat/messages/${mid}/photos/${pid}${small ? SMALL : ''}`;   // small: ძველ ფოტოს მსუბუქი ვერსია არ აქვს
const chRatio = p => p.w && p.h ? Math.min(1.7, Math.max(.75, p.w / p.h)).toFixed(3) : '1.333';
const chPhotos = (list, one) => list.length ? `<div class="ch-ph n${Math.min(list.length, 4)}"${list.length === 1 ? ` style="--ar:${chRatio(list[0])}"` : ''}>${list.map(one).join('')}</div>` : '';
// გულები: სერვერის სია + ჩემი ჯერ გაუგზავნელი ცვლილება. ერთი ადამიანი ერთხელ ითვლება
function chHearts(m) {
  const w = CHAT.want.get(m.id), rest = (m.hearts || []).filter(h => h.id !== ME.id), mine = w ? w.on : (m.hearts || []).length !== rest.length;
  return { mine, names: [...rest.map(h => h.name), ...(mine ? ['თქვენ'] : [])] };
}
function chHeart(id) {
  const m = CHAT.msgs.find(x => x.id === id); if (!m || m.deleted) return;
  const on = !chHearts(m).mine, w = CHAT.want.get(id);
  if (w) w.on = on; else CHAT.want.set(id, { on, busy: false });
  CHAT.menu = null; const stick = CHAT.stick; renderThread(); if (stick) toBottom();
  if (on) $(`[data-mid="${id}"] .hrt`, chBox)?.classList.add('pop');
  chHeartSend(id);
}
// ყოველთვის ბოლო სურვილი იგზავნება. ინტერნეტის გარეშე რჩება და კავშირის დაბრუნებისას თავისით მიდის
async function chHeartSend(id) {
  const w = CHAT.want.get(id); if (!w || w.busy) return;
  w.busy = true; const on = w.on;
  try {
    const { hearts } = await api(`chat/messages/${id}/heart`, { method: 'PUT', body: { on } });
    for (const list of [CHAT.msgs, ...[...CHAT.cache.values()].map(c => c.msgs)]) { const m = list.find(x => x.id === id); if (m && !m.deleted) m.hearts = hearts; }
    w.busy = false;
    if (w.on !== on) return chHeartSend(id);
    CHAT.want.delete(id);
  } catch (e) {
    w.busy = false;
    if (e.status === 0) return;
    CHAT.want.delete(id); toast(e.message);
  }
  if (CHAT.cur) { const stick = CHAT.stick; renderThread(); if (stick) toBottom(); }
}
function chMsgRow(m, { cont, last }) {
  const d = new Date(m.at), mine = m.byId === ME.id, toMe = !mine && (m.mentions || []).includes(ME.id), acts = !m.deleted, h = m.deleted ? null : chHearts(m);
  const tm = `<small class="tm">${m.editedAt && !m.deleted ? 'შესწორდა · ' : ''}${hm(d)}</small>`;
  const inner = m.deleted ? `<div class="txt gone">შეტყობინება წაიშალა${tm}</div>`
    : `${chPhotos(m.photos, p => `<button type="button" class="pth" data-cphoto="${m.id}:${p.id}" aria-label="ფოტოს გახსნა"><img loading="lazy" decoding="async" alt="" src="${chPhotoUrl(m.id, p.id, p.s)}"></button>`)}${m.body ? `<div class="txt">${chBody(m)}${tm}</div>` : m.photos.length ? tm : `<div class="txt gone">ფოტო იტვირთება…${tm}</div>`}`;
  return `<div class="msg ${mine ? 'mine' : 'theirs'}${cont ? ' cont' : ''}${toMe ? ' to-me' : ''}${acts ? ' acts' : ''}${h?.names.length ? ' loved' : ''}" data-mid="${m.id}"${mine ? '' : ` style="--h:${(Number(m.byId) * 67) % 360}"`}>
      ${mine ? '' : last ? avatar(m.by || '?', m.byId) : '<span class="av-sp"></span>'}
      <div class="bub${m.photos.length && !m.body ? ' only-ph' : ''}">
        ${!mine && !cont ? `<b class="who">${esc(m.by || '—')}</b>` : ''}${inner}
        ${CHAT.menu === m.id && acts ? `<div class="msg-menu"><button type="button" class="btn ghost sm" data-mheart>${h.mine ? 'გულის მოხსნა' : '❤️ გული'}</button>${mine ? '<button type="button" class="btn ghost sm" data-medit>რედაქტირება</button>' : ''}${mine || isOwner() ? '<button type="button" class="btn danger sm" data-mdel>წაშლა</button>' : ''}</div>` : ''}
        ${h?.names.length ? `<span class="hrt" aria-label="გული: ${esc(h.names.join(', '))}"><i aria-hidden="true">❤️</i>${esc(h.names.join(', '))}</span>` : ''}
      </div>
      ${acts ? `<button type="button" class="msg-act" data-mact="${m.id}" aria-label="შეტყობინების მოქმედებები" aria-expanded="${CHAT.menu === m.id}"><svg class="ic"><use href="#i-more"/></svg></button>` : ''}
    </div>`;
}
const OUT_TXT = { queued: 'იგზავნება…', sending: 'იგზავნება…', wait: 'ინტერნეტი არ არის. თავისით გაიგზავნება, როცა დაბრუნდება.' };
function chOutRow(x) {
  const bad = x.state === 'wait' || x.state === 'failed';
  return `<div class="msg mine out${bad ? ' bad' : ''}" data-out="${x.k}"><div class="bub">
      ${chPhotos(x.files, f => `<span class="pth"><img alt="" src="${f.url}"></span>`)}${x.body ? `<div class="txt">${chBody({ body: x.body })}</div>` : ''}
      <small class="out-s" role="status">${esc(x.state === 'failed' ? `ვერ გაიგზავნა. ${x.err || ''}` : OUT_TXT[x.state])}</small>
      ${bad ? '<div class="msg-menu"><button type="button" class="btn ghost sm" data-outgo>თავიდან</button><button type="button" class="btn danger sm" data-outx>წაშლა</button></div>' : ''}
    </div></div>`;
}
// „ნახა“: თითო ადამიანი ერთხელ ჩანს, ჩემი ბოლო შეტყობინების ქვეშ, რომელიც მან ნახა. აბრუნებს: შეტყობინების id → სახელები
function chSeen(list) {
  const by = new Map(), mine = list.filter(m => m.byId === ME.id && !m.deleted).reverse();
  for (const s of CHAT.seen) {
    const m = mine.find(x => x.id <= s.lastId), name = db.team.find(u => u.id === s.id)?.name;
    if (m && name) by.set(m.id, [...(by.get(m.id) || []), name]);
  }
  return by;
}
// მხოლოდ შეცვლილი მწკრივები იხატება თავიდან: ფოტოები არ ციმციმებს და მონიშნული ტექსტი არ იკარგება
function chPaint(rows) {
  const old = new Map([...chBox.children].map(e => [e._k, e])), tpl = document.createElement('template');
  let at = chBox.firstChild;
  for (const [k, h] of rows) {
    const e = old.get(k);
    if (e && e._h === h) { old.delete(k); if (e === at) at = at.nextSibling; else chBox.insertBefore(e, at); continue; }
    tpl.innerHTML = h; const n = tpl.content.firstElementChild; n._k = k; n._h = h; chBox.insertBefore(n, at);
  }
  if (at && !at._k) old.set(at, at);
  old.forEach(e => e.remove());
}
function renderThread() {
  const ch = CHAT.cur; if (!ch) return;
  $('#ch-name').textContent = chTitle(ch);
  $('#ch-sub').innerHTML = isOrderCh(ch) ? (CHAT.order ? chOrderSub(CHAT.order) : '') : esc(CH_SUB[ch] || '');
  $('#ch-order').hidden = !isOrderCh(ch); chOtherBtn();
  const out = CHAT.out.filter(x => x.ch === ch), rows = [];
  if (!CHAT.loaded) rows.push(CHAT.err ? ['err', chErr(CHAT.err, 'data-chretry')] : ['load', '<p class="meta ch-load">იტვირთება…</p>']);
  else if (!CHAT.msgs.length && !out.length) rows.push(['empty', `<div class="ch-empty"><svg class="ic"><use href="#i-chat"/></svg><p>${isOrderCh(ch) ? 'ამ გაყიდვაზე ჯერ არავის დაუწერია. აქ დაწერეთ ყველაფერი, რაც მას ეხება.' : 'ჯერ არავის დაუწერია. დაწერეთ პირველი შეტყობინება.'}</p></div>`]);
  if (CHAT.loaded && CHAT.more) rows.push(['older', '<button type="button" class="btn ghost sm ch-older" data-older>ძველი შეტყობინებები</button>']);
  const hide = new Set(out.map(x => x.msgId).filter(Boolean));   // ჯერ ფოტოები ემატება: „იგზავნება“ მწკრივით ჩანს
  // პასუხი ჯერ არ მოსულა, განახლებამ კი ეს შეტყობინება უკვე მოიტანა: ორჯერ არ ვაჩვენებთ
  for (const x of out) if (x.state === 'sending' && !x.msgId) { const m = CHAT.msgs.find(y => y.byId === ME.id && y.id > (x.after ?? Infinity) && y.body === x.body && !CHAT.keys.has(y.id)); if (m) hide.add(m.id); }
  const list = CHAT.msgs.filter(m => !hide.has(m.id));
  const near = (a, b) => a && b && a.byId === b.byId && !a.deleted && new Date(a.at).toDateString() === new Date(b.at).toDateString() && new Date(b.at) - new Date(a.at) < 5 * 60000 && b.id !== CHAT.newFrom;
  const seen = chSeen(list);
  list.forEach((m, i) => {
    const d = new Date(m.at), prev = list[i - 1];
    if (!prev || new Date(prev.at).toDateString() !== d.toDateString()) rows.push([`d${d.toDateString()}`, `<div class="ch-day"><span>${chDay(d)}</span></div>`]);
    if (m.id === CHAT.newFrom) rows.push(['new', '<div class="ch-new"><span>ახალი შეტყობინებები</span></div>']);
    rows.push([CHAT.keys.get(m.id) || `m${m.id}`, chMsgRow(m, { cont: near(prev, m), last: !near(m, list[i + 1]) })]);
    const who = seen.get(m.id); if (who) rows.push([`s${m.id}`, `<div class="ch-seen">${who.length > 1 ? 'ნახეს' : 'ნახა'}: ${esc(who.join(', '))}</div>`]);
  });
  for (const x of out) rows.push([x.k, chOutRow(x)]);
  // ზემოთ ვკითხულობთ: რაც ეკრანზე ჩანს, ადგილზე რჩება, თუნდაც ზემოთ ან ქვემოთ რამე დაემატოს
  const top = chBox.getBoundingClientRect().top, keep = CHAT.stick ? null : $$('[data-mid]', chBox).find(e => e.getBoundingClientRect().bottom > top), id = keep?.dataset.mid, y = keep?.getBoundingClientRect().top;
  chPaint(rows);
  const now = id && $(`[data-mid="${id}"]`, chBox); if (now) chBox.scrollTop += now.getBoundingClientRect().top - y;
  chDownBtn();
}
// ერთი შეხება მენიუს ან ფოტოს ხსნის, ორი ზედიზედ — გულს დებს ან ხსნის. ერთი შეხება წამის მეოთხედს ელოდება, მეორე ხომ არ მოჰყვებაო;
// სამი წერტილი, ბმული და ღილაკები არ ელოდება. ორმაგი შეხებით გვერდი არ იზუმება (touch-action) და ტექსტი არ ინიშნება (mousedown)
const TAP_MS = 260, TAP = { id: null, at: 0, timer: 0, skip: 0 };
chBox.addEventListener('mousedown', e => { if (e.detail > 1 && e.target.closest('.bub')) e.preventDefault(); });
function chTap(id, one) {
  const now = Date.now(); clearTimeout(TAP.timer);
  if (now < TAP.skip) return;   // მესამე ზედმეტი შეხება
  if (TAP.id === id && now - TAP.at < TAP_MS + 60) { TAP.id = null; TAP.skip = now + 350; chHeart(id); return; }
  TAP.id = id; TAP.at = now; TAP.timer = setTimeout(() => { TAP.id = null; one(); }, TAP_MS);
}
function chMenu(id) {
  CHAT.menu = CHAT.menu === id ? null : id; const stick = CHAT.stick; renderThread();
  if (stick) toBottom(); else $(`[data-mid="${id}"] .msg-menu`, chBox)?.scrollIntoView({ block: 'nearest' });
}
chBox.addEventListener('click', async e => {
  const b = n => e.target.closest(n);
  if (b('[data-chretry]')) { loadThread(); return; }
  const older = b('[data-older]'); if (older) { older.disabled = true; try { await loadOlder(); } catch (err) { toast(err.message); } older.disabled = false; return; }
  const ph = b('[data-cphoto]'); if (ph) { const [mid, pid] = ph.dataset.cphoto.split(':').map(Number), open = () => showPhoto(chPhotoUrl(mid, pid), ph); if (e.detail) chTap(mid, open); else open(); return; }
  const o = b('[data-out]');
  if (o) { const x = CHAT.out.find(y => y.k === o.dataset.out); if (!x) return; if (b('[data-outgo]')) { x.state = 'queued'; chFlush(); } else if (b('[data-outx]')) chDiscard(x); return; }
  const row = b('[data-mid]'), id = row && Number(row.dataset.mid), m = CHAT.msgs.find(x => x.id === id);
  if (!m) return;
  if (b('[data-mheart]')) chHeart(m.id);
  else if (b('[data-medit]')) {
    chStash(); CHAT.menu = null; CHAT.editId = m.id; renderThread();
    chCompose(m.body); $('#ch-edit').hidden = false; $('#ch-photo').hidden = true; $('#ch-text').focus();
  } else if (b('[data-mdel]')) {
    if (!confirm(m.byId === ME.id ? 'წავშალოთ შეტყობინება?' : `წავშალოთ ${m.by || 'თანამშრომლის'} შეტყობინება?`)) return;
    try {
      await api(`chat/messages/${m.id}`, { method: 'DELETE' }); CHAT.menu = null;
      const now = CHAT.msgs.find(x => x.id === m.id); if (now) Object.assign(now, { deleted: true, body: '', photos: [], mentions: [], hearts: [] });
      if (CHAT.editId === m.id) chLoadDraft(); renderThread();
    } catch (err) { toast(err.message); }
  } else if (b('[data-mact]')) chMenu(m.id);
  else if (b('.acts') && b('.bub') && !b('a')) chTap(m.id, () => { if (!String(getSelection())) chMenu(m.id); });
});

// ---- შეტყობინების დაწერა: ტექსტი, ფოტოები (≤4), @მოხსენიება, რედაქტირება ----
// დაუსრულებელი და გაუგზავნელი ტექსტი ამ მოწყობილობაზეც ინახება (ფოტოები მხოლოდ სანამ აპი ღიაა)
const CH_KEY = 'ft:chat:v1';
function chSave() {
  try {
    localStorage.setItem(CH_KEY, JSON.stringify({ me: ME.id, drafts: [...CHAT.drafts].filter(([, d]) => d.text.trim()).map(([ch, d]) => [ch, d.text]),
      out: CHAT.out.filter(x => x.body && !x.msgId).map(x => ({ k: x.k, ch: x.ch, body: x.body, at: x.at, after: x.after, tried: x.tried, photos: x.files.length })) }));
  } catch {}
}
function chRestore() {
  if (CHAT.me === ME.id) return;
  chLeave(); Object.assign(CHAT, { me: ME.id, list: null, cache: new Map(), drafts: new Map(), out: [], keys: new Map(), want: new Map() });
  try {
    const s = JSON.parse(localStorage.getItem(CH_KEY) || 'null'); if (s?.me !== ME.id) return;
    for (const [ch, text] of s.drafts) CHAT.drafts.set(ch, { text, pend: [] });
    CHAT.out = s.out.map(x => ({ ...x, files: [], state: 'failed', err: x.photos ? 'ფოტო აღარ არის, დაამატეთ თავიდან.' : '' }));
  } catch {}
}
function chStash() {
  if (!CHAT.cur || CHAT.editId) return;
  const text = $('#ch-text').value;
  if (text.trim() || CHAT.pend.length) CHAT.drafts.set(CHAT.cur, { text, pend: CHAT.pend }); else CHAT.drafts.delete(CHAT.cur);
  chSave();
}
function chCompose(text, pend = []) {
  CHAT.pend = pend; $('#ch-text').value = text;
  $('#ch-mpop').hidden = true; mentionHits = []; chRenderPending(); chGrow();
}
function chLoadDraft() {
  const d = CHAT.drafts.get(CHAT.cur);
  CHAT.editId = null; $('#ch-edit').hidden = true; $('#ch-photo').hidden = false; chCompose(d?.text || '', d?.pend);
}
function chRenderPending() {
  const box = $('#ch-prev'); box.hidden = !CHAT.pend.length;
  box.innerHTML = CHAT.pend.map((p, i) => `<span class="pv"><img alt="" src="${p.url}"><button type="button" data-rm="${i}" aria-label="ფოტოს მოხსნა"><svg class="ic"><use href="#i-x"/></svg></button></span>`).join('');
  chSendState();
}
const chSendState = () => $('#ch-send').classList.toggle('idle', !$('#ch-text').value.trim() && !CHAT.pend.length);
function chGrow() { const el = $('#ch-text'); el.style.height = 'auto'; el.style.height = Math.min(el.scrollHeight + 3, 148) + 'px'; chSendState(); chKeep(); }
$('#ch-edit-x').onclick = chLoadDraft;
$('#ch-photo').onclick = () => $('#ch-input').click();
$('#ch-input').onchange = e => {
  for (const f of e.target.files) { if (CHAT.pend.length >= 4) { toast('ერთ შეტყობინებაზე მაქსიმუმ 4 ფოტოა.'); break; } CHAT.pend.push({ file: f, url: URL.createObjectURL(f) }); }
  e.target.value = ''; chRenderPending(); chStash();
};
$('#ch-prev').addEventListener('click', e => { const r = e.target.closest('[data-rm]'); if (!r) return; const [p] = CHAT.pend.splice(Number(r.dataset.rm), 1); URL.revokeObjectURL(p.url); chRenderPending(); chStash(); });
let mentionHits = [];
function chMentionCheck() {
  const el = $('#ch-text'), pop = $('#ch-mpop');
  const m = /(?:^|\s)@([^\s@]{0,24})$/.exec(el.value.slice(0, el.selectionStart));
  if (!m || !CHAT.cur) { pop.hidden = true; mentionHits = []; return; }
  const q = m[1].toLowerCase();
  mentionHits = db.team.filter(u => u.id !== ME.id && u.name.toLowerCase().includes(q)).slice(0, 6);
  pop.hidden = !mentionHits.length;
  pop.innerHTML = mentionHits.map((u, i) => `<button type="button" role="option" data-uid="${u.id}"${i === 0 ? ' class="on"' : ''}>${avatar(u.name, u.id)}<span>${esc(u.name)}</span></button>`).join('');
}
function chMentionPick(uid) {
  const u = db.team.find(x => x.id === uid), el = $('#ch-text'); if (!u) return;
  const pos = el.selectionStart, before = el.value.slice(0, pos).replace(/@([^\s@]{0,24})$/, `@${u.name} `);
  el.value = before + el.value.slice(pos); el.selectionStart = el.selectionEnd = before.length;
  $('#ch-mpop').hidden = true; mentionHits = []; el.focus(); chGrow(); chStash();
}
$('#ch-mpop').addEventListener('mousedown', e => e.preventDefault());
$('#ch-mpop').addEventListener('click', e => { const b = e.target.closest('[data-uid]'); if (b) chMentionPick(Number(b.dataset.uid)); });
$('#ch-send').addEventListener('mousedown', e => e.preventDefault());   // გაგზავნისას კლავიატურა ღია რჩება
$('#ch-text').addEventListener('input', () => { chGrow(); chMentionCheck(); chStash(); });
$('#ch-text').addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey && mentionHits.length && !$('#ch-mpop').hidden) { e.preventDefault(); chMentionPick(mentionHits[0].id); return; }
  if (e.key === 'Escape' && !$('#ch-mpop').hidden) { $('#ch-mpop').hidden = true; return; }
  // კომპიუტერზე Enter აგზავნის (Shift+Enter — ახალი ხაზი); ტელეფონზე Enter ახალი ხაზია
  if (e.key === 'Enter' && !e.shiftKey && matchMedia('(pointer: fine)').matches) { e.preventDefault(); $('#ch-form').requestSubmit(); }
});
async function sendChatPhoto(mid, file) {
  return sendPhoto(`chat/messages/${mid}/photos`, file);
}
$('#ch-form').addEventListener('submit', async e => {
  e.preventDefault();
  const ch = CHAT.cur, text = $('#ch-text').value.trim(), id = CHAT.editId;
  if (!ch || (!text && !CHAT.pend.length && !id)) return;
  if (id) {
    const btn = $('#ch-send'); btn.disabled = true;
    try {
      const { message } = await api(`chat/messages/${id}`, { method: 'PATCH', body: { body: text } });
      const i = CHAT.msgs.findIndex(x => x.id === message.id); if (i >= 0) CHAT.msgs[i] = message;
      if (CHAT.editId === id) chLoadDraft(); renderThread();
    } catch (err) { toast(err.message); } finally { btn.disabled = false; }
    return;
  }
  // შეტყობინება მაშინვე ჩანს „იგზავნება…“ ნიშნით; ველი თავისუფალია შემდეგისთვის
  CHAT.out.push({ k: `o${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, ch, body: text, files: CHAT.pend, at: Date.now(), after: CHAT.loaded ? CHAT.msgs.reduce((m, x) => Math.max(m, x.id), 0) : null, state: 'queued' });
  CHAT.newFrom = null; chCompose(''); chStash(); renderThread(); toBottom(); chFlush();
});
// რიგრიგობით გაგზავნა, რომ თანმიმდევრობა არ აირიოს
async function chFlush() {
  if (CHAT.sending) return;
  CHAT.sending = true;
  const paint = x => { chSave(); if (CHAT.cur !== x.ch) { if (onChatList()) renderChatList(); return; } const s = CHAT.stick; renderThread(); if (s) toBottom(); };
  try {
    for (let x; (x = CHAT.out.find(y => y.state === 'queued'));) {
      x.state = 'sending'; paint(x);
      try { await chDeliver(x); CHAT.out = CHAT.out.filter(y => y !== x); }
      catch (e) {
        if (e.status === 401) return;
        x.err = e.message; x.state = e.status === 0 ? 'wait' : 'failed';
        if (x.state === 'wait') CHAT.out.forEach(y => { if (y.state === 'queued') y.state = 'wait'; });
      }
      paint(x);
    }
  } finally { CHAT.sending = false; }
}
async function chDeliver(x) {
  if (!x.msgId) {
    let m = null;
    // წინა ცდაზე პასუხი ვერ მივიღეთ: იქნებ მაინც გაიგზავნა. ორჯერ რომ არ გაიგზავნოს, ჯერ ვამოწმებთ
    if (x.tried) {
      const r = await api(`chat/messages?ch=${encodeURIComponent(x.ch)}${x.after != null ? `&after=${x.after}` : ''}`);
      m = r.messages.find(y => y.byId === ME.id && !y.deleted && y.body === x.body && Date.parse(y.at) > x.at - 3e5 && !CHAT.keys.has(y.id));
    }
    if (!m) {
      x.tried = true; chSave();
      const mentionIds = db.team.filter(u => u.id !== ME.id && x.body.includes('@' + u.name)).map(u => u.id);
      m = (await api('chat/messages', { method: 'POST', body: { ch: x.ch, body: x.body, mentionIds, withPhotos: x.files.length > 0 } })).message;
    }
    x.msgId = m.id; x.msg = m; CHAT.keys.set(m.id, x.k);
  }
  for (const f of x.files) {
    if (f.done) continue;
    const p = await sendChatPhoto(x.msgId, f.file); f.done = true;
    CHAT.local.set(p.id, f.url); x.msg.photos.push(p);
  }
  if (CHAT.cur !== x.ch || !CHAT.loaded) return;
  const i = CHAT.msgs.findIndex(y => y.id === x.msgId);
  if (i >= 0) CHAT.msgs[i] = x.msg; else { CHAT.msgs.push(x.msg); CHAT.msgs.sort((a, b) => a.id - b.id); }
}
// ინტერნეტი დაბრუნდა (პირველივე წარმატებული პასუხი)
function chResume() { [...CHAT.want.keys()].forEach(chHeartSend); let n = 0; CHAT.out.forEach(x => { if (x.state === 'wait') { x.state = 'queued'; n++; } }); if (n) chFlush(); }
async function chDiscard(x) {
  CHAT.out = CHAT.out.filter(y => y !== x); chSave(); renderThread();
  // ტექსტი უკვე გაიგზავნა და მხოლოდ ფოტო დარჩა — ტექსტი რჩება; ცარიელი შეტყობინება იშლება
  if (x.msgId && !x.body && !x.files.some(f => f.done)) { await api(`chat/messages/${x.msgId}`, { method: 'DELETE' }).catch(() => {}); CHAT.msgs = CHAT.msgs.filter(m => m.id !== x.msgId); renderThread(); }
}

// გაყიდვის ბარათში: „საუბარი“ (წაუკითხავის რაოდენობით)
function renderOrderChatBtn() {
  const b = $('#od-chat'); if (!b) return;
  const t = CHAT.list?.threads.find(x => x.ch === `order:${odId}`);
  b.querySelector('span').textContent = t?.unread ? `საუბარი · ${t.unread} ახალი` : t?.last ? 'საუბარი' : 'საუბრის დაწყება';
}
$('#od-body').addEventListener('click', e => { if (!e.target.closest('#od-chat')) return; const id = odId; $('#dlg-order').close(); openChat(`order:${id}`); });

// აპი ტელეფონზე დღეობით ღია რჩება. შუაღამის მერე ეკრანები, რომლებიც „დღეს“ აჩვენებდა, ახალ დღეზე გადადის, ჩამოწერაც გუშინდელი თარიღით აღარ ჩაიწერება
let dayNow = tbToday();
function dayTurn() {
  const old = dayNow, t = dayNow = tbToday(); if (t === old || !booted) return;
  if (DASH.date === old) DASH.date = t;
  if (ACT.day === old) { ACT.day = t; ACT.items = []; }
  if (CAL.sel === old) { CAL.sel = t; CAL.month = t.slice(0, 7) + '-01'; }
  if (SH.week === shWeekStart(old)) SH.week = shWeekStart(t);
  if ($('#w-date').value === old && !$('#w-date').dataset.own) $('#w-date').value = t;
  if (editingId == null && fMode === 'sold') $('#f-date').value = t;
  if (PT.month == null) PT.at = 0;
  setSub(document.body.dataset.view); renderCurrent(); maybeSync(0);
}
setInterval(dayTurn, 20000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') dayTurn(); });
$('#w-date').addEventListener('change', e => { e.target.dataset.own = '1'; });

// ავტომატური განახლება
setInterval(pollThread, 3000);
setInterval(() => {
  if (!booted || document.visibilityState !== 'visible') return;
  if (Date.now() - CHAT.listAt > (onChatList() ? 10000 : 30000)) loadChatList();
}, 5000);
// აპში დაბრუნება: ღია საუბარი პირველ წაუკითხავთან დგება, როგორც ახლად გახსნილი
document.addEventListener('visibilitychange', () => { if (document.visibilityState !== 'visible' || !booted) return; loadChatList(); if (CHAT.cur && CHAT.loaded && CHAT.stick) { CHAT.newFrom = null; CHAT.opening = true; } pollThread(); });

// ===== კალენდარი =====
// თვის ბადე (ორშაბათიდან): გაყიდვები (მოსამზადებელი — მომზადების დღით), ვადიანი დავალებები და ცვლები.
// გაყიდვები და დავალებები უკვე ჩატვირთულია; ცვლებს ბადის პერიოდზე ერთხელ ვითხოვთ (თვეზე).
const CAL = { month: null, sel: null, who: 'all', shifts: {}, at: {}, err: '', loading: null };
const WD_SHORT = ['ორ', 'სა', 'ოთ', 'ხუ', 'პა', 'შა', 'კვ'];
const calMonthKey = d => d.slice(0, 7);
function calRange(monthKey) {
  const [y, m] = monthKey.split('-').map(Number);
  const first = new Date(y, m - 1, 1), start = new Date(first);
  start.setDate(1 - ((first.getDay() + 6) % 7));            // ორშაბათი
  const days = [];
  for (let i = 0; i < 42; i++) { const d = new Date(start); d.setDate(start.getDate() + i); days.push(toDateInput(d)); }
  while (days[days.length - 7].slice(0, 7) !== monthKey) days.length -= 7;   // ბოლო კვირა მთლიანად სხვა თვისაა: ადგილს არ იკავებს
  return days;
}
function calItems(day) {
  const mine = CAL.who === 'mine';
  const orders = db.orders.filter(o => o.status !== 'cancelled' && effDay(o) === day && (!mine || o.cb === ME.id))
    .sort((a, b) => (a.dueAt || '9').localeCompare(b.dueAt || '9') || (a.number || 0) - (b.number || 0));
  const tasks = db.tasks.filter(t => t.dueAt && toDateInput(new Date(t.dueAt)) === day && (!mine || t.assigneeId === ME.id))
    .sort((a, b) => (a.status === 'done') - (b.status === 'done') || a.dueAt.localeCompare(b.dueAt));
  const shifts = (CAL.shifts[calMonthKey(CAL.month)] || []).filter(x => x.date === day && (!mine || x.userId === ME.id))
    .sort((a, b) => a.start.localeCompare(b.start));
  return { orders, tasks, shifts };
}
async function loadCalShifts(force = false) {
  const key = calMonthKey(CAL.month);
  if (CAL.loading === key || (!force && CAL.shifts[key] && Date.now() - CAL.at[key] < 20000)) return;
  CAL.loading = key;
  const days = calRange(key);
  try {
    const d = await api(`shifts?from=${days[0]}&to=${days[days.length - 1]}`);
    CAL.shifts[key] = d.shifts; CAL.at[key] = Date.now(); CAL.err = '';
    if (document.body.dataset.view === 'calendar' && calMonthKey(CAL.month) === key) renderCalendar();
  } catch (e) { CAL.err = e.message; if (document.body.dataset.view === 'calendar' && !CAL.shifts[key]) renderCalDay(); }
  finally { if (CAL.loading === key) CAL.loading = null; }
}
function renderCalendar() {
  const today = toDateInput(new Date());
  if (!CAL.month) CAL.month = today.slice(0, 7) + '-01';
  if (!CAL.sel) CAL.sel = today;
  const key = calMonthKey(CAL.month), [y, m] = key.split('-').map(Number);
  $('#cal-label').textContent = `${MONTHS[m - 1]} ${y}`;
  $('#cal-this').hidden = key === today.slice(0, 7) && CAL.sel === today;
  $$('#cal-who [data-who]').forEach(b => { const on = b.dataset.who === CAL.who; b.classList.toggle('active', on); b.setAttribute('aria-selected', on); });
  const cells = calRange(key).map(day => {
    const it = calItems(day), d = Number(day.slice(8));
    const out = day.slice(0, 7) !== key, late = it.orders.some(isLateO) || it.tasks.some(t => t.status !== 'done' && isLate(t));
    const n = it.orders.length;
    const label = [`${d} ${MONTHS[Number(day.slice(5, 7)) - 1]}`, n ? `${n} გაყიდვა` : '', it.tasks.length ? `${it.tasks.length} დავალება` : '', it.shifts.length ? `${it.shifts.length} ცვლა` : ''].filter(Boolean).join(', ');
    return `<button type="button" role="gridcell" class="cal-c${out ? ' out' : ''}${day === today ? ' today' : ''}${day === CAL.sel ? ' sel' : ''}${late ? ' late' : ''}" data-day="${day}" aria-label="${esc(label)}" aria-selected="${day === CAL.sel}">
      <span class="cal-n">${d}</span>
      <span class="cal-dots">${n ? `<b class="cal-o">${n > 9 ? '9+' : n}</b>` : ''}${it.tasks.length ? '<i class="dot t"></i>' : ''}${it.shifts.length ? '<i class="dot s"></i>' : ''}</span>
    </button>`;
  }).join('');
  $('#cal-grid').innerHTML = WD_SHORT.map(w => `<span class="cal-wd" aria-hidden="true">${w}</span>`).join('') + cells;
  renderCalDay();
  loadCalShifts();
}
function renderCalDay() {
  const day = CAL.sel, it = calItems(day), dt = dayDate(day);
  const shiftsKnown = !!CAL.shifts[calMonthKey(CAL.month)];
  const parts = [`<div class="cal-dh"><h3>${WEEKDAY_KA[dt.getDay()]}, ${dt.getDate()} ${MONTHS[dt.getMonth()]}</h3>${can.write ? `<button type="button" class="btn ghost sm" id="cal-new">${day > toDateInput(new Date()) ? '+ წინასწარი შეკვეთა' : '+ გაყიდვა ამ დღეს'}</button>` : ''}</div>`];
  parts.push(`<section class="td-sec"><div class="td-h"><h3>გაყიდვები</h3><span class="cnt">${it.orders.length}</span></div>
    ${it.orders.map(saleRow).join('') || '<p class="muted-card">ამ დღეს გაყიდვა არ არის.</p>'}</section>`);
  if (it.tasks.length) parts.push(`<section class="td-sec"><div class="td-h"><h3>დავალებები</h3><span class="cnt">${it.tasks.length}</span></div><div class="tlist">${it.tasks.map(tCard).join('')}</div></section>`);
  if (it.shifts.length || !shiftsKnown) parts.push(`<section class="td-sec"><div class="td-h"><h3>ცვლები</h3>${it.shifts.length ? `<span class="cnt">${it.shifts.length}</span>` : ''}</div>
    ${it.shifts.length ? `<div class="cal-shifts">${it.shifts.map(x => `<div class="cal-sh"><b>${esc(x.name)}</b><span>${esc(x.start)}–${esc(x.end)}</span></div>`).join('')}</div>` : CAL.err ? failed('cal', () => { CAL.err = ''; renderCalendar(); }, CAL.err) : loading}</section>`);
  $('#cal-day').innerHTML = parts.join('');
}
(() => {
  const go = delta => { const d = dayDate(CAL.month); d.setMonth(d.getMonth() + delta, 1); CAL.month = toDateInput(d); renderCalendar(); };
  $('#cal-prev').onclick = () => go(-1);
  $('#cal-next').onclick = () => go(1);
  $('#cal-this').onclick = () => { const t = toDateInput(new Date()); CAL.month = t.slice(0, 7) + '-01'; CAL.sel = t; renderCalendar(); };
  $('#cal-who').addEventListener('click', e => { const b = e.target.closest('[data-who]'); if (!b) return; CAL.who = b.dataset.who; renderCalendar(); });
  $('#cal-grid').addEventListener('click', e => {
    const c = e.target.closest('[data-day]'); if (!c) return;
    CAL.sel = c.dataset.day;
    if (CAL.sel.slice(0, 7) !== calMonthKey(CAL.month)) CAL.month = CAL.sel.slice(0, 7) + '-01';
    renderCalendar();
    $('#cal-day').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  $('#cal-day').addEventListener('click', e => {
    if (e.target.closest('#cal-new')) { const day = CAL.sel; const today = toDateInput(new Date()); resetForm(); show('new'); if (day > today) { setMode('pre'); $('#f-due').value = `${day}T12:00`; } else if (day < today) { setMode('date'); $('#f-date').value = day; } return; }
    const dn = e.target.closest('[data-done]'); if (dn) { toggleDone(dn.dataset.done); return; }
    if (saleClick(e)) return;
    const tc = e.target.closest('.tcard'); if (tc) openTask(tc.dataset.id);
  });
})();

// ===== აქტივობის ჟურნალი (მფლობელი) =====
// ერთი დღე თბილისის დროით: ვინ რა გააკეთა. სერვერი აწყობს არსებული ჩანაწერებიდან (GET /api/activity).
const ACT = { day: null, user: '', filter: 'all', items: [], more: false, loading: false, err: '' };
const ACT_ICON = { order: 'i-list', task: 'i-task', writeoff: 'i-waste', checklist: 'i-check', shift: 'i-users' };
const actGroup = k => k.startsWith('order_') ? 'order' : k.startsWith('task_') ? 'task' : k.startsWith('checklist_') ? 'checklist' : k;
const actToday = () => toDateInput(new Date());
async function loadActivity() {
  if (!ACT.day) ACT.day = actToday();
  const day = ACT.day, user = ACT.user;
  ACT.loading = true; ACT.err = ''; renderActivity();
  try {
    const r = await api(`activity?day=${day}${user ? `&user=${user}` : ''}`);
    if (day !== ACT.day || user !== ACT.user) return;   // მომხმარებელმა უკვე სხვა დღე აირჩია
    ACT.items = r.items; ACT.more = r.more;
  } catch (e) { if (day === ACT.day) { ACT.items = []; ACT.err = e.message; } }
  finally { if (day === ACT.day && user === ACT.user) { ACT.loading = false; renderActivity(); } }
}
function renderActivity() {
  if (!ACT.day) ACT.day = actToday();
  const dt = dayDate(ACT.day), today = actToday();
  $('#act-label').textContent = ACT.day === today ? 'დღეს' : `${WEEKDAY_KA[dt.getDay()]}, ${dt.getDate()} ${MONTHS[dt.getMonth()]}`;
  $('#act-next').disabled = ACT.day >= today;
  $('#act-this').hidden = ACT.day === today;
  const sel = $('#act-user'), want = [''].concat(db.team.map(u => String(u.id)));
  if ([...sel.options].map(o => o.value).join() !== want.join()) sel.innerHTML = '<option value="">ყველა თანამშრომელი</option>' + db.team.map(u => `<option value="${u.id}">${esc(u.name)}</option>`).join('');
  sel.value = ACT.user;
  $$('#act-filter [data-af]').forEach(b => { const on = b.dataset.af === ACT.filter; b.classList.toggle('active', on); b.setAttribute('aria-selected', on); });
  const box = $('#act-list');
  if (ACT.loading && !ACT.items.length) { box.innerHTML = loading; return; }
  if (ACT.err) { box.innerHTML = failed('act', loadActivity, ACT.err); return; }
  const items = ACT.items.filter(i => ACT.filter === 'all' || (ACT.filter === 'other' ? !['order', 'task'].includes(actGroup(i.kind)) : actGroup(i.kind) === ACT.filter));
  if (!items.length) { box.innerHTML = '<p class="muted-card">ამ დღეს ჩანაწერი არ არის.</p>'; return; }
  let hour = null;
  box.innerHTML = items.map(i => {
    const d = new Date(i.at), h = d.getHours();
    const head = h !== hour ? `<div class="act-h">${pad(h)}:00</div>` : '';
    hour = h;
    const detail = i.kind === 'order_due' ? `${i.from ? fmtWhen(i.from) : '—'} → ${i.to ? fmtWhen(i.to) : '—'}${i.detail ? ` · ${i.detail}` : ''}` : i.detail;
    const tag = i.link ? 'button type="button"' : 'div';
    return `${head}<${tag} class="act${i.link ? ' go' : ''}"${i.link ? ` data-link="${esc(i.link)}"` : ''}>
      <span class="act-ic"><svg class="ic"><use href="#${ACT_ICON[actGroup(i.kind)] || 'i-clock'}"/></svg></span>
      <span class="act-main"><span class="act-t"><b>${esc(i.by || (i.userId == null ? 'ავტომატიზაცია' : 'უცნობი'))}</b> ${esc(i.text)}</span>${detail ? `<span class="act-d">${esc(detail)}</span>` : ''}</span>
      <small class="act-time">${pad(d.getHours())}:${pad(d.getMinutes())}</small>
    </${i.link ? 'button' : 'div'}>`;
  }).join('') + (ACT.more ? '<p class="meta">ნაჩვენებია ბოლო 500 ჩანაწერი. დანარჩენის სანახავად აირჩიეთ კონკრეტული თანამშრომელი.</p>' : '');
}
(() => {
  const go = delta => { const d = dayDate(ACT.day || actToday()); d.setDate(d.getDate() + delta); const n = toDateInput(d); if (n > actToday()) return; ACT.day = n; ACT.items = []; loadActivity(); };
  $('#act-prev').onclick = () => go(-1);
  $('#act-next').onclick = () => go(1);
  $('#act-this').onclick = () => { ACT.day = actToday(); ACT.items = []; loadActivity(); };
  $('#act-user').onchange = e => { ACT.user = e.target.value; ACT.items = []; loadActivity(); };
  $('#act-filter').addEventListener('click', e => { const b = e.target.closest('[data-af]'); if (!b) return; ACT.filter = b.dataset.af; renderActivity(); });
  $('#act-list').addEventListener('click', e => { const b = e.target.closest('[data-link]'); if (!b) return;
    const [k, id] = b.dataset.link.split(':');   // ძველი დღის ჩანაწერი ტელეფონში შეიძლება არ იყოს: ჯერ ჩაიტვირთება
    if (k === 'order') openDashOrder(Number(id)); else if (k === 'task') openDashTask(Number(id)); else if (k === 'checklist') openDashChecklist(Number(id)); else openNotifLink(b.dataset.link);
  });
})();

// ===== ავტომატიზაციები (მფლობელი) =====
// „როცა … → მაშინ …“ წესები გაყიდვებისთვის. სერვერი ასრულებს გაყიდვის ჩაწერისა და მდგომარეობის ცვლილებისას.
const AU = { list: [], loaded: false, err: '', editing: null };
function auSentence(r) {
  const when = r.trigger === 'order_created' ? 'როცა ახალი გაყიდვა ჩაიწერება' : `როცა მდგომარეობა გახდება „${statusKa(r.status)}“`;
  const who = esc(r.userName || '—');
  const then = r.action === 'assign' ? `მიანიჭე: ${who} (თუ შემსრულებელი ჯერ არ ჰყავს)`
    : r.action === 'notify' ? `შეატყობინე: ${who}`
    : `შექმენი დავალება „${esc(r.taskTitle)}“${r.userId ? `, შემსრულებელი ${who}` : ''}${r.taskDueMin != null ? `, ვადა ${auDueText(r.taskDueMin)}` : ''}`;
  return `<b>${when}</b><br>${then}`;
}
const auDueText = m => m === 0 ? 'მაშინვე' : m % 60 === 0 ? `${m / 60} სთ-ში` : `${m} წთ-ში`;
async function loadAutomations() {
  try { AU.list = (await api('automations')).automations; AU.loaded = true; AU.err = ''; renderAutomations(); }
  catch (e) { if (e.status === 401) return; if (AU.loaded) toast(e.message); else { AU.err = e.message; renderAutomations(); } }
}
function renderAutomations() {
  const box = $('#au-list');
  if (!AU.loaded) { box.innerHTML = AU.err ? failed('auto', () => { AU.err = ''; renderAutomations(); loadAutomations(); }, AU.err) : loading; return; }
  box.innerHTML = AU.list.map(r => `<article class="card au-card${r.active ? '' : ' off'}" data-id="${r.id}">
    <p class="au-s">${auSentence(r)}</p>
    <div class="au-meta"><span class="meta">${r.fired ? `შესრულდა ${r.fired}-ჯერ` : 'ჯერ არ შესრულებულა'}${r.by ? ` · დაამატა ${esc(r.by)}` : ''}</span></div>
    <div class="card-a">
      <button class="btn ghost sm" data-autog="${r.id}">${r.active ? 'გამორთვა' : 'ჩართვა'}</button>
      <button class="btn ghost sm" data-auedit="${r.id}"><svg class="ic"><use href="#i-edit"/></svg>შეცვლა</button>
      <button class="btn danger sm" data-audel="${r.id}"><svg class="ic"><use href="#i-trash"/></svg>წაშლა</button>
    </div>
  </article>`).join('') || `<div class="muted-card au-empty"><p>წესი ჯერ არ არის. მაგალითად:</p>
    <ul><li>როცა ახალი გაყიდვა ჩაიწერება, შეატყობინე Boss-ს</li><li>როცა მდგომარეობა გახდება „მოსამზადებელი“, შექმენი დავალება „ბარათის დაწერა“</li></ul></div>`;
}
function auFormSync() {
  const trig = $('#au-trigger').value, act = $('#au-action').value;
  $('#au-status-l').hidden = trig !== 'order_status';
  $('#au-task-l').hidden = act !== 'task'; $('#au-due-l').hidden = act !== 'task';
  $('#au-user-l').querySelector('span').textContent = act === 'task' ? 'შემსრულებელი (არასავალდებულო)' : 'ვის შეატყობინოს';
  const sel = $('#au-user'), keep = sel.value;
  const people = db.team.filter(u => u.active !== false);
  sel.innerHTML = (act === 'task' ? '<option value="">არავინ</option>' : '<option value="" disabled>აირჩიეთ…</option>') + people.map(u => `<option value="${u.id}">${nameRole(u)}</option>`).join('');
  sel.value = keep && people.some(u => String(u.id) === keep) ? keep : '';
}
function openAutoForm(r) {
  AU.editing = r ? r.id : null;
  $('#au-title').textContent = r ? 'წესის შეცვლა' : 'ახალი წესი';
  $('#au-trigger').value = r?.trigger || 'order_created';
  $('#au-status').innerHTML = ['delivered', 'new', 'cancelled'].map(s => `<option value="${s}">${statusKa(s)}</option>`).join('');
  $('#au-status').value = r?.status || 'delivered';
  $('#au-action').value = r?.action || 'notify';
  auFormSync();
  $('#au-user').value = r?.userId != null ? String(r.userId) : '';
  $('#au-task').value = r?.taskTitle || ''; $('#au-due').value = r?.taskDueMin != null ? String(r.taskDueMin) : '';
  $('#au-err').textContent = '';
  $('#dlg-auto').showModal();
}
(() => {
  $('#au-new').onclick = () => openAutoForm(null);
  $('#au-trigger').onchange = auFormSync; $('#au-action').onchange = auFormSync;
  $('#au-form').addEventListener('submit', async e => {
    e.preventDefault();
    const act = $('#au-action').value, uid = $('#au-user').value;
    const body = { trigger: $('#au-trigger').value, status: $('#au-trigger').value === 'order_status' ? $('#au-status').value : null,
      action: act, userId: uid ? Number(uid) : null,
      taskTitle: act === 'task' ? $('#au-task').value.trim() : '', taskDueMin: act === 'task' && $('#au-due').value !== '' ? Number($('#au-due').value) : null };
    const old = AU.editing != null ? AU.list.find(x => x.id === AU.editing) : null;
    if (old) body.active = old.active;
    const btn = $('#au-save'); btn.disabled = true; $('#au-err').textContent = '';
    try {
      await api(AU.editing != null ? `automations/${AU.editing}` : 'automations', { method: AU.editing != null ? 'PUT' : 'POST', body });
      $('#dlg-auto').close(); toast(AU.editing != null ? 'წესი შეიცვალა.' : 'წესი დაემატა.'); loadAutomations();
    } catch (err) { $('#au-err').textContent = err.message; }
    finally { btn.disabled = false; }
  });
  $('#au-list').addEventListener('click', async e => {
    const tg = e.target.closest('[data-autog]'), ed = e.target.closest('[data-auedit]'), del = e.target.closest('[data-audel]');
    if (ed) { openAutoForm(AU.list.find(x => String(x.id) === ed.dataset.auedit)); return; }
    if (tg) {
      const r = AU.list.find(x => String(x.id) === tg.dataset.autog); if (!r) return;
      try { await api(`automations/${r.id}`, { method: 'PUT', body: { active: !r.active } }); toast(r.active ? 'წესი გამოირთო.' : 'წესი ჩაირთო.'); loadAutomations(); }
      catch (err) { toast(err.message); }
      return;
    }
    if (del) {
      if (!confirm('წავშალოთ ეს წესი? უკვე შექმნილი დავალებები და მინიჭებები დარჩება.')) return;
      try { await api(`automations/${del.dataset.audel}`, { method: 'DELETE' }); toast('წესი წაიშალა.'); loadAutomations(); }
      catch (err) { toast(err.message); }
    }
  });
})();

// ===== შეტყობინებები (ზარი სათაურში) =====
// სერვერი ქმნის: ყველა ამბავი ყველას ეცნობება საკუთარი ქმედების გარდა (functions/_lib/notify.js). ტელეფონზე ჩართვა push.js-შია.
// განახლება: ყოველ წუთში (ხილულ გვერდზე) და გვერდზე დაბრუნებისას.
const NT = { items: [], more: false, unread: 0, at: 0, loading: false, err: '' };
const NT_ICON = { order: 'i-list', task: 'i-task', chat: 'i-chat', mention: 'i-at', heart: 'i-heart', points: 'i-star', shift: 'i-users', writeoff: 'i-waste', media: 'i-media', checklist: 'i-check', automation: 'i-bolt' };
const ntIcon = k => NT_ICON[k] || NT_ICON[String(k).split('_')[0]] || 'i-bell';
function ntAgo(iso) {
  const d = new Date(iso); if (isNaN(d)) return '';
  const m = Math.round((Date.now() - d) / 60000);
  if (m < 1) return 'ახლახან';
  if (m < 60) return `${m} წთ. წინ`;
  if (m < 60 * 12 && d.toDateString() === new Date().toDateString()) return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return fmtWhen(iso);
}
function updateNotifBadge() {
  const b = $('#notif-badge'); if (!b) return;
  $('#btn-notif').hidden = !NT.unread && !NT.items.length;   // სანამ არაფერია, ზარი ადგილს არ იკავებს
  try { NT.unread ? navigator.setAppBadge?.(NT.unread) : navigator.clearAppBadge?.(); } catch { /* ეკრანის ხატულის რიცხვი ყველა ბრაუზერს არ აქვს */ }
  window.pushTidy?.();
  b.hidden = !NT.unread; b.textContent = NT.unread > 99 ? '99+' : String(NT.unread);
  $('#btn-notif').setAttribute('aria-label', NT.unread ? `შეტყობინებები, ${NT.unread} ახალი` : 'შეტყობინებები');
}
async function loadNotifs(older = false) {
  if (!ME || NT.loading) return;
  NT.loading = true;
  try {
    const last = NT.items[NT.items.length - 1];
    const r = await api(older && last ? `notifications?before=${last.id}` : 'notifications');
    if (older) NT.items = NT.items.concat(r.items);
    else { NT.items = r.items; NT.more = r.more; }
    if (older) NT.more = r.more;
    NT.unread = r.unread; NT.at = Date.now(); NT.err = '';
    updateNotifBadge();
    if ($('#dlg-notif').open) renderNotifs();
  } catch (e) { if (!NT.at) NT.err = e.message; if ($('#dlg-notif').open) { if (!NT.at) renderNotifs(); else if (e.status && e.status !== 401) toast(e.message); } }
  finally { NT.loading = false; }
}
function renderNotifs() {
  const box = $('#nt-list');
  $('#nt-all').hidden = !NT.unread; $('#nt-more').hidden = !NT.more;
  if (!NT.items.length && !NT.at) { box.innerHTML = NT.err ? failed('notif', () => { NT.err = ''; renderNotifs(); loadNotifs(); }, NT.err) : loading; return; }
  if (!NT.items.length) { box.innerHTML = '<p class="meta nt-empty">ახალი არაფერია. აქ გამოჩნდება, რასაც დანარჩენები აკეთებენ: გაყიდვები, ჩამოწერები, ცვლები, დავალებები და ჩატი.</p>'; return; }
  box.innerHTML = NT.items.map(n => `<button type="button" class="nt${n.read ? '' : ' new'}" data-nt="${n.id}">
      <span class="nt-ic"><svg class="ic"><use href="#${ntIcon(n.kind)}"/></svg></span>
      <span class="nt-main"><b>${esc(n.title)}</b>${n.body ? `<span class="nt-body">${esc(n.body)}</span>` : ''}<small>${n.actor ? `${esc(n.actor)} · ` : ''}${ntAgo(n.at)}</small></span>
    </button>`).join('');
}
async function markNotifs(body) {
  try { const r = await api('notifications/read', { method: 'POST', body }); NT.unread = r.unread; updateNotifBadge(); }
  catch (e) { if (e.status !== 401) toast(e.message); }
}
// ბმულის გახსნა: 'order:12' | 'task:5' | 'chat:<არხი>@<id>' | 'shift:<თარიღი>' | 'checklist:<id>' | 'view:<ხედი>'
function openNotifLink(link) {
  let m;
  if ((m = /^order:(\d+)$/.exec(link))) {
    if (db.orders.some(o => sameId(o.id, m[1]))) { openOrder(m[1]); return true; }
    toast('ეს გაყიდვა ვერ მოიძებნა. შესაძლოა წაშლილია.'); return false;
  }
  if ((m = /^task:(\d+)$/.exec(link))) {
    if (taskById(m[1])) { openTask(m[1]); return true; }
    toast('ეს დავალება ვერ მოიძებნა. შესაძლოა წაშლილია.'); return false;
  }
  if ((m = /^chat:([a-z]+(?::\d+)?)@(\d+)$/.exec(link))) { openChat(m[1], Number(m[2])); return true; }
  if ((m = /^shift:(\d{4}-\d{2}-\d{2})$/.exec(link))) { openShiftDay(m[1]); return true; }
  if ((m = /^checklist:(\d+)$/.exec(link))) {
    if (clRunById(m[1])) { openChecklist(m[1]); return true; }
    toast('ეს ჩეკლისტი დღევანდელ სიაში აღარ არის.'); return false;
  }
  if ((m = /^view:([a-z]+)$/.exec(link))) { show(m[1]); if (m[1] === 'media' && MEDIA.loaded) loadMedia(true); return true; }
  return false;
}
// ტელეფონის შეტყობინებაზე დაჭერა: ჯერ ახალი მონაცემები, რომ ახლახან დამატებული გაყიდვაც ვიპოვოთ, მერე გახსნა
async function openFromPush(link, id) {
  if (!link) return;
  $$('dialog[open]').forEach(d => d.close());
  if (!link.startsWith('chat:')) try { await sync(); } catch { /* ინტერნეტის გარეშე რაც გვაქვს, იმას ვხსნით */ }   // საუბარს სია არ სჭირდება და მაშინვე იხსნება
  openNotifLink(link);
  if (id) await markNotifs({ ids: [id] });
  loadNotifs();
}
$('#btn-notif').onclick = () => { renderNotifs(); $('#dlg-notif').showModal(); loadNotifs(); };
$('#nt-all').onclick = async () => { NT.items.forEach(n => { n.read = true; }); NT.unread = 0; updateNotifBadge(); renderNotifs(); await markNotifs({ all: true }); };
$('#nt-more').onclick = () => loadNotifs(true);
$('#nt-list').addEventListener('click', async e => {
  const b = e.target.closest('[data-nt]'); if (!b) return;
  const n = NT.items.find(x => String(x.id) === b.dataset.nt); if (!n) return;
  if (!n.read) { n.read = true; NT.unread = Math.max(0, NT.unread - 1); updateNotifBadge(); markNotifs({ ids: [n.id] }); }
  dlgClose($('#dlg-notif'));
  if (!booted || !openNotifLink(n.link)) renderNotifs();
});
setInterval(() => { if (booted && document.visibilityState === 'visible' && Date.now() - NT.at > 60000) loadNotifs(); }, 10000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && booted && Date.now() - NT.at > 15000) loadNotifs(); });

function startUI() {
  applyRole(); resetForm(); resetWoForm(); renderOrders();
  chRestore(); loadChatList(); loadNotifs();
  show('orders');
  booted = true;
  // ჩატვირთვის ეკრანი DOM-იდან ამოვიღოთ, რომ „იტვირთება…“ აღარსად გამოჩნდეს
  $('#boot')?.remove();
}
async function boot() {
  const cached = loadCache();
  if (cached) {
    // მყისიერი გახსნა ბოლო ცნობილი მონაცემებით, შემდეგ ფონური განახლება
    applyData(cached); startUI();
    sync().catch(e => { if (e.status && e.status !== 401) toast(e.message); });
    return;
  }
  document.documentElement.classList.remove('has-cache');
  $('#boot').hidden = false; $('#boot-load').hidden = false; $('#boot-err').hidden = true;
  // ძალიან ნელი ქსელის შემთხვევაში „იტვირთება…“ სამუდამოდ არ უნდა დარჩეს
  const timeout = new Promise((_, rej) => setTimeout(() => rej(new ApiError('სერვერი დიდხანს არ პასუხობს. სცადეთ თავიდან.', 0)), 20000));
  try {
    applyData(await Promise.race([api('bootstrap'), timeout]));
  } catch (e) {
    if (e.status === 401) return; // გადამისამართება შესვლის გვერდზე
    $('#boot-load').hidden = true; $('#boot-err').hidden = false; $('#boot-msg').textContent = e.message;
    return;
  }
  lastSync = Date.now();
  startUI(); saveCache(); keepShell();
}
$('#btn-retry').onclick = boot;
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') maybeSync(10000); });
// iOS Safari-ში „უკან“ ღილაკით (bfcache) დაბრუნებისას
window.addEventListener('pageshow', e => { if (e.persisted) { if (!booted) location.reload(); else maybeSync(0); } });
boot();
