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
const money = v => (v == null || v === '') ? '' : Number(v).toFixed(2) + ' ₾';

/* ---------- API ---------- */
class ApiError extends Error { constructor(msg, status) { super(msg); this.status = status; } }
// ცვლილებების მრიცხველი: ფონური სინქრონიზაცია ახალ ლოკალურ ცვლილებას არ გადააწერს
let mutSeq = 0, inflight = 0;
async function api(path, { method = 'GET', body } = {}) {
  const mut = method !== 'GET';
  if (mut) { inflight++; mutSeq++; }
  try { return await apiRaw(path, method, body); }
  finally { if (mut) { inflight--; mutSeq++; setTimeout(saveCache, 0); } }
}
async function apiRaw(path, method, body) {
  let r;
  try {
    r = await fetch('/api/' + path, {
      method, credentials: 'same-origin', cache: 'no-store',
      headers: body !== undefined ? { 'content-type': 'application/json' } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError('ინტერნეტთან კავშირი ვერ მოხერხდა. შეამოწმეთ ინტერნეტი და სცადეთ თავიდან.', 0);
  }
  if (r.status === 401) { clearCache(); location.href = '/login'; throw new ApiError('სესია ამოიწურა. შედით თავიდან.', 401); }
  const data = await r.json().catch(() => null);
  if (!r.ok) throw new ApiError(data?.error || `შეცდომა (${r.status}). სცადეთ თავიდან.`, r.status);
  return data;
}

/* ---------- მონაცემები ---------- */
const db = { flowers: [], orders: [], writeoffs: [], team: [], tasks: [], cl: { date: null, runs: [] }, shifts: { date: null, today: [] } };
/* ---------- მომხმარებელი და უფლებები (სერვერი მაინც თვითონ ამოწმებს; აქ მხოლოდ ზედმეტი ღილაკები იმალება) ---------- */
let ME = null;
const ROLE_KA = { owner: 'მფლობელი', manager: 'მენეჯერი', florist: 'ფლორისტი', courier: 'კურიერი' };
const SHOP_KA = { mono: 'Mono Flowers', friends: 'Friends Flower Shop', both: 'ორივე მაღაზია' };
const ROLE_HINT = {
  owner: 'ყველაფერი, თანამშრომლების მართვის ჩათვლით.',
  manager: 'ყველაფერი, გარდა თანამშრომლების მართვისა.',
  florist: 'ქმნის და არედაქტირებს შეკვეთებს, ჩამოწერებსა და ფაილებს; წაშლის მხოლოდ საკუთარ ჩანაწერებს.',
  courier: 'მხოლოდ შეკვეთების ნახვა.',
};
const isRole = (...r) => !!ME && r.includes(ME.role);
const can = {
  get write() { return isRole('owner', 'manager', 'florist'); },          // შეკვეთების/ჩამოწერების/ფაილების შექმნა და რედაქტირება
  get media() { return isRole('owner', 'manager', 'florist'); },
  get writeoffs() { return isRole('owner', 'manager', 'florist'); },
  get flowers() { return isRole('owner', 'manager'); },                    // ყვავილების გადარქმევა/წაშლა სიიდან
  get users() { return isRole('owner'); },
  // წაშლა: მფლობელი/მენეჯერი — ყველაფერი; ფლორისტი — მხოლოდ საკუთარი (cb = ავტორის id; ძველ ჩანაწერებზე null)
  del: rec => isRole('owner', 'manager') || (isRole('florist') && rec.cb != null && rec.cb === ME.id),
};
/* ---------- სტატუსები (დაფა) ---------- */
const STATUSES = ['new', 'assembling', 'ready', 'shipped', 'delivered', 'cancelled'];
const STATUS_KA = { new: 'ახალი', assembling: 'აწყობაშია', ready: 'მზადაა', shipped: 'გაგზავნილია', delivered: 'ჩაბარებულია', cancelled: 'გაუქმებულია' };
const NEXT_STATUS = { new: 'assembling', assembling: 'ready', ready: 'shipped', shipped: 'delivered' };
// თვითგატანას გაგზავნა არ სჭირდება: „მზადაა“ → „ჩაბარებულია“
const nextOf = o => o.status === 'ready' && o.delivery === 'pickup' ? 'delivered' : NEXT_STATUS[o.status];
const MOVE_KA = { assembling: 'დავიწყე', ready: 'მზადაა', shipped: 'გავაგზავნე', delivered: 'ჩავაბარე' };   // ღილაკზე — მოქმედება, არა მდგომარეობა
const isFinal = st => st === 'delivered' || st === 'cancelled' || st === 'done';   // done — დავალების სტატუსი
// კურიერი: ხედავს „მზადაა“/„გაგზავნილია“ შეკვეთებს და გადაიყვანს მხოლოდ „გაგზავნილია“/„ჩაბარებულია“ სტატუსზე (სერვერიც ამას ამოწმებს)
const COURIER_FROM = ['ready', 'shipped'], COURIER_TO = ['shipped', 'delivered'];
const canMove = (o, st) => st !== o.status && (isRole('owner', 'manager', 'florist') || (isRole('courier') && COURIER_FROM.includes(o.status) && COURIER_TO.includes(st)));
// შემსრულებელი: მფლობელი/მენეჯერი ნებისმიერს ნიშნავს, ფლორისტი — მხოლოდ საკუთარ თავს
const canAssignTo = id => isRole('owner', 'manager') || (isRole('florist') && (id == null || id === ME.id));
const statusPill = st => `<span class="st st-${esc(st)}">${esc(STATUS_KA[st] || st)}</span>`;
const SHORT_M = MONTHS.map(m => m.slice(0, 3));
// ვადის ტექსტი და ფერი: წითელი — გადაცდა, ნარინჯისფერი — 1 საათში იწურება (დასრულებულ შეკვეთებზე ფერი არ ჩანს)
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
// მიტანა/თვითგატანა და მისამართი ერთ ხაზად + „გადასახდელია“, თუ ასე მონიშნეს (paid === false)
const shortAddr = a => { const t = String(a || '').replace(/\s+/g, ' ').trim(); return t.length > 48 ? t.slice(0, 46) + '…' : t; };
function delivLine(o) {
  const parts = [];
  if (o.delivery === 'pickup') parts.push('<span class="dl"><svg class="ic"><use href="#i-gift"/></svg>თვითგატანა</span>');
  else if (o.address) parts.push(`<span class="dl"><svg class="ic"><use href="#i-pin"/></svg>${esc(shortAddr(o.address))}</span>`);
  else if (o.delivery === 'delivery') parts.push('<span class="dl warn"><svg class="ic"><use href="#i-pin"/></svg>მისამართი არ არის</span>');
  if (o.paid === false && o.status !== 'cancelled') parts.push('<span class="unpaid">გადასახდელია</span>');
  return parts.length ? `<div class="dl-line">${parts.join('')}</div>` : '';
}
const telHref = p => 'tel:' + String(p).replace(/[^+0-9]/g, '');
// ეფექტური დღე: მიტანის დღე, თუ დრო მითითებულია, სხვა შემთხვევაში შეკვეთის თარიღი
const effDay = o => o.dueAt ? toDateInput(new Date(o.dueAt)) : dayOf(o.date);
const avatarColor = id => `hsl(${(Number(id) * 67) % 360} 42% 42%)`;
const avatar = (name, id) => `<span class="av" style="background:${avatarColor(id)}" aria-hidden="true">${esc(initial(name))}</span>`;
// ISO ↔ datetime-local (ადგილობრივი დრო)
const toLocalInput = iso => { if (!iso) return ''; const d = new Date(iso); return isNaN(d) ? '' : `${toDateInput(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const fromLocalInput = v => { if (!v) return null; const d = new Date(v); return isNaN(d) ? null : d.toISOString(); };
const shopLabel = sh => SHOP_KA[sh] || '';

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
  try { localStorage.setItem(CACHE_KEY, JSON.stringify({ t: Date.now(), me: ME, flowers: db.flowers, orders: db.orders, writeoffs: db.writeoffs, team: db.team, tasks: db.tasks, checklists: db.cl, shifts: db.shifts })); } catch {}
}
function loadCache() {
  try {
    const c = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
    if (c && c.me?.id && [c.flowers, c.orders, c.writeoffs].every(Array.isArray)) return c;
  } catch {}
  return null;
}
function clearCache() { try { localStorage.removeItem(CACHE_KEY); } catch {} }
function applyData(d) { if (d.me) ME = d.me; db.flowers = d.flowers; db.orders = d.orders; db.writeoffs = d.writeoffs; db.team = d.team || []; db.tasks = d.tasks || []; db.cl = d.checklists || { date: null, runs: [] }; db.shifts = d.shifts || { date: null, today: [] }; }

// ერთი მოთხოვნა (/api/bootstrap) ყველაფრისთვის; შედეგი მხოლოდ მაშინ ვრცელდება, თუ შუალედში ლოკალური ცვლილება არ მომხდარა
let lastSync = 0, syncing = null;
function sync() {
  if (!syncing) {
    const seq = mutSeq;
    syncing = api('bootstrap').then(d => {
      if (seq !== mutSeq || inflight) return; // ძველი პასუხია — შემდეგ ჯერზე
      applyData(d); lastSync = Date.now(); saveCache();
      applyRole(); refreshSelects(); renderCurrent();
      renderWhoToday();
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
  if (v === 'today') renderToday(); else if (v === 'chat') renderChat(); else if (v === 'orders') renderOrders(); else if (v === 'writeoff') renderWriteOffs(); else if (v === 'summary') renderSummary(); else if (v === 'media') mediaEnter(); else if (v === 'staff') renderStaff(); else if (v === 'board') renderBoard(); else if (v === 'tasks') renderTasks(); else if (v === 'shifts') loadShifts(); else if (v === 'calendar') renderCalendar(); else if (v === 'activity') { renderActivity(); loadActivity(); } else if (v === 'automations') { renderAutomations(); loadAutomations(); } else if (v === 'dash') loadDash();
}

/* ---------- პერიოდის ფილტრი (შეჯამება და ისტორიები) ---------- */
const RANGE_PRESETS = [['today', 'დღეს'], ['week', 'ბოლო 7 დღე'], ['month', 'ეს თვე'], ['custom', 'პერიოდი']];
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
const ordersRange = makeRange($('#range-orders'), { initial: 'all', withAll: true, onChange: () => renderOrders() });
const woRange = makeRange($('#range-writeoffs'), { initial: 'all', withAll: true, onChange: () => renderWriteOffs() });
const summaryRange = makeRange($('#range-summary'), { initial: 'today', onChange: () => renderSummary() });

/* ---------- ნავიგაცია ---------- */
const MORE_VIEWS = ['dash', 'writeoff', 'summary', 'media', 'shifts', 'calendar', 'activity', 'automations'];   // „მეტი“ ჩანართში ჩაწყობილი განყოფილებები
const ORDER_VIEWS = ['board', 'orders'];                                  // „შეკვეთები“ ჩანართი: სია; კომპიუტერზე — დაფაც
// დაფა მხოლოდ ფართო ეკრანზეა; იქ ბოლოს არჩეული ხედი ახსოვს
const isWide = () => matchMedia('(min-width:900px)').matches;
const ordersPref = () => { if (!isWide()) return 'orders'; try { return localStorage.getItem('ft:ov') === 'orders' ? 'orders' : 'board'; } catch { return 'board'; } };
let backView = 'orders';   // საიდან გაიხსნა ფორმა
function show(view) {
  if ((view === 'staff' && !can.users) || (view === 'media' && !can.media) || (view === 'writeoff' && !can.writeoffs) || (view === 'summary' && !can.writeoffs) || (view === 'dash' && !isMgrRole()) || (view === 'activity' && !isMgrRole()) || (view === 'automations' && !isMgrRole()) || (view === 'new' && !can.write)) view = 'orders';
  if (view === 'board' && !isWide()) view = 'orders';
  const from = document.body.dataset.view;
  if (view === 'new' && from && from !== 'new') backView = from;
  const tabOf = MORE_VIEWS.includes(view) ? 'more' : ORDER_VIEWS.includes(view) || view === 'new' ? 'orders' : view === 'staff' ? 'more' : view;
  if (ORDER_VIEWS.includes(view)) { try { localStorage.setItem('ft:ov', view); } catch {} $$('.seg [data-ov]').forEach(b => { const on = b.dataset.ov === view; b.classList.toggle('active', on); b.setAttribute('aria-selected', on); }); }
  $$('.tab').forEach(t => t.classList.toggle('active', t.dataset.view === tabOf));
  $$('.view').forEach(v => v.classList.toggle('active', v.id === 'view-' + view));
  document.body.dataset.view = view;
  if (view !== 'chat') document.body.classList.remove('in-thread');
  renderCurrent(); // მეხსიერებიდან, მყისიერად
  if (view === 'media') { MEDIA.err = false; if (MEDIA.loaded && Date.now() - MEDIA.at > 120000) loadMedia(true); }
  window.scrollTo(0, 0);
  maybeSync();
}
$$('.tab').forEach(t => t.addEventListener('click', () => {
  if (t.dataset.view === 'chat' && CHAT.cur) { chatClearComposer(); CHAT.cur = null; loadChatList(); }
  t.dataset.view === 'more' ? openMore() : show(t.dataset.view === 'orders' ? ordersPref() : t.dataset.view);
}));
$$('.seg').forEach(el => el.addEventListener('click', e => { const b = e.target.closest('[data-ov]'); if (b) show(b.dataset.ov); }));
function openMore() {
  $$('#dlg-more [data-go]').forEach(b => { const v = b.dataset.go; b.hidden = ((v === 'dash' || v === 'activity' || v === 'automations') && !isMgrRole()) || (v === 'media' && !can.media) || ((v === 'writeoff' || v === 'summary') && !can.writeoffs) || (v === 'staff' && !can.users); });
  $$('#dlg-more [data-act]').forEach(b => { b.hidden = !isMgrRole(); });
  $$('#dlg-more .more-g').forEach(g => { g.hidden = !$$('button:not([hidden])', g).length; });
  $('#dlg-more').showModal();
}
$('#dlg-more').addEventListener('click', e => { const b = e.target.closest('[data-go]'); if (!b) return; $('#dlg-more').close(); show(b.dataset.go); });

let toastTimer;
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), Math.max(2200, msg.length * 60));
}

/* ---------- ფორმა ---------- */
let editingId = null;

function flowerOptions(selected) {
  const opts = db.flowers.map(f => `<option value="${f.id}"${sameId(f.id, selected) ? ' selected' : ''}>${esc(f.name)}</option>`);
  return `<option value="">ყვავილი…</option>${opts.join('')}<option value="__new">＋ ახალი ყვავილი…</option>`;
}
// box: მწკრივების კონტეინერი (#rows — შეკვეთა, #w-rows — ჩამოწერა)
const totalFor = box => box.id === 'w-rows' ? updateWoTotal : updateTotal;
function addRow(flowerId = '', qty = 1, fallbackName = '', box = $('#rows')) {
  const upd = totalFor(box);
  const row = document.createElement('div');
  row.className = 'row';
  let opts = flowerOptions(flowerId);
  // წაშლილი ყვავილი ძველ შეკვეთაში — სახელი შევინარჩუნოთ
  if (flowerId && !flowerName(flowerId)) opts = `<option value="${esc(flowerId)}" selected data-name="${esc(fallbackName)}">${esc(fallbackName)}</option>` + opts;
  row.innerHTML = `
    <select aria-label="ყვავილი">${opts}</select>
    <div class="stepper">
      <button type="button" class="dec" aria-label="შემცირება"><svg class="ic"><use href="#i-minus"/></svg></button>
      <input type="number" inputmode="numeric" min="1" value="${qty}" aria-label="რაოდენობა">
      <button type="button" class="inc" aria-label="გაზრდა"><svg class="ic"><use href="#i-plus"/></svg></button>
    </div>
    <button type="button" class="rm" aria-label="წაშლა"><svg class="ic"><use href="#i-x"/></svg></button>`;
  const sel = $('select', row), q = $('input', row);
  sel.addEventListener('change', async () => {
    if (sel.value === '__new') {
      const name = (prompt('ახალი ყვავილის სახელი:') || '').trim();
      sel.value = '';
      if (name) {
        try { const f = await addFlower(name); refreshSelects(); sel.value = String(f.id); }
        catch (e) { toast(e.message); }
      }
    }
    upd();
  });
  $('.dec', row).onclick = () => { q.value = Math.max(1, (+q.value || 1) - 1); upd(); };
  $('.inc', row).onclick = () => { q.value = (+q.value || 0) + 1; upd(); };
  q.addEventListener('input', upd);
  $('.rm', row).onclick = () => { row.remove(); if (!$$('.row', box).length) addRow('', 1, '', box); upd(); };
  box.appendChild(row);
  upd();
}
function refreshSelects() {
  $$('#rows select, #w-rows select').forEach(sel => {
    const v = sel.value, keep = sel.querySelector('option[data-name]');
    sel.innerHTML = (keep ? keep.outerHTML : '') + flowerOptions(v);
    sel.value = v;
  });
}
const rowsTotal = box => $$('.row', box).reduce((s, r) => s + ($('select', r).value ? (+$('input', r).value || 0) : 0), 0);
function updateTotal() {
  const n = rowsTotal($('#rows'));
  $('#total-line').innerHTML = n ? `სულ <b>${n}</b> ღერო` : '';
}
function updateWoTotal() {
  const n = rowsTotal($('#w-rows'));
  $('#w-total-line').innerHTML = n ? `ჩამოიწერება <b>${n}</b> ღერო` : '';
}
// მწკრივებიდან [{flowerId, qty}] — ერთნაირი ყვავილები ერთიანდება
function collectItems(box) {
  const map = new Map();
  $$('.row', box).forEach(r => {
    const id = $('select', r).value, qty = parseInt($('input', r).value, 10) || 0;
    if (!id || qty < 1) return;
    map.set(id, { flowerId: Number(id), qty: (map.get(id)?.qty || 0) + qty });
  });
  return [...map.values()];
}
function resetForm() {
  editingId = null;
  $('#order-form').reset();
  $('#form-title').textContent = 'ახალი შეკვეთა';
  $('#btn-save').textContent = 'შენახვა';
  $('#btn-cancel').hidden = true;
  $('#f-number').value = '';
  $('#f-date').value = toDateInput(new Date());
  $('#rows').innerHTML = '';
  clearErrors();
  addRow();
  // დაფის ველები: ახალი შეკვეთა = „ახალი“; მაღაზია — თანამშრომლის მაღაზია, თუ ერთია
  $('#f-status').value = 'new';
  $('#f-shop').value = ME && ME.shop !== 'both' ? ME.shop : '';
  $('#f-due').value = '';
  setDelivery('');
  fillAssignee(null);
  $('#f-more').open = false;
}
// „+“: ახალი შეკვეთის ეკრანი. შეუნახავი ახალი შეკვეთა რჩება, დაწყებული რედაქტირება — არა
function openNew() { if (editingId != null) resetForm(); show('new'); }
$('#fab-new').onclick = openNew;
$('#new-back').onclick = () => { if (editingId != null) resetForm(); show(backView); };
// მიტანა / თვითგატანა (ხელახლა დაჭერა ხსნის არჩევანს): მისამართი მხოლოდ მიტანისას ჩანს, ან თუ უკვე ჩაწერილია
let fDelivery = '';
function setDelivery(v) {
  fDelivery = v || '';
  $$('#f-delivery [data-dv]').forEach(b => { const on = b.dataset.dv === fDelivery; b.classList.toggle('active', on); b.setAttribute('aria-checked', on); });
  $$('#order-form .for-delivery').forEach(el => { el.hidden = fDelivery === 'pickup'; });
  $('#f-address-l').hidden = fDelivery !== 'delivery' && (fDelivery === 'pickup' || !$('#f-address').value.trim());
}
$('#f-delivery').addEventListener('click', e => { const b = e.target.closest('[data-dv]'); if (b) setDelivery(b.dataset.dv === fDelivery ? '' : b.dataset.dv); });
// ფანჯრის დასასრული — საათი; თარიღი მიტანის დროიდან. დასასრული შუაღამის შემდეგ → მომდევნო დღე
function dueEndFrom(dueIso, hhmm) {
  if (!dueIso || !hhmm) return null;
  const s = new Date(dueIso), [h, m] = hhmm.split(':').map(Number), e = new Date(s);
  e.setHours(h, m, 0, 0); if (e <= s) e.setDate(e.getDate() + 1);
  return e.toISOString();
}
const hhmmOf = iso => { if (!iso) return ''; const d = new Date(iso); return isNaN(d) ? '' : `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
// შემსრულებლის არჩევანი: მფლობელი/მენეჯერი — ყველა აქტიური თანამშრომელი; ფლორისტი — მხოლოდ „მე“ (და ახლანდელი, თუ სხვაა)
function fillAssignee(curId, curName) {
  const sel = $('#f-assignee'), cur = curId ?? null, wide = isRole('owner', 'manager');
  const list = wide ? db.team.map(t => ({ id: t.id, name: t.name })) : [{ id: ME.id, name: ME.name }];
  if (cur != null && !list.some(t => t.id === cur)) list.push({ id: cur, name: curName || '—' });
  const noneOff = !wide && cur != null && cur !== ME.id; // ფლორისტი სხვის შემსრულებელს ვერ მოხსნის
  sel.innerHTML = `<option value=""${noneOff ? ' disabled' : ''}>არავინ</option>` + list.map(t => `<option value="${t.id}">${esc(t.id === ME.id && !wide ? `მე (${t.name})` : t.name)}</option>`).join('');
  sel.value = cur == null ? '' : String(cur);
}
function clearErrors() {
  $('#err-number').textContent = ''; $('#err-rows').textContent = '';
  $('#f-number').classList.remove('invalid');
}
function startEdit(id) {
  const o = db.orders.find(x => sameId(x.id, id)); if (!o) return;
  show('new');
  editingId = id;
  clearErrors();
  $('#form-title').textContent = `შეკვეთის რედაქტირება (${numLabel(o)})`;
  $('#btn-save').textContent = 'ცვლილებების შენახვა';
  $('#btn-cancel').hidden = false;
  $('#f-number').value = o.number ?? '';
  editingId = o.id;
  $('#f-date').value = dayOf(o.date);
  $('#f-price').value = o.price ?? '';
  $('#f-note').value = o.note || '';
  $('#f-status').value = o.status || 'new';
  $('#f-shop').value = o.shop || '';
  $('#f-due').value = toLocalInput(o.dueAt);
  $('#f-due-end').value = hhmmOf(o.dueEnd);
  $('#f-cname').value = o.customerName || ''; $('#f-cphone').value = o.customerPhone || '';
  $('#f-rname').value = o.recipientName || ''; $('#f-rphone').value = o.recipientPhone || '';
  $('#f-address').value = o.address || ''; $('#f-card').value = o.cardText || '';
  setDelivery(o.delivery || '');
  $('#f-more').open = true;
  $('#f-paid').value = o.paid === true ? 'yes' : o.paid === false ? 'no' : '';
  fillAssignee(o.assigneeId, o.assigneeName);
  $('#rows').innerHTML = '';
  o.items.forEach(it => addRow(it.flowerId, it.qty, it.name));
  markEditing();
}
// რედაქტირებადი ბარათი ისტორიაში გამოვყოთ
function markEditing() {
  $$('#orders .order').forEach(c => c.classList.toggle('editing', sameId(c.dataset.id, editingId)));
}
function scrollToOrder(id) {
  const c = $(`#orders .order[data-id="${id}"]`);
  if (c) c.scrollIntoView({ block: 'center', behavior: 'smooth' });
}
$('#btn-cancel').onclick = () => $('#new-back').click();
$('#btn-add-row').onclick = () => addRow();

let saving = false;
$('#order-form').addEventListener('submit', async e => {
  e.preventDefault();
  if (saving) return;
  clearErrors();
  let ok = true;
  const numRaw = $('#f-number').value.trim();
  const number = numRaw === '' ? null : parseInt(numRaw, 10);
  if (number !== null && (!number || number < 1)) {
    $('#err-number').textContent = 'შეკვეთის ნომერი არასწორია.'; ok = false;
  } else if (number !== null && db.orders.some(o => o.number === number && !sameId(o.id, editingId))) {
    $('#err-number').textContent = `№${number} უკვე არსებობს. ჩაწერეთ სხვა ნომერი.`; ok = false;
  }
  if (!ok) { $('#f-number').classList.add('invalid'); $('#f-more').open = true; }

  // ერთნაირი ყვავილის მწკრივები გავაერთიანოთ
  const items = collectItems($('#rows'));
  if (!items.length) { $('#err-rows').textContent = 'დაამატეთ ერთი ყვავილი მაინც.'; ok = false; }
  if (!ok) { $('.err:not(:empty)')?.scrollIntoView({ block: 'center', behavior: 'smooth' }); return; }

  const priceRaw = $('#f-price').value;
  const data = {
    number,
    date: $('#f-date').value || toDateInput(new Date()),
    price: priceRaw === '' ? null : Math.round(parseFloat(priceRaw) * 100) / 100,
    note: $('#f-note').value.trim(),
    items,
    status: $('#f-status').value,
    shop: $('#f-shop').value || null,
    dueAt: fromLocalInput($('#f-due').value),
    assigneeId: $('#f-assignee').value ? Number($('#f-assignee').value) : null,
    delivery: fDelivery || null,
    customerName: $('#f-cname').value.trim(), customerPhone: $('#f-cphone').value.trim(),
    recipientName: fDelivery === 'pickup' ? '' : $('#f-rname').value.trim(), recipientPhone: fDelivery === 'pickup' ? '' : $('#f-rphone').value.trim(),
    address: fDelivery === 'pickup' ? '' : $('#f-address').value.trim(),
    cardText: $('#f-card').value.trim(),
    paid: $('#f-paid').value === 'yes' ? true : $('#f-paid').value === 'no' ? false : null,
  };
  data.dueEnd = dueEndFrom(data.dueAt, $('#f-due-end').value);
  if ($('#f-due-end').value && !data.dueAt) { toast('ფანჯრის დასასრულისთვის ჯერ მიუთითეთ მიტანის დრო.'); $('#f-due').focus(); return; }
  const btn = $('#btn-save'), label = btn.textContent, wasEdit = editingId != null;
  saving = true; btn.disabled = true; btn.textContent = 'ინახება…';
  try {
    if (wasEdit) {
      const { order } = await api(`orders/${editingId}`, { method: 'PUT', body: data });
      db.orders = db.orders.map(o => sameId(o.id, order.id) ? order : o);
      toast(number ? `შეკვეთა №${number} განახლდა.` : 'შეკვეთა განახლდა.');
    } else {
      const { order } = await api('orders', { method: 'POST', body: data });
      db.orders.push(order);
      toast(number ? `შეკვეთა №${number} შენახულია.` : 'შეკვეთა შენახულია.');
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
  const savedId = editingId;
  resetForm();
  show(backView);
  if (wasEdit) scrollToOrder(savedId);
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
  const manage = can.flowers; // გადარქმევა და წაშლა — მფლობელს/მენეჯერს; ფლორისტს მხოლოდ დამატება შეუძლია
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
        refreshSelects(); toast('სახელი შეიცვალა.');
      } catch (err) { inp.value = f.name; toast(err.message); }
      inp.disabled = false;
    });
    $('.rm', li).onclick = async () => {
      const f = db.flowers.find(x => sameId(x.id, id));
      if (!f || !confirm(`წაიშალოს „${f.name}“ სიიდან? ძველ შეკვეთებსა და ჩამოწერებში ეს სახელი შენარჩუნდება.`)) return;
      try {
        await api(`flowers/${id}`, { method: 'DELETE' });
        db.flowers = db.flowers.filter(x => !sameId(x.id, id)); renderFlowerList(); refreshSelects();
      } catch (err) { toast(err.message); }
    };
  });
}
$('#btn-flowers').onclick = () => { renderFlowerList(); $('#dlg-flowers').showModal(); };
$('#btn-new-flower').onclick = async () => {
  const inp = $('#new-flower'), btn = $('#btn-new-flower'), name = inp.value.trim(); if (!name) return;
  btn.disabled = true;
  try { await addFlower(name); inp.value = ''; renderFlowerList(); refreshSelects(); }
  catch (err) { toast(err.message); }
  btn.disabled = false;
};
$('#new-flower').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); $('#btn-new-flower').click(); } });

/* ---------- შეკვეთების სია ---------- */
const numLabel = o => o.number == null ? 'უნომრო' : `№${o.number}`;
const empty = (emoji, text) => `<div class="empty"><div class="empty-ic" aria-hidden="true">${emoji}</div><p>${text}</p></div>`;
// ისტორიაში ნაჩვენები შეკვეთები: პერიოდი + ნომრით ძებნა (CSV-იც ამას იყენებს)
function visibleOrders() {
  const q = $('#search').value.trim();
  return db.orders
    .filter(o => ordersRange.has(o) && (!q || orderMatches(o, q)))
    .sort((a, b) => dayOf(b.date).localeCompare(dayOf(a.date)) || (b.number ?? 0) - (a.number ?? 0) || b.id - a.id);
}
// ძებნა: ნომერი, შემკვეთი, მიმღები, ტელეფონი (ციფრებით, გამოტოვების გარეშე), მისამართი, შენიშვნა
function orderMatches(o, q) {
  const t = q.toLowerCase(), digits = q.replace(/\D/g, '');
  if (o.number != null && String(o.number).includes(q)) return true;
  if (digits.length >= 3 && [o.customerPhone, o.recipientPhone].some(p => String(p || '').replace(/\D/g, '').includes(digits))) return true;
  return [o.customerName, o.recipientName, o.address, o.note, o.cardText].some(v => v && String(v).toLowerCase().includes(t));
}
// „აქტიური“ — ყველა დაუსრულებელი (დღეების მიხედვით), „ხვალ“ — ხვალინდელი, „ისტორია“ — სრული სია პერიოდით
const OL = { tab: 'active', f: null };
const tomorrowStr = () => { const t = new Date(); t.setDate(t.getDate() + 1); return toDateInput(t); };
const olFits = o => OL.f === 'mine' ? o.assigneeId === ME.id : OL.f === 'all' || !o.shop || o.shop === OL.f;   // მაღაზიის გარეშე შეკვეთა ყველა ფილტრში ჩანს
const olSec = (t, list, cls = '') => list.length ? `<section class="td-sec ${cls}"><div class="td-h"><h3>${t}</h3><span class="cnt">${list.length}</span></div>${list.map(o => tdOrder(o, true)).join('')}</section>` : '';
function renderOrders() {
  if (!ME) return;
  if (OL.f == null) OL.f = ME.shop !== 'both' ? ME.shop : 'all';
  const courier = isRole('courier'); if (courier && OL.tab === 'history') OL.tab = 'active';
  const q = $('#search').value.trim(), hist = OL.tab === 'history';
  $('#ol-filter').value = OL.f; $('#ol-filter').hidden = hist || !!q; $('#ol-hist').hidden = !hist;
  $$('#ol-tabs [data-lt]').forEach(b => { const on = b.dataset.lt === OL.tab; b.classList.toggle('active', on); b.setAttribute('aria-selected', on); b.hidden = courier && b.dataset.lt === 'history'; });
  if (hist) { renderHistoryList(); return; }
  const box = $('#orders');
  if (q) {   // ძებნა ყველა შეკვეთაში, ჩანართისა და ფილტრის მიუხედავად
    const found = db.orders.filter(o => orderMatches(o, q)).sort((a, b) => effDay(b).localeCompare(effDay(a)) || b.id - a.id);
    box.innerHTML = found.length ? olSec('ნაპოვნია ყველა შეკვეთაში', found.slice(0, 50)).replace(/<span class="cnt">\d+/, `<span class="cnt">${found.length}`) + (found.length > 50 ? '<p class="board-note">ნაჩვენებია პირველი 50. დააზუსტეთ ძებნა.</p>' : '') : empty('🔍', 'ასეთი შეკვეთა ვერ მოიძებნა.');
    return;
  }
  const today = toDateInput(new Date()), tm = tomorrowStr();
  const list = db.orders.filter(o => !isFinal(o.status) && olFits(o)).sort((a, b) => effDay(a).localeCompare(effDay(b)) || sortBoard('new', a, b));
  if (OL.tab === 'tomorrow') { box.innerHTML = olSec('ხვალ', list.filter(o => effDay(o) === tm)) || empty('🌷', 'ხვალისთვის შეკვეთა ჯერ არ არის.'); return; }
  const late = list.filter(isLate), rest = list.filter(o => !isLate(o));
  box.innerHTML = [olSec('ვადაგადაცილებული', late, 'late'), olSec('დღეს', rest.filter(o => effDay(o) <= today)), olSec('ხვალ', rest.filter(o => effDay(o) === tm)), olSec('მოგვიანებით', rest.filter(o => effDay(o) > tm))].join('')
    || empty('🌷', OL.f === 'all' ? 'აქტიური შეკვეთა არ არის.' : 'ამ ფილტრით აქტიური შეკვეთა არ არის.');
}
$('#ol-tabs').addEventListener('click', e => { const b = e.target.closest('[data-lt]'); if (b) { OL.tab = b.dataset.lt; renderOrders(); } });
$('#ol-filter').addEventListener('change', e => { OL.f = e.target.value; renderOrders(); });
$('#orders').addEventListener('click', e => {
  const mv = e.target.closest('[data-move]'), tk = e.target.closest('[data-take]');
  if (mv) { setOrder(mv.dataset.move, { status: mv.dataset.to }); return; }
  if (tk) { setOrder(tk.dataset.take, { assigneeId: ME.id }); return; }
  const row = e.target.closest('[data-oid]'); if (row) openOrder(row.dataset.oid);
});
setInterval(() => { if (ME && document.body.dataset.view === 'orders' && OL.tab !== 'history' && !document.hidden) { maybeSync(15000); renderOrders(); } }, 30000);
function renderHistoryList() {
  const q = $('#search').value.trim(), filtered = ordersRange.mode !== 'all';
  const list = visibleOrders();
  if (!list.length) {
    $('#orders').innerHTML = !db.orders.length ? empty('💐', 'შეკვეთები ჯერ არ არის.')
      : q ? empty('🔍', filtered ? 'ამ პერიოდში ასეთი შეკვეთა ვერ მოიძებნა.' : 'ასეთი შეკვეთა ვერ მოიძებნა.')
      : empty('🗓️', 'ამ პერიოდში შეკვეთა არ არის.');
    return;
  }
  $('#orders').innerHTML = list.map(o => {
    const stems = o.items.reduce((s, i) => s + i.qty, 0);
    return `
    <article class="card order" data-id="${o.id}">
      <div class="card-h">
        <div class="num${o.number == null ? ' no-num' : ''}">${numLabel(o)}</div>
        ${o.price != null && o.price !== '' ? `<div class="price">${money(o.price)}</div>` : ''}
      </div>
      <div class="meta">
        <span><svg class="ic"><use href="#i-cal"/></svg>${fmtDate(o.date)}</span>
        <span class="stems">${stems} ღერო</span>
        ${statusPill(o.status)}
        ${dueChip(o)}
        ${o.assigneeName ? `<span class="asg">${avatar(o.assigneeName, o.assigneeId)}${esc(o.assigneeName)}</span>` : ''}
        ${o.shop ? `<span class="shop-b">${esc(shopLabel(o.shop))}</span>` : ''}
        ${whoLine(o)}
      </div>
      ${delivLine(o)}
      ${o.customerName || o.customerPhone ? `<div class="meta"><span><svg class="ic"><use href="#i-user"/></svg>${esc([o.customerName, o.customerPhone].filter(Boolean).join(' · '))}</span></div>` : ''}
      <ul class="items">${o.items.map(i => `<li>${esc(i.name)}<b>${i.qty}</b></li>`).join('')}</ul>
      ${o.note ? `<div class="note"><svg class="ic"><use href="#i-note"/></svg><span>${esc(o.note)}</span></div>` : ''}
      <div class="card-a">
        <button class="btn ghost sm" data-info="${o.id}"><svg class="ic"><use href="#i-clock"/></svg>ისტორია</button>
        ${can.write ? `<button class="btn ghost sm" data-edit="${o.id}"><svg class="ic"><use href="#i-edit"/></svg>რედაქტირება</button>` : ''}
        ${can.del(o) ? `<button class="btn danger sm" data-del="${o.id}" aria-label="წაშლა"><svg class="ic"><use href="#i-trash"/></svg>წაშლა</button>` : ''}
      </div>
    </article>`;
  }).join('');
  $$('#orders [data-info]').forEach(b => b.onclick = () => openOrder(b.dataset.info));
  $$('[data-edit]').forEach(b => b.onclick = () => startEdit(b.dataset.edit));
  $$('[data-del]').forEach(b => b.onclick = async () => {
    const o = db.orders.find(x => sameId(x.id, b.dataset.del));
    if (!o || !confirm(`წაიშალოს შეკვეთა ${o.number == null ? `(${fmtDate(o.date)}, უნომრო)` : `№${o.number}`}? ამ მოქმედებას ვეღარ გააუქმებთ.`)) return;
    // ოპტიმისტურად: ბარათი მაშინვე ქრება; შეცდომისას ბრუნდება
    if (sameId(editingId, o.id)) resetForm();
    db.orders = db.orders.filter(x => !sameId(x.id, o.id)); renderOrders();
    toast(o.number == null ? 'შეკვეთა წაიშალა.' : `შეკვეთა №${o.number} წაიშალა.`);
    try {
      await api(`orders/${o.id}`, { method: 'DELETE' });
    } catch (err) {
      if (err.status === 404) return;
      if (!db.orders.some(x => sameId(x.id, o.id))) db.orders.push(o);
      renderCurrent(); toast(`შეკვეთა ვერ წაიშალა: ${err.message}`);
    }
  });
  markEditing();
}
$('#search').addEventListener('input', renderOrders);

/* ---------- ჩამოწერა ---------- */
const stemsOf = r => r.items.reduce((t, i) => t + i.qty, 0);
const REASONS = { dried: 'გამხმარი', damaged: 'დაზიანებული', other: 'სხვა' };
function resetWoForm() {
  $('#wo-form').reset();
  $('#w-date').value = toDateInput(new Date());
  $('#w-rows').innerHTML = '';
  $('#err-w-rows').textContent = '';
  addRow('', 1, '', $('#w-rows'));
}
$('#btn-w-add-row').onclick = () => addRow('', 1, '', $('#w-rows'));

let woSaving = false;
$('#wo-form').addEventListener('submit', async e => {
  e.preventDefault();
  if (woSaving) return;
  $('#err-w-rows').textContent = '';
  const items = collectItems($('#w-rows'));
  if (!items.length) {
    $('#err-w-rows').textContent = 'დაამატეთ ერთი ყვავილი მაინც.';
    $('#err-w-rows').scrollIntoView({ block: 'center', behavior: 'smooth' });
    return;
  }
  const data = {
    date: $('#w-date').value || toDateInput(new Date()),
    reason: $('input[name=w-reason]:checked')?.value || 'other',
    note: $('#w-note').value.trim(),
    items,
  };
  const btn = $('#btn-w-save'), label = btn.textContent;
  woSaving = true; btn.disabled = true; btn.textContent = 'ინახება…';
  try {
    const { writeoff } = await api('writeoffs', { method: 'POST', body: data });
    db.writeoffs.push(writeoff);
    const n = writeoff.items.reduce((t, i) => t + i.qty, 0);
    toast(`ჩამოიწერა ${n} ღერო.`);
    resetWoForm(); renderWriteOffs();
  } catch (err) { toast(err.message); }
  woSaving = false; btn.disabled = false; btn.textContent = label;
});

function renderWriteOffs() {
  const list = db.writeoffs.filter(w => woRange.has(w)).sort((a, b) => dayOf(b.date).localeCompare(dayOf(a.date)) || b.id - a.id);
  if (!list.length) {
    $('#writeoffs').innerHTML = db.writeoffs.length ? empty('🗓️', 'ამ პერიოდში ჩამოწერა არ არის.') : empty('🍂', 'ჩამოწერილი ყვავილები ჯერ არ არის.');
    return;
  }
  $('#writeoffs').innerHTML = list.map(w => {
    const stems = w.items.reduce((s, i) => s + i.qty, 0);
    return `
    <article class="card order wo">
      <div class="card-h">
        <div class="num"><span class="reason r-${esc(w.reason)}">${esc(REASONS[w.reason] || REASONS.other)}</span></div>
        <div class="price neg">−${stems} ღერო</div>
      </div>
      <div class="meta"><span><svg class="ic"><use href="#i-cal"/></svg>${fmtDate(w.date)}</span>${whoLine(w)}</div>
      <ul class="items">${w.items.map(i => `<li>${esc(flowerName(i.flowerId) || i.name)}<b>${i.qty}</b></li>`).join('')}</ul>
      ${w.note ? `<div class="note"><svg class="ic"><use href="#i-note"/></svg><span>${esc(w.note)}</span></div>` : ''}
      ${can.del(w) ? `<div class="card-a">
        <button class="btn danger sm" data-wdel="${w.id}"><svg class="ic"><use href="#i-trash"/></svg>წაშლა</button>
      </div>` : ''}
    </article>`;
  }).join('');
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

/* ---------- დაფა (Kanban) ---------- */
const BOARD = { who: 'all', shop: 'all', date: 'current', day: '', ready: false };
const WHO_OPTS = [['all', 'ყველა'], ['mine', 'ჩემი']];
const SHOP_OPTS = [['all', 'ყველა მაღაზია'], ['mono', 'Mono Flowers'], ['friends', 'Friends Flower Shop']];
function chipsHtml(opts, cur) {
  return opts.map(([k, t]) => `<button type="button" class="chip${k === cur ? ' active' : ''}" role="tab" aria-selected="${k === cur}" data-k="${k}">${t}</button>`).join('');
}
function ensureBoardUI() {
  if (BOARD.ready) return;
  BOARD.ready = true;
  BOARD.shop = ME && ME.shop !== 'both' ? ME.shop : 'all';     // თანამშრომლის მაღაზია — ნაგულისხმევი ფილტრი
  const bind = (el, key, opts) => {
    el.innerHTML = chipsHtml(opts, BOARD[key]);
    el.addEventListener('click', e => {
      const b = e.target.closest('.chip'); if (!b) return;
      BOARD[key] = b.dataset.k; el.innerHTML = chipsHtml(opts, BOARD[key]); renderBoard();
    });
  };
  bind($('#bf-who'), 'who', WHO_OPTS);
  bind($('#bf-shop'), 'shop', SHOP_OPTS);
  $('#bf-date').addEventListener('change', e => {
    BOARD.date = e.target.value;
    $('#bf-day-wrap').hidden = BOARD.date !== 'day';
    if (BOARD.date === 'day' && !$('#bf-day').value) $('#bf-day').value = toDateInput(new Date());
    BOARD.day = $('#bf-day').value; renderBoard();
  });
  $('#bf-day').addEventListener('change', e => { BOARD.day = e.target.value; renderBoard(); });
  $('#board-note').addEventListener('click', e => {
    if (!e.target.closest('[data-showall]')) return;
    BOARD.date = 'all'; $('#bf-date').value = 'all'; $('#bf-day-wrap').hidden = true; renderBoard();
  });
  const board = $('#board');
  board.addEventListener('click', e => {
    const mv = e.target.closest('[data-move]'), tk = e.target.closest('[data-take]');
    if (mv) { setOrder(mv.dataset.move, { status: mv.dataset.to }); return; }
    if (tk) { setOrder(tk.dataset.take, { assigneeId: ME.id }); return; }
    const card = e.target.closest('.bcard'); if (card) openOrder(card.dataset.id);
  });
  // კომპიუტერზე ბარათის გადათრევა სვეტზე (ტელეფონზე — ღილაკებით)
  let dragId = null;
  board.addEventListener('dragstart', e => { const c = e.target.closest('.bcard'); if (!c) return; dragId = c.dataset.id; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', dragId); c.classList.add('dragging'); });
  board.addEventListener('dragend', e => { dragId = null; $$('.bcard.dragging, .bcol.drop', board).forEach(x => x.classList.remove('dragging', 'drop')); });
  board.addEventListener('dragover', e => {
    const col = e.target.closest('.bcol'); if (!col || dragId == null) return;
    const o = db.orders.find(x => sameId(x.id, dragId));
    if (o && canMove(o, col.dataset.st)) { e.preventDefault(); $$('.bcol.drop', board).forEach(x => x !== col && x.classList.remove('drop')); col.classList.add('drop'); }
  });
  board.addEventListener('drop', e => {
    const col = e.target.closest('.bcol'); if (!col || dragId == null) return;
    e.preventDefault(); const id = dragId; dragId = null; col.classList.remove('drop');
    setOrder(id, { status: col.dataset.st });
  });
  // ფერები (ვადა ახლოვდება / გადაცდა) და სხვების ცვლილებები: ხილულ დაფას პერიოდულად ვაახლებთ
  setInterval(() => { if (document.body.dataset.view === 'board' && !document.hidden) { maybeSync(15000); renderBoard(); } }, 30000);
}
const boardCols = () => isRole('courier') ? COURIER_FROM : STATUSES;
function boardFilter() {
  const today = toDateInput(new Date());
  let hidden = 0;
  const list = db.orders.filter(o => {
    if (BOARD.who === 'mine' && o.assigneeId !== ME.id) return false;
    if (BOARD.shop !== 'all' && o.shop && o.shop !== BOARD.shop) return false;   // მაღაზიის გარეშე შეკვეთები ყველა ფილტრში ჩანს, რომ არავინ გამორჩეს
    const d = effDay(o);
    if (BOARD.date === 'today') return d === today;
    if (BOARD.date === 'tomorrow') { const t = new Date(); t.setDate(t.getDate() + 1); return d === toDateInput(t); }
    if (BOARD.date === 'day') return !BOARD.day || d === BOARD.day;
    if (BOARD.date === 'current' && isFinal(o.status) && d < today) { hidden++; return false; }   // დღეზე ძველი ჩაბარებული/გაუქმებული შეკვეთები დამალულია
    return true;
  });
  return { list, hidden };
}
const sortBoard = (st, a, b) => {
  if (isFinal(st)) return String(b.dueAt || '').localeCompare(String(a.dueAt || '')) || b.id - a.id;
  if (a.dueAt && b.dueAt) return a.dueAt.localeCompare(b.dueAt) || a.id - b.id;
  return a.dueAt ? -1 : b.dueAt ? 1 : a.id - b.id;
};
function bCard(o) {
  const next = nextOf(o);
  const stems = o.items.reduce((s, i) => s + i.qty, 0);
  const shown = o.items.slice(0, 3).map(i => `${esc(flowerName(i.flowerId) || i.name)} <b>×${i.qty}</b>`).join(' · ');
  const more = o.items.length > 3 ? ` <span class="more">+${o.items.length - 3}</span>` : '';
  const take = !o.assigneeId && !isFinal(o.status) && isRole('owner', 'manager', 'florist');
  return `<article class="bcard${isFinal(o.status) ? ' fin' : ''}" data-id="${o.id}" draggable="true">
    <div class="bc-h"><span class="bc-num${o.number == null ? ' no-num' : ''}">${numLabel(o)}</span>${dueChip(o)}</div>
    <div class="bc-items">${shown}${more}</div>
    ${delivLine(o)}
    <div class="bc-meta">
      ${o.assigneeName ? `<span class="asg">${avatar(o.assigneeName, o.assigneeId)}${esc(o.assigneeName)}</span>` : '<span class="asg none">შემსრულებელი არ არის</span>'}
      ${o.shop ? `<span class="shop-b">${esc(shopLabel(o.shop))}</span>` : ''}
      <span class="stems">${stems} ღერო</span>${o.price != null && o.price !== '' && !isRole('courier') ? `<span class="bc-price">${money(o.price)}</span>` : ''}
    </div>
    ${(take || (next && canMove(o, next))) ? `<div class="bc-a">
      ${take ? `<button type="button" class="btn ghost sm" data-take="${o.id}">ავიღებ</button>` : ''}
      ${next && canMove(o, next) ? `<button type="button" class="btn primary sm" data-move="${o.id}" data-to="${next}">${MOVE_KA[next]}<svg class="ic"><use href="#i-chev-r"/></svg></button>` : ''}
    </div>` : ''}
  </article>`;
}
function renderBoard() {
  ensureBoardUI(); renderWhoToday();
  const boardEl = $('#board'), left = boardEl.scrollLeft;
  const { list, hidden } = boardFilter();
  const note = $('#board-note');
  note.hidden = !hidden;
  if (hidden) note.innerHTML = `დამალულია დღეზე ძველი ჩაბარებული ან გაუქმებული შეკვეთა: ${hidden}. <button type="button" class="link" data-showall>ყველას ჩვენება</button>`;
  boardEl.innerHTML = boardCols().map(st => {
    const items = list.filter(o => o.status === st).sort((a, b) => sortBoard(st, a, b));
    return `<section class="bcol" data-st="${st}" aria-label="${STATUS_KA[st]}">
      <header class="bcol-h"><span class="dot st-${st}"></span><h3>${STATUS_KA[st]}</h3><span class="cnt">${items.length}</span></header>
      <div class="bcol-b">${items.map(bCard).join('') || '<p class="bcol-empty">შეკვეთა არ არის</p>'}</div>
    </section>`;
  }).join('');
  boardEl.scrollLeft = left;
}

// სტატუსის/შემსრულებლის ცვლილება: ბარათი მაშინვე გადაადგილდება, შეცდომისას ბრუნდება
async function setOrder(id, patch) {
  const o = db.orders.find(x => sameId(x.id, id)); if (!o) return;
  if (patch.status !== undefined && !canMove(o, patch.status)) { if (patch.status !== o.status) toast('ამ სტატუსზე გადაყვანის უფლება არ გაქვთ.'); return; }
  const prev = { ...o };
  if (patch.status !== undefined) o.status = patch.status;
  if (patch.assigneeId !== undefined) { o.assigneeId = patch.assigneeId; o.assigneeName = patch.assigneeId == null ? null : (db.team.find(t => t.id === patch.assigneeId)?.name || (patch.assigneeId === ME.id ? ME.name : null)); }
  if (patch.paid !== undefined) o.paid = patch.paid;
  refreshOrderViews();
  try {
    const { order } = await api(`orders/${id}`, { method: 'PATCH', body: patch });
    db.orders = db.orders.map(x => sameId(x.id, order.id) ? order : x);
    if (isRole('courier') && !COURIER_FROM.includes(order.status)) db.orders = db.orders.filter(x => !sameId(x.id, order.id)); // კურიერისთვის დასრულებული შეკვეთა ქრება
    toast(patch.status !== undefined ? `${numLabel(order)}: ${STATUS_KA[order.status]}.` : patch.paid !== undefined ? `${numLabel(order)}: ${order.paid ? 'გადახდილია' : 'გადასახდელია'}.` : patch.assigneeId == null ? 'შემსრულებელი მოიხსნა.' : `${numLabel(order)}: შემსრულებელი — ${order.assigneeName}.`);
  } catch (err) {
    Object.assign(o, prev);
    toast(err.message);
    if (err.status === 404) sync().catch(() => {});
  }
  refreshOrderViews();
}
function refreshOrderViews() {
  const v = document.body.dataset.view;
  if (v === 'board') renderBoard(); else if (v === 'orders') renderOrders(); else if (v === 'today') renderToday();
  if ($('#dlg-order').open) { renderOrderDialog(); loadHistory(); }
}

/* ---------- „დღეს“: პირადი მთავარი ეკრანი (ყველა როლისთვის) ---------- */
// მხოლოდ უკვე ჩატვირთულ მონაცემებს იყენებს (db.orders, db.tasks, db.cl, db.shifts) — ცალკე მოთხოვნა არ სჭირდება
const itemsLine = (o, n = 3) => o.items.slice(0, n).map(i => `${esc(flowerName(i.flowerId) || i.name)} <b>×${i.qty}</b>`).join(' · ') + (o.items.length > n ? ` <span class="more">+${o.items.length - n}</span>` : '');
const isLate = x => !!x.dueAt && Date.parse(x.dueEnd || x.dueAt) < Date.now();
const myShopFits = o => !ME || ME.shop === 'both' || !o.shop || o.shop === ME.shop;
function todayData() {
  const today = toDateInput(new Date());
  const open = db.orders.filter(o => !isFinal(o.status) && effDay(o) <= today);
  const byDue = (a, b) => sortBoard('new', a, b);
  const courier = isRole('courier');
  const orders = (courier ? open.filter(o => COURIER_FROM.includes(o.status)) : open.filter(o => o.assigneeId === ME.id)).sort(byDue);
  const free = courier ? [] : open.filter(o => !o.assigneeId && myShopFits(o)).sort(byDue);
  const tasks = db.tasks.filter(t => t.assigneeId === ME.id && t.status !== 'done' && (!t.dueAt || toDateInput(new Date(t.dueAt)) <= today))
    .sort((a, b) => (a.dueAt ? 0 : 1) - (b.dueAt ? 0 : 1) || String(a.dueAt || '').localeCompare(String(b.dueAt || '')) || a.id - b.id);
  const shop = isMgrRole() ? {
    total: db.orders.filter(o => effDay(o) === today && o.status !== 'cancelled').length,
    open: open.length, late: open.filter(isLate).length, free: open.filter(o => !o.assigneeId).length,
    tasksLate: db.tasks.filter(t => t.status !== 'done' && isLate(t)).length,
  } : null;
  // ვადაგადაცილებული პირველია: მენეჯერს ყველასი უჩანს, დანარჩენს — საკუთარი და თავისუფალი
  const lateO = (isMgrRole() ? open.filter(isLate) : [...orders, ...free].filter(isLate)).sort(byDue), lateT = tasks.filter(isLate);
  const ok = x => !isLate(x);
  return { lateO, lateT, orders: orders.filter(ok), free: free.filter(ok), tasks: tasks.filter(ok), shop };
}
function tdOrder(o, withDate = false) {
  const next = nextOf(o);
  const take = !o.assigneeId && o.status === 'new' && isRole('owner', 'manager', 'florist');   // ერთი ღილაკი: ჯერ აღება, მერე შემდეგი ეტაპი
  const btn = take ? `<button type="button" class="btn ghost sm" data-take="${o.id}">ავიღებ</button>`
    : next && canMove(o, next) ? `<button type="button" class="btn primary sm" data-move="${o.id}" data-to="${next}">${MOVE_KA[next]}<svg class="ic"><use href="#i-chev-r"/></svg></button>` : '';
  return `<article class="td-row${isLate(o) ? ' late' : ''}" data-oid="${o.id}">
    <div class="td-main">
      <div class="td-t"><b>${numLabel(o)}</b>${statusPill(o.status)}${dueChip(o)}${withDate && !o.dueAt ? `<span class="td-date">${fmtDate(o.date)}</span>` : ''}${o.shop ? `<span class="shop-b">${esc(SHOP_SHORT[o.shop] || '')}</span>` : ''}</div>
      <div class="td-s">${itemsLine(o) || '<span class="more">ყვავილები არ არის მითითებული</span>'}</div>
      ${delivLine(o)}
    </div>${btn}</article>`;
}
function renderToday() {
  if (!ME) return;
  ensureClUI(); renderWhoToday();
  const h = tbNow().getUTCHours();
  $('#td-hi').textContent = `${h >= 5 && h < 12 ? 'დილა მშვიდობისა' : h >= 18 ? 'საღამო მშვიდობისა' : 'გამარჯობა'}, ${ME.name}`;
  const now = new Date();
  $('#td-date').textContent = `${WEEKDAY_KA[now.getDay()]}, ${fmtDate(toDateInput(now))}`;
  const d = todayData(), courier = isRole('courier'), parts = [];
  const sec = (t, n, body, cls = '') => n ? parts.push(`<section class="td-sec ${cls}"><div class="td-h"><h3>${t}</h3><span class="cnt">${n}</span></div>${body}</section>`) : 0;
  const some = list => list.slice(0, 5).map(o => tdOrder(o)).join('') + (list.length > 5 ? `<button type="button" class="link td-more" data-go="orders">კიდევ ${list.length - 5}, ყველას ნახვა</button>` : '');
  const tl = list => list.length ? `<div class="tlist">${list.map(tCard).join('')}</div>` : '';
  sec('ვადაგადაცილებული', d.lateO.length + d.lateT.length, some(d.lateO) + tl(d.lateT), 'late');
  sec(courier ? 'მისატანი შეკვეთები' : 'ჩემი შეკვეთები', d.orders.length, d.orders.map(o => tdOrder(o)).join(''));
  sec('ჩემი დავალებები', d.tasks.length, tl(d.tasks));
  sec('შემსრულებლის გარეშე', d.free.length, some(d.free));
  if (!parts.length) parts.push('<p class="muted-card td-clear">ახლა გადაუდებელი არაფერია 🌷</p>');
  if (d.shop) parts.push(`<section class="card td-shop"><div class="td-h"><h3>მაღაზია დღეს</h3><button type="button" class="link" data-go="dash">დღის მიმოხილვა<svg class="ic"><use href="#i-chev-r"/></svg></button></div>
    <div class="dash-kpis"><div class="dash-kpi"><b>${d.shop.total}</b><span>დღის შეკვეთა</span></div><div class="dash-kpi"><b>${d.shop.open}</b><span>ღია</span></div>
    <div class="dash-kpi${d.shop.late ? ' bad' : ''}"><b>${d.shop.late}</b><span>გადაცდა</span></div><div class="dash-kpi${d.shop.free ? ' warn' : ''}"><b>${d.shop.free}</b><span>შემსრულებლის გარეშე</span></div></div>
    ${d.shop.tasksLate ? `<p class="dash-cmp">ვადაგადაცილებული დავალება: ${d.shop.tasksLate}</p>` : ''}</section>`);
  parts.push('<section class="cl-card" id="td-cl" aria-label="დღის ჩეკლისტები" hidden></section>');
  $('#today').innerHTML = parts.join('');
  renderChecklistCard();
}
(() => {
  const box = $('#today');
  box.addEventListener('click', e => {
    const mv = e.target.closest('[data-move]'), tk = e.target.closest('[data-take]'), go = e.target.closest('[data-go]');
    if (mv) { setOrder(mv.dataset.move, { status: mv.dataset.to }); return; }
    if (tk) { setOrder(tk.dataset.take, { assigneeId: ME.id }); return; }
    if (go) { show(go.dataset.go); return; }
    if (e.target.closest('[data-fold]')) { CL.open = !CL.open; renderChecklistCard(); return; }
    const dn = e.target.closest('[data-done]'); if (dn) { toggleDone(dn.dataset.done); return; }
    const run = e.target.closest('[data-run]'); if (run) { openChecklist(run.dataset.run); return; }
    const row = e.target.closest('[data-oid]'); if (row) { openOrder(row.dataset.oid); return; }
    const tc = e.target.closest('.tcard'); if (tc) openTask(tc.dataset.id);
  });
  // ვადები (წითელი/ნარინჯისფერი) დროსთან ერთად იცვლება
  setInterval(() => { if (ME && document.body.dataset.view === 'today' && !document.hidden) { maybeSync(30000); renderToday(); } }, 60000);
})();

/* ---------- შეკვეთის დეტალები და ისტორია ---------- */
let odId = null, odHist = null;
const fmtWhen = iso => { const d = new Date(iso); return isNaN(d) ? '' : `${d.getDate()} ${SHORT_M[d.getMonth()]}, ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
function histText(h) {
  const no = 'არ არის';
  if (h.kind === 'status') return h.from == null ? `შეიქმნა სტატუსით „${esc(STATUS_KA[h.to] || h.to)}“` : `სტატუსი: ${esc(STATUS_KA[h.from] || h.from)} → ${esc(STATUS_KA[h.to] || h.to)}`;
  if (h.kind === 'assignee') return `შემსრულებელი: ${esc(h.from || 'არავინ')} → ${esc(h.to || 'არავინ')}`;
  if (h.kind === 'due') return `დრო: ${esc(h.from ? fmtWhen(h.from) : no)} → ${esc(h.to ? fmtWhen(h.to) : no)}`;
  if (h.kind === 'paid') { const pl = v => v === '1' ? 'გადახდილია' : v === '0' ? 'გადასახდელია' : 'უცნობია'; return `გადახდა: ${pl(h.from)} → ${pl(h.to)}`; }
  if (h.kind === 'shop') return `მაღაზია: ${esc(shopLabel(h.from) || no)} → ${esc(shopLabel(h.to) || no)}`;
  return esc(h.kind);
}
function renderHistory() {
  const box = $('#od-hist'); if (!box) return;
  if (!odHist) { box.innerHTML = '<li class="meta">იტვირთება…</li>'; return; }
  box.innerHTML = odHist.length ? odHist.map(h => `<li><div class="h-t"><b>${esc(h.by || 'ავტომატიზაცია')}</b><small>${fmtWhen(h.at)}</small></div><div class="h-d">${histText(h)}</div></li>`).join('')
    : '<li class="meta">ისტორია ჯერ არ არის.</li>';
}
async function loadHistory() {
  const id = odId;
  try {
    const d = await apiRaw(`orders/${id}/history`, 'GET');
    if (id !== odId) return;
    odHist = d.history;
  } catch (e) { if (id !== odId) return; odHist = []; if (e.status !== 404) toast(e.message); }
  renderHistory();
}
function openOrder(id) {
  const o = db.orders.find(x => sameId(x.id, id)); if (!o) return;
  odId = o.id; odHist = null;
  renderOrderDialog(); renderHistory();
  $('#dlg-order').showModal();
  loadHistory();
}
// შეკვეთის ბარათი: მიტანა, მიმღები, შემკვეთი, ბარათის ტექსტი, გადახდა (ტელეფონზე შეხება რეკავს, მისამართი რუკაზე იხსნება)
function orderDetails(o) {
  const person = (n, p) => [n ? esc(n) : '', p ? `<a href="${telHref(p)}" class="tel"><svg class="ic"><use href="#i-phone"/></svg>${esc(p)}</a>` : ''].filter(Boolean).join(' ');
  const row = (icon, label, html) => `<div class="odd-row"><svg class="ic"><use href="#${icon}"/></svg><div><small>${label}</small><div>${html}</div></div></div>`;
  const rows = [];
  if (o.delivery === 'pickup') rows.push(row('i-gift', 'მიტანა', 'თვითგატანა: მომხმარებელი თავად წაიღებს'));
  else if (o.delivery === 'delivery' || o.address || o.recipientName || o.recipientPhone) {
    rows.push(row('i-pin', 'მისამართი', o.address ? `<a href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(o.address)}" target="_blank" rel="noopener">${esc(o.address)}</a>` : '<span class="mu">მისამართი არ არის მითითებული</span>'));
    if (o.recipientName || o.recipientPhone) rows.push(row('i-user', 'მიმღები', person(o.recipientName, o.recipientPhone)));
  }
  if (o.customerName || o.customerPhone) rows.push(row('i-user', 'შემკვეთი', person(o.customerName, o.customerPhone)));
  if (o.cardText) rows.push(row('i-gift', 'ბარათის ტექსტი', `<p class="od-cardtx">${esc(o.cardText)}</p>`));
  const paid = o.paid === true ? '<span class="paid-b yes">გადახდილია</span>' : o.paid === false ? '<span class="paid-b no">გადასახდელია</span>' : '<span class="paid-b">გადახდა არ არის მონიშნული</span>';
  const toggle = can.write ? (o.paid === true ? '<button type="button" class="btn ghost sm" data-paid="0">გადასახდელად მონიშვნა</button>' : '<button type="button" class="btn ghost sm" data-paid="1">გადახდილად მონიშვნა</button>') : '';
  return `${rows.length ? `<div class="od-sec">მომხმარებელი და მიტანა</div><div class="odd">${rows.join('')}</div>` : ''}
    <div class="od-paid">${paid}${toggle}</div>`;
}
function renderOrderDialog() {
  const o = db.orders.find(x => sameId(x.id, odId));
  if (!o) { $('#dlg-order').close(); return; }
  $('#od-title').textContent = o.number == null ? 'უნომრო შეკვეთა' : `შეკვეთა №${o.number}`;
  const moves = (isRole('courier') ? COURIER_TO : STATUSES).filter(st => canMove(o, st) || st === o.status);
  const showMoves = isRole('courier') ? COURIER_FROM.includes(o.status) : can.write;
  const wide = isRole('owner', 'manager');
  const asgSel = wide ? `<select id="od-asg" aria-label="შემსრულებელი"><option value="">არავინ</option>${db.team.map(t => `<option value="${t.id}"${t.id === o.assigneeId ? ' selected' : ''}>${esc(t.name)}</option>`).join('')}${o.assigneeId && !db.team.some(t => t.id === o.assigneeId) ? `<option value="${o.assigneeId}" selected>${esc(o.assigneeName || '—')}</option>` : ''}</select>` : '';
  const mine = o.assigneeId === ME.id;
  $('#od-body').innerHTML = `
    <div class="od-top">${statusPill(o.status)}${dueChip(o)}${o.shop ? `<span class="shop-b">${esc(shopLabel(o.shop))}</span>` : ''}</div>
    <div class="meta"><span><svg class="ic"><use href="#i-cal"/></svg>${fmtDate(o.date)}</span><span class="stems">${o.items.reduce((s, i) => s + i.qty, 0)} ღერო</span>${o.price != null && o.price !== '' && !isRole('courier') ? `<span class="price-s">${money(o.price)}</span>` : ''}${whoLine(o)}</div>
    <ul class="items">${o.items.map(i => `<li>${esc(flowerName(i.flowerId) || i.name)}<b>${i.qty}</b></li>`).join('')}</ul>
    ${o.note ? `<div class="note"><svg class="ic"><use href="#i-note"/></svg><span>${esc(o.note)}</span></div>` : ''}
    ${orderDetails(o)}
    ${showMoves && moves.length ? `<div class="od-sec">სტატუსი</div><div class="od-status">${moves.map(st => `<button type="button" class="stb st-${st}${st === o.status ? ' on' : ''}" data-st="${st}"${st === o.status ? ' disabled' : ''}>${STATUS_KA[st]}</button>`).join('')}</div>` : ''}
    <div class="od-sec">შემსრულებელი</div>
    ${wide ? asgSel
      : isRole('florist') ? `<div class="od-asg">${o.assigneeName ? `<span class="asg">${avatar(o.assigneeName, o.assigneeId)}${esc(o.assigneeName)}</span>` : '<span class="asg none">არავინ</span>'}
          ${!mine ? '<button type="button" class="btn ghost sm" data-take>ავიღებ</button>' : '<button type="button" class="btn ghost sm" data-release>მოვიხსენი</button>'}</div>`
      : `<div class="od-asg">${o.assigneeName ? `<span class="asg">${avatar(o.assigneeName, o.assigneeId)}${esc(o.assigneeName)}</span>` : '<span class="asg none">არავინ</span>'}</div>`}
    <div class="od-sec">ისტორია</div>
    <ul class="hist" id="od-hist"></ul>
    <button type="button" class="btn ghost full" id="od-chat"><svg class="ic"><use href="#i-chat"/></svg><span>საუბარი</span></button>
    ${can.write ? '<button type="button" class="btn ghost full" data-edit-order><svg class="ic"><use href="#i-edit"/></svg>რედაქტირება</button>' : ''}`;
  renderOrderChatBtn();
}
$('#od-body').addEventListener('click', e => {
  const st = e.target.closest('[data-st]'), tk = e.target.closest('[data-take]'), rl = e.target.closest('[data-release]'), ed = e.target.closest('[data-edit-order]'), pd = e.target.closest('[data-paid]');
  if (pd) setOrder(odId, { paid: pd.dataset.paid === '1' });
  else if (st && !st.disabled) setOrder(odId, { status: st.dataset.st });
  else if (tk) setOrder(odId, { assigneeId: ME.id });
  else if (rl) setOrder(odId, { assigneeId: null });
  else if (ed) { const id = odId; $('#dlg-order').close(); startEdit(id); }
});
$('#od-body').addEventListener('change', e => {
  if (e.target.id === 'od-asg') setOrder(odId, { assigneeId: e.target.value ? Number(e.target.value) : null });
});

/* ---------- დავალებები ---------- */
const T_STATUS_KA = { todo: 'გასაკეთებელი', doing: 'მუშავდება', done: 'შესრულებულია' };
const PRIO_KA = { normal: 'ჩვეულებრივი', important: 'მნიშვნელოვანი', urgent: 'სასწრაფო' };
const PRIO_RANK = { urgent: 0, important: 1, normal: 2 };
const isMgrRole = () => isRole('owner', 'manager');
// უფლებები სერვერზეც მოწმდება (functions/_lib/tasks.js); აქ მხოლოდ ზედმეტი ღილაკები იმალება
const shopFits = t => !t.shop || ME.shop === 'both' || ME.shop === t.shop;
const canChangeT = t => isMgrRole() || t.assigneeId === ME.id || (t.assigneeId == null && shopFits(t));
const canEditT = t => isMgrRole() || (t.cb === ME.id && t.assigneeId === ME.id);
const canDeleteT = t => isMgrRole() || t.cb === ME.id;
const taskById = id => db.tasks.find(x => sameId(x.id, id));
const replaceTask = t => { db.tasks = db.tasks.some(x => sameId(x.id, t.id)) ? db.tasks.map(x => sameId(x.id, t.id) ? t : x) : [t, ...db.tasks]; };
const dropTask = id => { db.tasks = db.tasks.filter(x => !sameId(x.id, id)); };
const taskUrl = (tid, pid) => `/api/tasks/${tid}/photos/${pid}`;
const TF = { who: 'all', shop: 'all', ready: false, open: { late: true, today: true, future: true, done: false } };

// ჩანართის ნიშანი: ჩემი ღია დავალებების რაოდენობა; წითელია, თუ რომელიმე ვადაგადაცილებულია
function updateTaskBadge() {
  const b = $('#tasks-badge'); if (!b || !ME) return;
  const mine = db.tasks.filter(t => t.assigneeId === ME.id && t.status !== 'done');
  const late = mine.filter(t => t.dueAt && Date.parse(t.dueAt) < Date.now()).length;
  b.hidden = !mine.length; b.textContent = mine.length > 99 ? '99+' : String(mine.length); b.classList.toggle('late', late > 0);
  const tab = $('.tab[data-view=tasks]');
  if (tab) tab.setAttribute('aria-label', mine.length ? `დავალებები: ღია ${mine.length}${late ? `, ვადაგადაცილებული ${late}` : ''}` : 'დავალებები');
}
setInterval(() => { if (ME) updateTaskBadge(); }, 60000);   // ვადა გადაცდა → ნიშანი წითლდება
function ensureTasksUI() {
  if (TF.ready) return;
  TF.ready = true;
  TF.who = isMgrRole() ? 'all' : 'mine';                          // თანამშრომელს თავიდან მისი დავალებები ჩანს
  TF.shop = ME && ME.shop !== 'both' ? ME.shop : 'all';           // მაღაზიის ფილტრი — თანამშრომლის მაღაზია
  const bind = (el, key, opts) => {
    el.innerHTML = chipsHtml(opts, TF[key]);
    el.addEventListener('click', e => { const b = e.target.closest('.chip'); if (!b) return; TF[key] = b.dataset.k; el.innerHTML = chipsHtml(opts, TF[key]); renderTasks(); });
  };
  bind($('#tf-who'), 'who', WHO_OPTS); bind($('#tf-shop'), 'shop', SHOP_OPTS);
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
    if (isMgrRole() && TF.who === 'mine') body.assigneeId = ME.id;
    if (TF.shop !== 'all') body.shop = TF.shop;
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
    if (TF.shop !== 'all' && t.shop && t.shop !== TF.shop) continue;       // მაღაზიის გარეშე დავალებები ყველა ფილტრში ჩანს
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
        ${t.shop ? `<span class="shop-b">${esc(shopLabel(t.shop))}</span>` : ''}
        ${t.photoRequired ? `<span class="mini${t.photos ? ' ok' : ''}" title="ფოტო სავალდებულოა"><svg class="ic"><use href="#i-cam"/></svg>${t.photos ? t.photos : ''}</span>` : (t.photos ? `<span class="mini"><svg class="ic"><use href="#i-cam"/></svg>${t.photos}</span>` : '')}
        ${t.comments ? `<span class="mini"><svg class="ic"><use href="#i-note"/></svg>${t.comments}</span>` : ''}
        ${t.orderId ? `<span class="mini">შეკვეთა${t.orderNumber != null ? ' №' + t.orderNumber : ''}</span>` : ''}
        ${done && t.doneByName ? `<span class="mini">შეასრულა: ${esc(t.doneByName)}</span>` : ''}
      </div>
    </div>
  </article>`;
}
function renderTasks() {
  ensureTasksUI(); ensureClUI(); updateTaskBadge(); renderWhoToday(); renderChecklistCard();
  const g = taskGroups(), box = $('#tasks');
  const total = TGROUPS.reduce((s, [k]) => s + g[k].length, 0);
  box.innerHTML = total ? TGROUPS.filter(([k]) => g[k].length).map(([k, title]) =>
    `<details class="tgroup g-${k}" data-g="${k}"${TF.open[k] ? ' open' : ''}><summary><h3>${title}</h3><span class="cnt">${g[k].length}</span></summary><div class="tlist">${g[k].map(tCard).join('')}</div></details>`).join('')
    : `<p class="muted-card">${TF.who === 'mine' ? 'შენი დავალება ჯერ არ არის.' : 'დავალება ჯერ არ არის.'}</p>`.replace('შენი', 'თქვენი');
  const free = TF.who === 'mine' ? db.tasks.filter(t => t.status !== 'done' && t.assigneeId == null && shopFits(t) && (TF.shop === 'all' || !t.shop || t.shop === TF.shop)).length : 0;
  const note = $('#tasks-note'); note.hidden = !free;
  if (free) note.innerHTML = `თავისუფალი დავალება, რომლის აღებაც შეგიძლიათ: ${free}. <button type="button" class="link" data-showall>ყველას ჩვენება</button>`;
}
function refreshTaskViews() {
  updateTaskBadge();
  if (document.body.dataset.view === 'tasks') renderTasks(); else if (document.body.dataset.view === 'today') renderToday();
  if ($('#dlg-task').open) renderTaskDialog();
}

// ცვლილება (სტატუსი / „ავიღებ“ / „მოვიხსენი“): სია მაშინვე იცვლება, შეცდომისას ბრუნდება
async function setTask(id, patch) {
  const t = taskById(id); if (!t) return false;
  const prev = { ...t };
  if (patch.status !== undefined) {
    t.status = patch.status;
    if (patch.status === 'done') { t.doneBy = ME.id; t.doneByName = ME.name; t.doneAt = new Date().toISOString(); } else { t.doneBy = null; t.doneByName = null; t.doneAt = null; }
    if (patch.status === 'doing' && t.assigneeId == null && !isMgrRole() && patch.assigneeId === undefined) { t.assigneeId = ME.id; t.assigneeName = ME.name; }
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
async function prepPhoto(file) {
  const type = guessType(file) || 'image/jpeg', name = file.name || 'photo.jpg';
  if (!type.startsWith('image/') || /svg|xml/.test(type)) throw new Error('ეს ფაილი ფოტო არ არის.');
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImg(url), w = img.naturalWidth, h = img.naturalHeight, k = Math.min(1, 1600 / Math.max(w, h));
    if (k < 1 || file.size > 1.5 * 1024 * 1024 || /hei[cf]/.test(type)) {
      const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.82));
      if (blob) return { blob, type: 'image/jpeg', name: name.replace(/\.[^.]+$/, '') + '.jpg', w: c.width, h: c.height };
    }
    return { blob: file, type, name, w, h };
  } catch {
    if (file.size > 25 * 1024 * 1024) throw new Error('ფოტო ძალიან დიდია (მაქსიმუმ 25 MB).');
    return { blob: file, type, name, w: null, h: null };
  } finally { URL.revokeObjectURL(url); }
}
async function sendTaskPhoto(id, file, commentId) {
  const p = await prepPhoto(file);
  const q = new URLSearchParams({ name: p.name, type: p.type, w: p.w || '', h: p.h || '' }); if (commentId) q.set('commentId', commentId);
  return (await xhrSend('POST', `/api/tasks/${id}/photos?${q}`, p.blob, { 'content-type': p.type })).photo;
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
const showPhoto = url => { $('#ph-img').src = url; $('#dlg-photo').showModal(); };
$('#dlg-photo').addEventListener('click', e => { if (e.target === $('#dlg-photo') || e.target === $('.ph-box', $('#dlg-photo'))) $('#dlg-photo').close(); });
$('#dlg-photo').addEventListener('close', () => { $('#ph-img').removeAttribute('src'); });

/* ---------- დავალების დეტალები, კომენტარები ---------- */
const TD = { id: null, photos: [], comments: [], loaded: false, pend: [] };
const photoThumbs = (tid, list) => list.map(p => `<button type="button" class="pth" data-photo="${p.id}" aria-label="ფოტოს გახსნა"><img loading="lazy" decoding="async" alt="" src="${taskUrl(tid, p.id)}"></button>`).join('');
function openTask(id) {
  const t = taskById(id); if (!t) return;
  TD.id = t.id; TD.photos = []; TD.comments = []; TD.loaded = false; clearPending();
  $('#td-ctext').value = ''; $('#td-ctext').style.height = '';
  renderTaskDialog(); $('#dlg-task').showModal(); loadTaskDetail();
}
async function loadTaskDetail() {
  const id = TD.id;
  try {
    const d = await apiRaw(`tasks/${id}`, 'GET');
    if (id !== TD.id) return;
    TD.photos = d.photos; TD.comments = d.comments; TD.loaded = true; replaceTask(d.task); updateTaskBadge();
    if (document.body.dataset.view === 'tasks') renderTasks();
  } catch (e) {
    if (id !== TD.id) return;
    if (e.status === 404) { dropTask(id); toast(e.message); $('#dlg-task').close(); refreshTaskViews(); return; }
    TD.loaded = true; toast(e.message);
  }
  renderTaskDialog();
}
function renderTaskDialog() {
  const t = taskById(TD.id);
  if (!t) { $('#dlg-task').close(); return; }
  $('#td-title').textContent = t.title;
  const can = canChangeT(t), mgr = isMgrRole(), mine = t.assigneeId === ME.id;
  const direct = TD.photos.filter(p => !p.commentId);
  const asgSel = `<select id="td-asg" aria-label="შემსრულებელი"><option value="">ნებისმიერი${t.shop ? ' (მაღაზიაში)' : ''}</option>${db.team.map(m => `<option value="${m.id}"${m.id === t.assigneeId ? ' selected' : ''}>${esc(m.name)}</option>`).join('')}${t.assigneeId && !db.team.some(m => m.id === t.assigneeId) ? `<option value="${t.assigneeId}" selected>${esc(t.assigneeName || '—')}</option>` : ''}</select>`;
  const asgView = t.assigneeName ? `<span class="asg">${avatar(t.assigneeName, t.assigneeId)}${esc(t.assigneeName)}</span>` : '<span class="asg none">ნებისმიერი</span>';
  const canTake = !mgr && can && !mine && t.assigneeId == null, canRelease = !mgr && mine;
  const ord = t.orderId ? db.orders.find(o => sameId(o.id, t.orderId)) : null;
  $('#td-main').innerHTML = `
    <div class="od-top"><span class="st st-${t.status}">${T_STATUS_KA[t.status]}</span>${t.priority !== 'normal' ? `<span class="prio ${t.priority}">${PRIO_KA[t.priority]}</span>` : ''}${dueChip(t)}${t.shop ? `<span class="shop-b">${esc(shopLabel(t.shop))}</span>` : ''}</div>
    ${t.description ? `<div class="note"><svg class="ic"><use href="#i-note"/></svg><span>${esc(t.description)}</span></div>` : ''}
    <div class="meta">
      ${t.cbn ? `<span class="who"><svg class="ic"><use href="#i-user"/></svg>დაამატა: ${esc(t.cbn)}</span>` : ''}
      ${t.orderId ? (ord ? `<button type="button" class="link" data-order="${t.orderId}">შეკვეთა ${numLabel(ord)}</button>` : `<span>შეკვეთა${t.orderNumber != null ? ' №' + t.orderNumber : ''}</span>`) : ''}
      ${t.status === 'done' && t.doneByName ? `<span class="who">შეასრულა: ${esc(t.doneByName)}${t.doneAt ? ', ' + fmtWhen(t.doneAt) : ''}</span>` : ''}
    </div>
    ${t.photoRequired ? `<div class="proof ${t.photos ? 'ok' : ''}"><svg class="ic"><use href="#i-cam"/></svg><span>${t.photos ? 'ფოტო დართულია — დავალების დასრულება შეიძლება.' : 'ფოტო სავალდებულოა: ფოტოს გარეშე დავალებას ვერ მონიშნავთ შესრულებულად.'}</span></div>` : ''}
    ${can ? `<div class="td-actions">${t.status === 'done'
      ? '<button type="button" class="btn ghost full" data-reopen>თავიდან გახსნა</button>'
      : `<button type="button" class="btn primary full" data-complete><svg class="ic"><use href="#i-check"/></svg>შესრულებულია</button>`}</div>
    <div class="od-sec">სტატუსი</div>
    <div class="od-status">${['todo', 'doing', 'done'].map(s => `<button type="button" class="stb st-${s}${s === t.status ? ' on' : ''}" data-st="${s}"${s === t.status ? ' disabled' : ''}>${T_STATUS_KA[s]}</button>`).join('')}</div>` : ''}
    <div class="od-sec">შემსრულებელი</div>
    ${mgr ? asgSel : `<div class="od-asg">${asgView}${canTake ? '<button type="button" class="btn ghost sm" data-take>ავიღებ</button>' : ''}${canRelease ? '<button type="button" class="btn ghost sm" data-release>მოვიხსენი</button>' : ''}</div>`}
    <div class="od-sec">ფოტოები${direct.length ? ` · ${direct.length}` : ''}</div>
    ${direct.length ? `<div class="pgrid">${photoThumbs(t.id, direct)}</div>` : '<p class="meta">ფოტო ჯერ არ არის დართული.</p>'}
    ${can ? '<button type="button" class="btn ghost sm" data-addphoto><svg class="ic"><use href="#i-cam"/></svg>ფოტოს დამატება</button>' : ''}
    ${canEditT(t) || canDeleteT(t) ? `<div class="td-foot">${canEditT(t) ? '<button type="button" class="btn ghost sm" data-edit-task><svg class="ic"><use href="#i-edit"/></svg>რედაქტირება</button>' : ''}${canDeleteT(t) ? '<button type="button" class="btn danger sm" data-del-task><svg class="ic"><use href="#i-trash"/></svg>წაშლა</button>' : ''}</div>` : ''}`;
  $('#td-comments').innerHTML = !TD.loaded ? '<li class="meta">იტვირთება…</li>' : TD.comments.length ? TD.comments.map(c => {
    const ph = TD.photos.filter(p => p.commentId === c.id);
    return `<li data-cid="${c.id}"><div class="c-h">${avatar(c.by || '?', c.userId)}<b>${esc(c.by || '—')}</b><small>${fmtWhen(c.at)}</small>${c.userId === ME.id || isMgrRole() ? `<button type="button" class="c-del" data-cdel="${c.id}" aria-label="კომენტარის წაშლა"><svg class="ic"><use href="#i-x"/></svg></button>` : ''}</div>${c.text ? `<div class="c-t">${esc(c.text)}</div>` : ''}${ph.length ? `<div class="pgrid sm">${photoThumbs(t.id, ph)}</div>` : ''}</li>`;
  }).join('') : '<li class="meta">კომენტარი ჯერ არ არის.</li>';
}
$('#td-main').addEventListener('click', async e => {
  const t = taskById(TD.id); if (!t) return;
  const b = n => e.target.closest(n);
  if (b('[data-complete]')) { toggleDone(t.id); }
  else if (b('[data-reopen]')) setTask(t.id, { status: 'todo' });
  else if (b('[data-st]') && !b('[data-st]').disabled) { const s = b('[data-st]').dataset.st; if (s === 'done') toggleDone(t.id); else setTask(t.id, { status: s }); }
  else if (b('[data-take]')) setTask(t.id, { assigneeId: ME.id });
  else if (b('[data-release]')) setTask(t.id, { assigneeId: null });
  else if (b('[data-addphoto]')) askProof(t.id, false);
  else if (b('[data-photo]')) showPhoto(taskUrl(t.id, b('[data-photo]').dataset.photo));
  else if (b('[data-order]')) { $('#dlg-task').close(); openOrder(b('[data-order]').dataset.order); }
  else if (b('[data-edit-task]')) { $('#dlg-task').close(); openTaskForm(t); }
  else if (b('[data-del-task]')) {
    if (!confirm(`წავშალოთ დავალება „${t.title}“? კომენტარები და ფოტოებიც წაიშლება.`)) return;
    const id = t.id;
    try { await api(`tasks/${id}`, { method: 'DELETE' }); dropTask(id); $('#dlg-task').close(); refreshTaskViews(); toast('დავალება წაიშალა.'); }
    catch (err) { toast(err.message); if (err.status === 404) { dropTask(id); $('#dlg-task').close(); refreshTaskViews(); } }
  }
});
$('#td-main').addEventListener('change', e => { if (e.target.id === 'td-asg') setTask(TD.id, { assigneeId: e.target.value ? Number(e.target.value) : null }); });
$('#td-comments').addEventListener('click', async e => {
  const ph = e.target.closest('[data-photo]'); if (ph) { showPhoto(taskUrl(TD.id, ph.dataset.photo)); return; }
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
const orderOpt = o => `<option value="${o.id}">${esc(o.number != null ? '№' + o.number : 'უნომრო')} · ${esc(fmtDate(o.date))} · ${esc(STATUS_KA[o.status] || '')}</option>`;
function openTaskForm(t, pre = {}) {
  editingTask = t || null;
  $('#tf-title').textContent = t ? 'დავალების რედაქტირება' : 'ახალი დავალება';
  $('#tfm-title').value = t ? t.title : (pre.title || '');
  $('#tfm-desc').value = t ? t.description : '';
  $('#tfm-shop').value = t ? (t.shop || '') : (TF.shop !== 'all' ? TF.shop : (ME.shop !== 'both' && !isMgrRole() ? ME.shop : ''));
  $('#tfm-due').value = t ? toLocalInput(t.dueAt) : '';
  $('#tfm-prio').value = t ? t.priority : 'normal';
  $('#tfm-photo').checked = t ? t.photoRequired : false;
  const asg = $('#tfm-asg');
  if (isMgrRole()) {
    const list = db.team.map(m => `<option value="${m.id}">${esc(m.name)}</option>`).join('');
    const extra = t && t.assigneeId && !db.team.some(m => m.id === t.assigneeId) ? `<option value="${t.assigneeId}">${esc(t.assigneeName || '—')}</option>` : '';
    asg.innerHTML = `<option value="">ნებისმიერი (მაღაზიაში)</option>${list}${extra}`;
    asg.value = t ? (t.assigneeId == null ? '' : String(t.assigneeId)) : (TF.who === 'mine' ? String(ME.id) : '');
    asg.disabled = false;
  } else { asg.innerHTML = `<option value="${ME.id}">მე (${esc(ME.name)})</option>`; asg.value = String(ME.id); asg.disabled = true; }
  const ord = $('#tfm-order'), cur = t?.orderId;
  const list = db.orders.filter(o => !isFinal(o.status)).concat(db.orders.filter(o => isFinal(o.status)).slice(0, 30));
  if (cur && !list.some(o => sameId(o.id, cur))) { const o = db.orders.find(x => sameId(x.id, cur)); if (o) list.push(o); }
  ord.innerHTML = '<option value="">არ არის</option>' + list.map(orderOpt).join('') + (cur && !list.some(o => sameId(o.id, cur)) ? `<option value="${cur}">შეკვეთა${t.orderNumber != null ? ' №' + t.orderNumber : ''}</option>` : '');
  ord.value = cur ? String(cur) : '';
  $('#tfm-err').textContent = '';
  $('#dlg-taskform').showModal();
  if (!t) $('#tfm-title').focus();
}
$('#task-form').addEventListener('submit', async e => {
  e.preventDefault();
  const title = $('#tfm-title').value.trim(), err = $('#tfm-err');
  if (!title) { err.textContent = 'ჩაწერეთ დავალების სათაური.'; $('#tfm-title').focus(); return; }
  const body = { title, description: $('#tfm-desc').value.trim(), shop: $('#tfm-shop').value || null, dueAt: fromLocalInput($('#tfm-due').value), priority: $('#tfm-prio').value,
    photoRequired: $('#tfm-photo').checked, orderId: $('#tfm-order').value ? Number($('#tfm-order').value) : null };
  if (isMgrRole()) body.assigneeId = $('#tfm-asg').value ? Number($('#tfm-asg').value) : null;
  const btn = $('#tfm-save'); btn.disabled = true; err.textContent = '';
  try {
    const { task } = await api(editingTask ? `tasks/${editingTask.id}` : 'tasks', { method: editingTask ? 'PUT' : 'POST', body });
    replaceTask(task); $('#dlg-taskform').close(); refreshTaskViews();
    if (editingTask && document.body.dataset.view === 'tasks') { /* სია უკვე განახლდა */ }
    toast(editingTask ? 'დავალება განახლდა.' : 'დავალება დაემატა.');
    if (!editingTask) $('#tq-title').value = '';
  } catch (ex) { err.textContent = ex.message; } finally { btn.disabled = false; }
});

/* ---------- შეჯამება ---------- */
function flowerTotals(records) {
  const totals = new Map();
  records.forEach(o => o.items.forEach(i => {
    const name = flowerName(i.flowerId) || i.name;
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
  const orders = db.orders.filter(o => inRange(o) && o.status !== 'cancelled'); // გაუქმებული შეკვეთები არ ითვლება
  const wos = db.writeoffs.filter(inRange);
  if (!orders.length && !wos.length) { $('#summary').innerHTML = empty('🌱', 'ამ პერიოდში შეკვეთა და ჩამოწერა არ არის.'); return; }
  const sold = flowerTotals(orders), lost = flowerTotals(wos);
  const stems = sold.reduce((t, r) => t + r[1], 0);
  const lostStems = lost.reduce((t, r) => t + r[1], 0);
  const revenue = orders.reduce((t, o) => t + (o.price || 0), 0);
  $('#summary').innerHTML = `
    <div class="stats">
      <div class="stat"><b>${orders.length}</b><span>შეკვეთა</span></div>
      <div class="stat"><b>${stems}</b><span>ღერო</span></div>
      <div class="stat accent"><b>${revenue.toFixed(0)} ₾</b><span>შემოსავალი</span></div>
    </div>
    <h3 class="sec-h">გაყიდული</h3>
    ${sold.length ? barsCard(sold) : `<div class="card muted-card">ამ პერიოდში შეკვეთა არ არის.</div>`}
    <h3 class="sec-h">ჩამოწერილი${lostStems ? ` <span class="sec-n">${lostStems} ღერო</span>` : ''}</h3>
    ${lost.length ? barsCard(lost, 'loss') : `<div class="card muted-card">ამ პერიოდში ჩამოწერა არ არის.</div>`}`;
}


/* ---------- CSV ---------- */
$('#btn-csv').onclick = () => {
  const list = visibleOrders();
  if (!list.length) { toast(db.orders.length ? 'არჩეულ პერიოდში ჩამოსატვირთი შეკვეთა არ არის.' : 'ჩამოსატვირთი შეკვეთა ჯერ არ არის.'); return; }
  const head = ['შეკვეთის ნომერი', 'თარიღი', 'ყვავილი', 'რაოდენობა', 'ფასი (₾)', 'შენიშვნა', 'სტატუსი', 'გადახდა', 'შემკვეთი', 'შემკვეთის ტელეფონი', 'მიტანა', 'მიმღები', 'მიმღების ტელეფონი', 'მისამართი'];
  const paidKa = v => v === true ? 'გადახდილია' : v === false ? 'გადასახდელია' : '';
  const dlvKa = v => v === 'pickup' ? 'თვითგატანა' : v === 'delivery' ? 'მიტანა' : '';
  const cell = v => { const s = String(v ?? ''); return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const lines = [head.map(cell).join(',')];
  [...list].sort((a, b) => (a.number ?? Infinity) - (b.number ?? Infinity) || dayOf(a.date).localeCompare(dayOf(b.date))).forEach(o => {
    o.items.forEach((i, idx) => lines.push([
      o.number ?? '', dayOf(o.date),
      flowerName(i.flowerId) || i.name, i.qty, idx === 0 ? (o.price ?? '') : '', idx === 0 ? o.note : '', idx === 0 ? (STATUS_KA[o.status] || '') : '',
      ...(idx === 0 ? [paidKa(o.paid), o.customerName, o.customerPhone, dlvKa(o.delivery), o.recipientName, o.recipientPhone, o.address] : ['', '', '', '', '', '', '']),
    ].map(cell).join(',')));
  });
  const blob = new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `shekvetebi-${ordersRange.slug()}.csv`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};

/* ---------- საცავი (ფოტო/ვიდეო; ფაილები Cloudflare R2-ში ინახება) ---------- */
const MEDIA = { items: [], next: null, kind: '', stats: null, loaded: false, loading: false, at: 0, gen: 0, err: false };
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
  const gen = MEDIA.gen; MEDIA.loading = true; MEDIA.err = false;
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
    if (gen === MEDIA.gen) { MEDIA.loading = false; MEDIA.err = !MEDIA.loaded; toast(e.message); renderMedia(); }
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
    empty.textContent = MEDIA.err ? 'ჩატვირთვა ვერ მოხერხდა. გახსენით ეს ჩანართი თავიდან.' : !MEDIA.loaded ? 'იტვირთება…'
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
  if (it && it.kind === 'photo' && !img.dataset.fb && it.thumb) { img.dataset.fb = '1'; img.src = fileUrl(it); } else img.remove();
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
      if (x.status === 401) { clearCache(); location.href = '/login'; return reject(new ApiError('სესია ამოიწურა. შედით თავიდან.', 401)); }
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
  const dl = $('#v-dl'); dl.href = fileUrl(it, true); dl.setAttribute('download', it.name);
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
  if (!V.open) return;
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
  clearCache();
  try { await fetch('/api/logout', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', credentials: 'same-origin' }); } catch {}
  location.replace('/login');
}

/* ---------- ანგარიში: სათაური, როლები, პაროლის შეცვლა ---------- */
const initial = n => [...String(n || '?').trim()][0]?.toUpperCase() || '?';
function applyRole() {
  if (!ME) return;
  const meta = `${ROLE_KA[ME.role] || ME.role} · ${SHOP_KA[ME.shop] || ''}`;
  const rk = ROLE_KA[ME.role] || ME.role;
  $('#who-name').textContent = ME.name; $('#who-role').textContent = ME.name === rk ? '' : ` · ${rk}`; // „მფლობელი · მფლობელი“ არ გამოჩნდეს
  $('#who-av').textContent = initial(ME.name);
  $('#acct-av').textContent = initial(ME.name); $('#acct-name').textContent = ME.name; $('#acct-meta').textContent = ME.name === rk ? (SHOP_KA[ME.shop] || '') : meta;
  $('#btn-account').title = `${ME.name} · ${meta}`;
  $('#btn-acct-staff').hidden = !can.users;
  // ჩანართები: კურიერს მხოლოდ შეკვეთები (ნახვა)
  $$('.tab').forEach(t => { t.hidden = false; }); // „მეტი“ ყველას ჭირდება (განრიგი)
  updateTaskBadge();
  $('.tabbar').hidden = $$('.tab:not([hidden])').length < 2;
  $('#order-form').hidden = !can.write; $('#fab-new').hidden = !can.write;
  const cur = document.body.dataset.view;
  if ((cur === 'staff' && !can.users) || (cur === 'media' && !can.media) || ((cur === 'writeoff' || cur === 'summary') && !can.writeoffs) || (cur === 'dash' && !isMgrRole())) show('orders');
}
const dlgClose = d => d.close();
document.addEventListener('click', e => { const b = e.target.closest('[data-close]'); if (b) dlgClose(b.closest('dialog')); });
// ფონზე დაჭერით დახურვა
$$('dialog').forEach(d => d.addEventListener('click', e => { if (e.target === d) d.close(); }));
$('#btn-account').onclick = () => $('#dlg-account').showModal();
$('#btn-acct-logout').onclick = () => { $('#dlg-account').close(); doLogout(); };
$('#btn-acct-staff').onclick = () => { $('#dlg-account').close(); show('staff'); };
$('#staff-back').onclick = () => show('today');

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
    $('#dlg-chpw').close(); toast('პაროლი შეიცვალა.');
  } catch (ex) { err.textContent = ex.message; }
  setBusy(btn, false, 'შენახვა');
});

/* ---------- თანამშრომლები (მხოლოდ მფლობელი) ---------- */
const STAFF = { users: null, loading: false };
async function loadStaff() {
  if (STAFF.loading) return;
  STAFF.loading = true;
  try { STAFF.users = (await apiRaw('users', 'GET')).users; }
  catch (e) { STAFF.users = STAFF.users || []; toast(e.message); }
  STAFF.loading = false;
  renderStaff(true);
}
function renderStaff(fromLoad) {
  if (!fromLoad) loadBackups();
  const box = $('#staff-list');
  if (!STAFF.users) { box.innerHTML = empty('⏳', 'იტვირთება…'); if (!fromLoad) loadStaff(); return; }
  if (!fromLoad && !STAFF.loading) loadStaff(); // ყოველ გახსნაზე ფონური განახლება
  box.innerHTML = STAFF.users.map(u => `
    <article class="card user${u.active ? '' : ' off'}" data-id="${u.id}">
      <div class="card-h">
        <div class="num">${esc(u.name)}</div>
        <span class="role r-${esc(u.role)}">${esc(ROLE_KA[u.role] || u.role)}</span>
      </div>
      <div class="meta">
        <span><svg class="ic"><use href="#i-user"/></svg>${esc(u.login)}</span>
        <span>${esc(SHOP_KA[u.shop] || u.shop)}</span>
        ${u.id === ME.id ? '<span class="badge you">ეს თქვენ ხართ</span>' : ''}${u.active ? '' : '<span class="badge off">გათიშულია</span>'}
      </div>
      <div class="card-a">
        <button class="btn ghost sm" data-uedit="${u.id}"><svg class="ic"><use href="#i-edit"/></svg>რედაქტირება</button>
        ${u.id === ME.id ? '' : `<button class="btn ghost sm" data-ureset="${u.id}"><svg class="ic"><use href="#i-key"/></svg>პაროლი</button>
        <button class="btn ${u.active ? 'danger' : 'ghost'} sm" data-utoggle="${u.id}">${u.active ? 'გათიშვა' : 'გააქტიურება'}</button>`}
      </div>
    </article>`).join('') || empty('👥', 'თანამშრომლები ჯერ არ არის.');
}
/* ---------- სარეზერვო ასლები (მხოლოდ მფლობელი; „თანამშრომლების“ გვერდის ბოლოს) ---------- */
const BK = { data: null, loading: false };
const BK_KIND = { daily: 'დღიური', monthly: 'თვიური', manual: 'ხელით შექმნილი' };
async function loadBackups() {
  if (BK.loading) return;
  BK.loading = true;
  try { BK.data = await apiRaw('backups', 'GET'); }
  catch (e) { BK.data ||= { status: null, items: [] }; toast(e.message); }
  BK.loading = false;
  renderBackups();
}
function renderBackups() {
  const box = $('#backup-box');
  if (!BK.data) { box.innerHTML = '<p class="muted-card">იტვირთება…</p>'; return; }
  const s = BK.data.status, items = BK.data.items;
  const head = !s ? '<p class="bk-st">ასლი ჯერ არ შექმნილა. პირველი დღეს გაკეთდება.</p>'
    : s.ok ? `<p class="bk-st ok">ბოლო ასლი: ${esc(fmtWhen(s.at))} · ${esc(String(s.rows))} ჩანაწერი · ${esc(fmtSize(s.size))}</p>`
    : `<p class="bk-st err">ბოლო ასლი ვერ შეიქმნა (${esc(fmtWhen(s.at))}): ${esc(s.error || '')}</p>`;
  box.innerHTML = `<article class="card bk">${head}
    ${items.length ? `<ul class="bk-list">${items.slice(0, 8).map(i => `<li>
      <span class="bk-n">${esc(BK_KIND[i.kind] || i.kind)}<small>${esc(fmtWhen(i.at))} · ${esc(fmtSize(i.size))}</small></span>
      <a class="btn ghost sm" href="/api/backups/file?key=${encodeURIComponent(i.key)}" download><svg class="ic"><use href="#i-download"/></svg>ჩამოტვირთვა</a></li>`).join('')}</ul>
      ${items.length > 8 ? `<p class="bk-more">კიდევ ${items.length - 8} ძველი ასლი ინახება.</p>` : ''}` : ''}
    <div class="card-a"><button class="btn ghost sm" id="btn-backup-now">ასლის ახლავე შექმნა</button></div></article>`;
}
$('#backup-box').addEventListener('click', async e => {
  const btn = e.target.closest('#btn-backup-now');
  if (!btn || btn.disabled) return;
  btn.disabled = true; btn.textContent = 'იქმნება…';
  try { BK.data = await api('backups', { method: 'POST' }); toast('ასლი შეიქმნა.'); }
  catch (err) { toast(err.message); loadBackups(); }
  renderBackups();
});

const staffById = id => STAFF.users?.find(u => sameId(u.id, id));
const upsertStaff = u => { const i = STAFF.users.findIndex(x => x.id === u.id); if (i >= 0) STAFF.users[i] = u; else STAFF.users.push(u); };
const roleHint = () => { $('#u-role-hint').textContent = ROLE_HINT[$('#u-role').value] || ''; };
$('#u-role').addEventListener('change', roleHint);
let editingUser = null;
function openUserDialog(u) {
  editingUser = u || null;
  $('#user-form').reset(); $('#user-err').textContent = '';
  $('#user-title').textContent = u ? 'თანამშრომლის რედაქტირება' : 'თანამშრომლის დამატება';
  $('#u-pw-wrap').hidden = !!u;
  if (u) { $('#u-name').value = u.name; $('#u-login').value = u.login; $('#u-role').value = u.role; $('#u-shop').value = u.shop; }
  $('#u-role').disabled = !!u && u.id === ME.id;     // საკუთარ როლს ვერ შეიცვლით
  roleHint();
  $('#dlg-user').showModal();
}
$('#btn-user-add').onclick = () => openUserDialog(null);
$('#user-form').addEventListener('submit', async e => {
  e.preventDefault();
  const err = $('#user-err'), btn = $('#user-save'), name = $('#u-name').value.trim(), login = $('#u-login').value.trim().toLowerCase();
  err.textContent = '';
  if (!name) { err.textContent = 'ჩაწერეთ თანამშრომლის სახელი.'; return; }
  if (!/^[a-z0-9][a-z0-9._-]{2,31}$/.test(login)) { err.textContent = 'მომხმარებლის სახელი 3–32 სიმბოლოსგან უნდა შედგებოდეს: ლათინური ასოები, ციფრები, წერტილი, ტირე ან ქვედა ტირე.'; return; }
  const body = { name, login, role: $('#u-role').value, shop: $('#u-shop').value };
  if (!editingUser) {
    body.password = $('#u-pw').value;
    if (body.password.length < 8) { err.textContent = 'პაროლი მინიმუმ 8 სიმბოლოსგან უნდა შედგებოდეს.'; return; }
  }
  setBusy(btn, true, 'შენახვა');
  try {
    const { user } = editingUser ? await api(`users/${editingUser.id}`, { method: 'PUT', body }) : await api('users', { method: 'POST', body });
    upsertStaff(user);
    if (sameId(user.id, ME.id)) { ME = { ...ME, name: user.name, shop: user.shop, login: user.login }; applyRole(); saveCache(); }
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
    await api(`users/${resetFor.id}`, { method: 'PUT', body: { password: pw } });
    $('#dlg-reset').close(); toast(`„${resetFor.name}“ ახალი პაროლით შევა. ძველი სესიები დასრულდა.`);
  } catch (ex) { err.textContent = ex.message; }
  setBusy(btn, false, 'შენახვა');
});
$('#staff-list').addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.uedit) { const u = staffById(b.dataset.uedit); if (u) openUserDialog(u); }
  else if (b.dataset.ureset) {
    resetFor = staffById(b.dataset.ureset); if (!resetFor) return;
    $('#reset-form').reset(); $('#reset-err').textContent = ''; $('#reset-title').textContent = `პაროლის განახლება: ${resetFor.name}`;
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
const CL = { run: null, other: new Map(), log: [], busy: new Set(), proof: null, hist: { days: 7, runs: null, loading: false }, tpl: { list: null, editing: null, draft: null }, ready: false, open: false };
const SHOP_SHORT = { mono: 'Mono', friends: 'Friends' };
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

// ბარათის მწკრივის ქვედა ხაზი: გაფრთხილება — ჩიპით; ჩვეულებრივი ვადა — პატარა ტექსტით (ბარათი კომპაქტური რჩება)
const clRowNote = r => { const s = clState(r); return !s.text ? '' : s.cls ? `<span class="cl-meta">${clChip(r)}</span>` : `<span class="cl-win">${esc(s.text)}</span>`; };
// ბარათი „დავალებების“ ჩანართის თავში
// დღის ჩეკლისტების ბარათი: დავალებების ჩანართში (მისი მაღაზიის ფილტრით) და „დღეს“ ეკრანზე (თანამშრომლის მაღაზიით)
function renderChecklistCard() {
  fillClCard($('#cl-card'), TF.shop);
  fillClCard($('#td-cl'), ME && ME.shop !== 'both' ? ME.shop : 'all', true);
}
function fillClCard(box, shop, fold = false) {   // fold: „დღეს“ ეკრანზე ერთ ხაზად იკეცება
  if (!box) return;
  let runs = clRuns();
  if (shop !== 'all') runs = runs.filter(r => r.shop === shop);
  box.hidden = !runs.length;
  if (!runs.length) { box.innerHTML = ''; return; }
  const tot = runs.reduce((s, r) => s + r.total, 0), dn = runs.reduce((s, r) => s + r.done, 0), all = tot && dn === tot;
  const worst = runs.some(r => clState(r).cls === 'late') ? 'late' : runs.some(r => clState(r).cls === 'soon') ? 'soon' : all ? 'done' : '';
  box.className = `cl-card ${worst}${fold ? ' fold' : ''}`;
  if (fold && !CL.open) { box.innerHTML = `<button type="button" class="cl-fold" data-fold aria-expanded="false"><b>დღის ჩეკლისტები</b>${worst === 'late' ? '<span class="cl-late">ვადა გადაცდა</span>' : ''}<span class="cl-n">${dn}/${tot}</span><svg class="ic chev"><use href="#i-chev-r"/></svg></button>`; return; }
  box.innerHTML = `${fold ? `<button type="button" class="cl-fold open" data-fold aria-expanded="true"><b>დღის ჩეკლისტები</b><span class="cl-n">${dn}/${tot}</span><svg class="ic chev"><use href="#i-chev-r"/></svg></button>` : `<div class="cl-h"><h3><svg class="ic"><use href="#i-check"/></svg>დღის ჩეკლისტები</h3><span class="cl-n">${dn}/${tot}</span></div>`}
    <span class="cl-bar" role="progressbar" aria-valuemin="0" aria-valuemax="${tot}" aria-valuenow="${dn}"><i style="width:${tot ? Math.round(100 * dn / tot) : 0}%"></i></span>
    <div class="cl-rows">${runs.map(r => `<button type="button" class="cl-row ${clState(r).cls}" data-run="${r.id}">
      <span class="cl-top"><b>${esc(r.name)}</b><span class="shop-b">${esc(SHOP_SHORT[r.shop] || '')}</span><span class="cl-n">${r.done}/${r.total}</span><svg class="ic chev"><use href="#i-chev-r"/></svg></span>
      ${clBar(r)}${clRowNote(r)}</button>`).join('')}</div>`;
}
function ensureClUI() {
  if (CL.ready) return; CL.ready = true;
  $('#cl-card').addEventListener('click', e => { const b = e.target.closest('[data-run]'); if (b) openChecklist(b.dataset.run); });
  setInterval(() => { if (ME && ['tasks', 'today'].includes(document.body.dataset.view) && !document.hidden) renderChecklistCard(); if ($('#dlg-cl').open) renderChecklist(); }, 30000);   // ვადა გადაცდა → ფერი იცვლება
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
  $('#cl-sub').innerHTML = `<span class="shop-b">${esc(SHOP_KA[r.shop] || '')}</span><span class="cl-date">${esc(d)}</span>${clWindow(r) ? `<span class="cl-date">${esc(clWindow(r))}</span>` : ''}${clChip(r)}<span class="cl-n">${r.done}/${r.total}</span>`;
  const bar = $('#cl-bar'); bar.className = `cl-bar big ${clState(r).cls}`; bar.firstElementChild.style.width = clPct(r) + '%';
  bar.setAttribute('aria-valuenow', r.done); bar.setAttribute('aria-valuemax', r.total);
  const locked = !isMgrRole() && Math.abs((Date.parse(r.date) - Date.parse(today)) / 864e5) > 1;
  $('#cl-items').innerHTML = r.items.map(it => {
    const busy = CL.busy.has(it.id), need = it.photoRequired && !it.photos.length && !it.checked;
    const who = it.checked && it.at ? `<span class="cl-who">${avatar(it.by || '?', it.byId)}${esc(it.by || '')} · ${esc(fmtWhen(it.at))}</span>` : '';
    const ph = it.photos.length ? `<span class="cl-ph">${it.photos.map(pid => `<span class="cl-pw"><button type="button" class="pth" data-cph="${pid}" aria-label="ფოტოს გახსნა"><img loading="lazy" decoding="async" alt="" src="${clPhotoUrl(it.id, pid)}"></button>${locked || (it.checked && !isMgrRole()) ? '' : `<button type="button" class="cl-px" data-cpdel="${pid}" aria-label="ფოტოს წაშლა"><svg class="ic"><use href="#i-x"/></svg></button>`}</span>`).join('')}</span>` : '';
    return `<li class="cl-item${it.checked ? ' on' : ''}${need ? ' need' : ''}" data-id="${it.id}">
      <button type="button" class="cl-tap" data-ctoggle aria-pressed="${it.checked}"${busy || locked ? ' disabled' : ''}>
        <span class="cl-ck"><svg class="ic"><use href="#i-check"/></svg></span>
        <span class="cl-tx"><span class="cl-t">${esc(it.text)}</span>${it.photoRequired ? `<span class="cl-req${it.photos.length ? ' got' : ''}"><svg class="ic"><use href="#i-cam"/></svg>${it.photos.length ? 'ფოტო დართულია' : 'ფოტო სავალდებულოა'}</span>` : ''}${who}</span>
      </button>
      ${it.photoRequired || it.photos.length ? `<button type="button" class="cl-cam" data-ccam aria-label="ფოტოს დამატება"${locked || it.photos.length >= 10 ? ' hidden' : ''}><svg class="ic"><use href="#i-cam"/></svg></button>` : ''}
      ${ph}</li>`;
  }).join('') || '<li class="muted-card">პუნქტები არ არის.</li>';
  const lb = $('#cl-log-box'); lb.hidden = !isMgrRole() || !CL.log.length;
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
    if (CL.run === r.id && $('#dlg-cl').open) loadChecklistDetail();
  } catch (e) {
    const now = clLocate(iid); if (now) { Object.assign(now.it, prev); clRecount(now.r); }
    toast(e.message);
    if (e.status === 404 || e.status === 403) { maybeSync(0); }
  } finally { CL.busy.delete(iid); refreshClViews(); }
}
async function sendClPhoto(iid, file) {
  const p = await prepPhoto(file);
  const q = new URLSearchParams({ name: p.name, type: p.type, w: p.w || '', h: p.h || '' });
  return (await xhrSend('POST', `/api/checklists/items/${iid}/photos?${q}`, p.blob, { 'content-type': p.type })).photo;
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
  if (ph) { showPhoto(clPhotoUrl(iid, ph.dataset.cph)); return; }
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

/* --- ისტორია (მფლობელი/მენეჯერი) --- */
const DAY_OPTS = [['7', '7 დღე'], ['14', '14 დღე'], ['30', '30 დღე']];
function openClHistory() { CL.hist.runs = null; $('#clh-days').innerHTML = chipsHtml(DAY_OPTS, String(CL.hist.days)); renderClHistory(); $('#dlg-clhist').showModal(); loadClHistory(); }
$('#clh-days').addEventListener('click', e => { const b = e.target.closest('.chip'); if (!b) return; CL.hist.days = Number(b.dataset.k); $('#clh-days').innerHTML = chipsHtml(DAY_OPTS, b.dataset.k); CL.hist.runs = null; renderClHistory(); loadClHistory(); });
async function loadClHistory() {
  const days = CL.hist.days;
  try { const d = await apiRaw(`checklists/history?days=${days}`, 'GET'); if (days !== CL.hist.days) return; CL.hist.runs = d.runs; }
  catch (e) { if (days !== CL.hist.days) return; CL.hist.runs = []; toast(e.message); }
  renderClHistory();
}
const dayTitle = d => { const t = tbToday(); return d === t ? 'დღეს' : d === new Date(Date.parse(t + 'T00:00:00Z') - 864e5).toISOString().slice(0, 10) ? 'გუშინ' : fmtDate(d); };
function renderClHistory() {
  const box = $('#clh-list'), rs = CL.hist.runs;
  if (!rs) { box.innerHTML = empty('⏳', 'იტვირთება…'); return; }
  if (!rs.length) { box.innerHTML = empty('✅', 'ამ პერიოდში ჩეკლისტები ჯერ არ არის.'); return; }
  const by = new Map(); for (const r of rs) (by.get(r.date) || by.set(r.date, []).get(r.date)).push(r);
  box.innerHTML = [...by].map(([d, list]) => `<div class="od-sec">${esc(dayTitle(d))}</div><div class="clh-day">${list.map(r => {
    const st = clState({ ...r, start: null, total: r.total, done: r.done });
    return `<button type="button" class="cl-row ${st.cls}" data-hrun="${r.id}"><span class="cl-top"><b>${esc(r.name)}</b><span class="shop-b">${esc(SHOP_SHORT[r.shop] || '')}</span><span class="cl-n">${r.done}/${r.total}</span><svg class="ic chev"><use href="#i-chev-r"/></svg></span>${clBar(r)}<span class="cl-meta">${st.cls === 'done' ? `<span class="due done"><svg class="ic"><use href="#i-check"/></svg>${r.lastAt ? 'დაასრულა ' + esc(fmtWhen(r.lastAt)) : 'შესრულებულია'}</span>` : st.cls === 'late' ? `<span class="due late"><svg class="ic"><use href="#i-clock"/></svg>${esc(st.text)}</span>` : `<span class="due">${r.lastAt ? 'ბოლოს: ' + esc(fmtWhen(r.lastAt)) : 'ჯერ არ დაწყებულა'}</span>`}</span></button>`;
  }).join('')}</div>`).join('');
}
$('#clh-list').addEventListener('click', async e => {
  const b = e.target.closest('[data-hrun]'); if (!b) return;
  try { const d = await apiRaw(`checklists/runs/${b.dataset.hrun}`, 'GET'); CL.other.set(d.run.id, d.run); $('#dlg-clhist').close(); openChecklist(d.run.id); }
  catch (err) { toast(err.message); }
});

/* --- შაბლონები (მფლობელი/მენეჯერი) --- */
const wdText = ws => ws.length === 7 ? 'ყოველდღე' : WD_KA.filter(([n]) => ws.includes(n)).map(([, t]) => t).join(', ');
const clShopText = s => SHOP_KA[s] || '';
async function openClTemplates() { CL.tpl.list = null; renderClTemplates(); $('#dlg-cltpl').showModal(); await loadClTemplates(); }
async function loadClTemplates() {
  try { CL.tpl.list = (await apiRaw('checklists/templates', 'GET')).templates; } catch (e) { CL.tpl.list = CL.tpl.list || []; toast(e.message); }
  renderClTemplates();
}
function renderClTemplates() {
  const box = $('#clt-list'), l = CL.tpl.list;
  if (!l) { box.innerHTML = empty('⏳', 'იტვირთება…'); return; }
  box.innerHTML = l.map(t => `<article class="card cl-tpl${t.active ? '' : ' off'}" data-id="${t.id}">
    <div class="card-h"><div class="num">${esc(t.name)}</div>${t.active ? '' : '<span class="badge off">გამორთულია</span>'}</div>
    <div class="meta"><span>${esc(clShopText(t.shop))}</span><span>${esc(wdText(t.weekdays))}</span>${t.start || t.due ? `<span><svg class="ic"><use href="#i-clock"/></svg>${esc(clWindow({ start: t.start, due: t.due }))}</span>` : ''}<span>${t.items.length} პუნქტი</span>${t.items.some(i => i.photoRequired) ? '<span><svg class="ic"><use href="#i-cam"/></svg>ფოტოთი</span>' : ''}</div>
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
  $('#clte-name').value = t?.name || ''; $('#clte-shop').value = t?.shop || 'both';
  const days = t ? t.weekdays : [0, 1, 2, 3, 4, 5, 6];
  $('#clte-days').innerHTML = WD_KA.map(([n, tx]) => `<button type="button" class="wd${days.includes(n) ? ' on' : ''}" data-wd="${n}" aria-pressed="${days.includes(n)}">${tx}</button>`).join('');
  $('#clte-start').value = t?.start || ''; $('#clte-due').value = t?.due || '';
  $('#clte-r-florist').checked = t ? t.roles.includes('florist') : true; $('#clte-r-courier').checked = t ? t.roles.includes('courier') : false;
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
  const roles = ['owner', 'manager', ...['florist', 'courier'].filter(r => $('#clte-r-' + r).checked)];
  const items = CL.tpl.draft.items.map(i => ({ text: i.text.trim(), photoRequired: !!i.photoRequired })).filter(i => i.text);
  if (!name) { err.textContent = 'ჩაწერეთ ჩეკლისტის სახელი.'; return; }
  if (!weekdays.length) { err.textContent = 'აირჩიეთ ერთი დღე მაინც.'; return; }
  if (start && due && start >= due) { err.textContent = 'დაწყების დრო ვადაზე ადრე უნდა იყოს.'; return; }
  if (roles.length < 3) { err.textContent = 'აირჩიეთ ფლორისტი ან კურიერი (ან ორივე).'; return; }
  if (!items.length) { err.textContent = 'დაამატეთ მინიმუმ ერთი პუნქტი.'; return; }
  const body = { name, shop: $('#clte-shop').value, weekdays, startTime: start, dueTime: due, roles, active: $('#clte-active').checked, items };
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

/* ---------- ცვლების განრიგი ---------- */
const SH = { week: null, shifts: [], presets: [], loaded: false, who: 'all', shop: 'all', ready: false, editing: null, preEdit: null };
const DAY_KA = ['კვირა', 'ორშაბათი', 'სამშაბათი', 'ოთხშაბათი', 'ხუთშაბათი', 'პარასკევი', 'შაბათი'];
const shWeekStart = d => { const n = new Date(d + 'T00:00:00Z').getUTCDay(); return new Date(Date.parse(d + 'T00:00:00Z') - ((n + 6) % 7) * 864e5).toISOString().slice(0, 10); };
const shShift = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const shDays = mon => Array.from({ length: 7 }, (_, i) => shShift(mon, i));
const shWd = d => new Date(d + 'T00:00:00Z').getUTCDay();
const shRange = s => `${s.start}–${s.end}`;
const shRangeShort = s => (s.start.endsWith(':00') && s.end.endsWith(':00')) ? `${s.start.slice(0, 2)}–${s.end.slice(0, 2)}` : shRange(s);
const shMine = s => sameId(s.userId, ME.id);
const shInShop = (s, shop) => shop === 'all' || s.shop === shop;
// იკვეთება, თუ საათები იკვეთება (15:00-ზე გადაბმა გადაფარვა არ არის)
const shOverlap = (a, b) => a.userId === b.userId && a.date === b.date && a.id !== b.id && a.start < b.end && b.start < a.end;
const shHasOverlap = s => SH.shifts.some(x => shOverlap(s, x));
const shOverlapsOf = s => SH.shifts.filter(x => shOverlap(s, x));
const shVisible = () => SH.shifts.filter(s => (SH.who !== 'mine' || shMine(s)) && shInShop(s, SH.shop));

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
  SH.shop = ME && ME.shop !== 'both' ? ME.shop : 'all';
  const bind = (el, key, opts) => {
    el.innerHTML = chipsHtml(opts, SH[key]);
    el.addEventListener('click', e => { const b = e.target.closest('.chip'); if (!b) return; SH[key] = b.dataset.k; el.innerHTML = chipsHtml(opts, SH[key]); renderShifts(); });
  };
  bind($('#sh-who'), 'who', [['all', 'ყველა'], ['mine', 'ჩემი ცვლები']]);
  bind($('#sh-shop'), 'shop', SHOP_OPTS);
  $('#sh-prev').onclick = () => { SH.week = shShift(SH.week, -7); loadShifts(); };
  $('#sh-next').onclick = () => { SH.week = shShift(SH.week, 7); loadShifts(); };
  $('#sh-this').onclick = () => { SH.week = shWeekStart(tbToday()); loadShifts(); };
  $('#sh-add').onclick = () => openShiftForm(null, { date: tbToday() });
  $('#sh-repeat').onclick = openRepeatForm;
  $('#sh-copy').onclick = copyPrevWeek;
  $('#sh-presets').onclick = openPresets;
  $('#shifts-back').onclick = () => show('today');
  $('#sh-grid').addEventListener('click', e => {
    const chip = e.target.closest('[data-sid]'); if (chip) { openShiftForm(SH.shifts.find(s => sameId(s.id, chip.dataset.sid))); return; }
    const add = e.target.closest('[data-shadd]'); if (add && isMgrRole()) openShiftForm(null, { date: add.dataset.date, shop: add.dataset.shop });
  });
}
async function loadShifts(force) {
  ensureShiftsUI();
  const mon = SH.week, sun = shShift(mon, 6);
  if (!force && SH.loaded && SH.from === mon) { renderShifts(); return; }
  try {
    const d = await apiRaw(`shifts?from=${mon}&to=${sun}`, 'GET');
    if (SH.week !== mon) return;
    SH.shifts = d.shifts; SH.presets = d.presets; SH.from = mon; SH.loaded = true;
    const today = tbToday();
    if (mon <= today && today <= sun) {
      db.shifts = { date: today, today: d.shifts.filter(s => s.date === today) };
      renderWhoToday();
    }
  } catch (e) { toast(e.message); if (!SH.loaded) SH.shifts = []; }
  renderShifts();
}
function renderShifts() {
  ensureShiftsUI();
  $('#sh-week-label').textContent = shWeekTitle(SH.week);
  $('#sh-this').hidden = SH.week === shWeekStart(tbToday());
  $('#sh-actions').hidden = !isMgrRole();
  const mon = SH.week, days = shDays(mon), today = tbToday(), list = shVisible();
  const shops = SH.shop === 'all' ? ['mono', 'friends'] : [SH.shop];
  const cell = (date, shop) => {
    const items = list.filter(s => s.date === date && s.shop === shop);
    const add = isMgrRole() ? `<button type="button" class="sh-add" data-shadd data-date="${date}" data-shop="${shop}" aria-label="ცვლის დამატება"><svg class="ic"><use href="#i-plus"/></svg></button>` : '';
    return `<div class="sh-cell${date === today ? ' today' : ''}">${items.map(shChip).join('')}${add}</div>`;
  };
  // ფართო ეკრანი: ცხრილი (მაღაზია × დღე); ვიწრო: დღეების სია
  const head = `<div class="sh-corner"></div>` + days.map(d => {
    const dt = new Date(d + 'T00:00:00Z');
    return `<div class="sh-h${d === today ? ' today' : ''}"><span class="sh-dn">${DAY_KA[shWd(d)].slice(0, 3)}</span><span class="sh-dd">${dt.getUTCDate()}</span></div>`;
  }).join('');
  const rows = shops.map(shop => `<div class="sh-lab"><span class="shop-b">${esc(SHOP_SHORT[shop])}</span></div>${days.map(d => cell(d, shop)).join('')}`).join('');
  const desk = `<div class="sh-desk sh-cols-${shops.length}">${head}${rows}</div>`;
  const mob = `<div class="sh-mob">${days.map(d => {
    const dt = new Date(d + 'T00:00:00Z');
    const n = list.filter(s => s.date === d).length;
    const opened = d === today || (SH.who === 'mine' && list.some(x => x.date === d));
    return `<details class="sh-day${d === today ? ' today' : ''}" ${opened ? 'open' : ''}>
      <summary><b>${esc(DAY_KA[shWd(d)])}, ${dt.getUTCDate()} ${MONTHS[dt.getUTCMonth()]}</b>${d === today ? '<span class="badge you">დღეს</span>' : ''}<span class="cnt">${n}</span></summary>
      ${shops.map(shop => `<div class="sh-block"><div class="sh-blab">${esc(SHOP_KA[shop])}</div>${cell(d, shop)}</div>`).join('')}
    </details>`;
  }).join('')}</div>`;
  const empty = !list.length ? `<p class="muted-card">${SH.who === 'mine' ? 'ამ კვირაში თქვენი ცვლა არ არის.' : 'ამ კვირაში ცვლა ჯერ არ არის.'}</p>` : '';
  $('#sh-grid').innerHTML = empty + desk + mob;
}

const shChip = s => {
  const ov = shHasOverlap(s);
  return `<button type="button" class="sh-chip${ov ? ' ov' : ''}${shMine(s) ? ' mine' : ''}" data-sid="${s.id}" ${ov ? 'title="ეს ცვლა სხვა ცვლას ემთხვევა"' : ''}>
    ${avatar(s.name, s.userId)}<span class="sh-cn">${esc(s.name)}</span><span class="sh-ct">${esc(shRangeShort(s))}</span>
    ${ov ? '<span class="sh-ov" aria-label="გადაფარვა">!</span>' : ''}</button>`;
};

function renderWhoToday() {
  const today = tbToday();
  const list = (db.shifts?.date === today ? db.shifts.today : []).slice().sort((a, b) => a.start.localeCompare(b.start) || a.shop.localeCompare(b.shop));
  const html = list.length
    ? `<span class="sh-tl">დღეს მუშაობენ</span>` + list.map(s => `<span class="sh-tp${shMine(s) ? ' mine' : ''}">${avatar(s.name, s.userId)}<b>${esc(s.name)}</b> ${esc(shRange(s))} <span class="shop-b">${esc(SHOP_SHORT[s.shop] || '')}</span></span>`).join('')
    : '';
  for (const id of ['sh-today-tasks', 'sh-today-board', 'sh-today-today']) {
    const el = $('#' + id); if (!el) continue;
    el.hidden = !list.length; el.innerHTML = html;
  }
}

const fillUserSel = (sel, picked, shopHint) => {
  const extra = picked && !db.team.some(t => sameId(t.id, picked.userId)) ? `<option value="${picked.userId}" selected>${esc(picked.name)}</option>` : '';
  sel.innerHTML = `<option value="">თანამშრომელი…</option>${db.team.map(t => `<option value="${t.id}"${picked && sameId(t.id, picked.userId) ? ' selected' : ''}>${esc(t.name)}</option>`).join('')}${extra}`;
};
const fillPresets = (el, startEl, endEl) => {
  el.innerHTML = (SH.presets || []).map(p => `<button type="button" class="chip" data-ps="${p.start}|${p.end}">${esc(p.name)}</button>`).join('');
  el.onclick = e => {
    const b = e.target.closest('[data-ps]'); if (!b) return;
    const [a, c] = b.dataset.ps.split('|'); startEl.value = a; endEl.value = c;
    $$('.chip', el).forEach(x => x.classList.toggle('active', x === b));
    startEl.dispatchEvent(new Event('input'));
  };
};
const defaultShopFor = userId => {
  const u = db.team.find(t => sameId(t.id, userId));
  if (u && u.shop !== 'both') return u.shop;
  if (ME.shop !== 'both') return ME.shop;
  return 'mono';
};

function openShiftForm(s, seed = {}) {
  if (!isMgrRole() && !s) return;
  SH.editing = s ? s.id : null;
  $('#shf-title').textContent = s ? (isMgrRole() ? 'ცვლის რედაქტირება' : 'ცვლა') : 'ახალი ცვლა';
  fillUserSel($('#shf-user'), s);
  $('#shf-shop').value = s?.shop || seed.shop || defaultShopFor(s?.userId);
  $('#shf-date').value = s?.date || seed.date || tbToday();
  $('#shf-start').value = s?.start || ''; $('#shf-end').value = s?.end || '';
  $('#shf-note').value = s?.note || ''; $('#shf-err').textContent = '';
  fillPresets($('#shf-presets'), $('#shf-start'), $('#shf-end'));
  if (s) $$('#shf-presets .chip').forEach(b => b.classList.toggle('active', b.dataset.ps === `${s.start}|${s.end}`));
  $('#shf-del').hidden = !s || !isMgrRole();
  $('#shf-save').hidden = !isMgrRole();
  $$('#sh-form select, #sh-form input').forEach(i => { i.disabled = !isMgrRole(); });
  $('#shf-warn').hidden = true;
  updateShiftWarn();
  $('#dlg-shift').showModal();
}
function updateShiftWarn() {
  const box = $('#shf-warn'); if (!box) return;
  if (!isMgrRole()) { box.hidden = true; return; }
  const userId = Number($('#shf-user').value), date = $('#shf-date').value, start = $('#shf-start').value, end = $('#shf-end').value;
  if (!userId || !date || !start || !end || start >= end) { box.hidden = true; return; }
  const draft = { id: SH.editing || 0, userId, date, start, end };
  const ov = SH.shifts.filter(x => shOverlap(draft, x) || (x.date === date && x.userId === userId && x.id !== draft.id && start < x.end && x.start < end));
  // also consider draft vs loaded; if week doesn't include date, we may miss — server still returns
  if (!ov.length) { box.hidden = true; return; }
  box.hidden = false;
  box.textContent = 'ეს ცვლა იმავე თანამშრომლის სხვა ცვლას ემთხვევა: ' + ov.map(s => `${s.name}, ${s.start}–${s.end} (${SHOP_SHORT[s.shop]})`).join('; ') + '. შენახვა მაინც შეიძლება.';
}
['shf-user', 'shf-date', 'shf-start', 'shf-end'].forEach(id => {
  const el = $('#' + id); if (el) el.addEventListener('input', updateShiftWarn);
});
$('#shf-user').addEventListener('change', () => {
  const u = db.team.find(t => sameId(t.id, $('#shf-user').value));
  if (u && u.shop !== 'both') $('#shf-shop').value = u.shop;
  updateShiftWarn();
});
$('#sh-form').addEventListener('submit', async e => {
  e.preventDefault();
  if (!isMgrRole()) return;
  const err = $('#shf-err'), btn = $('#shf-save'); err.textContent = '';
  const body = { userId: Number($('#shf-user').value), shop: $('#shf-shop').value, date: $('#shf-date').value, start: $('#shf-start').value, end: $('#shf-end').value, note: $('#shf-note').value };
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
  fillUserSel($('#shr-user'));
  $('#shr-shop').value = defaultShopFor();
  $('#shr-days').innerHTML = WD_KA.map(([n, tx]) => `<button type="button" class="wd${n >= 1 && n <= 5 ? ' on' : ''}" data-wd="${n}" aria-pressed="${n >= 1 && n <= 5}">${tx}</button>`).join('');
  $('#shr-start').value = ''; $('#shr-end').value = ''; $('#shr-note').value = ''; $('#shr-err').textContent = ''; $('#shr-warn').hidden = true;
  fillPresets($('#shr-presets'), $('#shr-start'), $('#shr-end'));
  $('#dlg-shrep').showModal();
}
$('#shr-days').addEventListener('click', e => { const b = e.target.closest('[data-wd]'); if (!b) return; const on = !b.classList.contains('on'); b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
$('#shr-user').addEventListener('change', () => { const u = db.team.find(t => sameId(t.id, $('#shr-user').value)); if (u && u.shop !== 'both') $('#shr-shop').value = u.shop; });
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
  const dups = dates.filter(d => SH.shifts.some(s => s.userId === userId && s.date === d && s.shop === $('#shr-shop').value && s.start === start && s.end === end));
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
    const res = await api('shifts/repeat', { method: 'POST', body: { userId, shop: $('#shr-shop').value, weekdays, from: mon, to: sun, start, end, note: $('#shr-note').value } });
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
  if (!SH.presets) try { SH.presets = (await apiRaw('shifts/presets', 'GET')).presets; } catch (e) { toast(e.message); }
  renderPresets(); $('#dlg-shpre').showModal();
}
function renderPresets() {
  const box = $('#shp-list'), l = SH.presets || [];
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


/* ---------- დღის მიმოხილვა (მფლობელი/მენეჯერი) ---------- */
const DASH_SHOP = [['all', 'ყველა'], ['mono', 'Mono'], ['friends', 'Friends']];
const WEEKDAY_KA = ['კვირა', 'ორშაბათი', 'სამშაბათი', 'ოთხშაბათი', 'ხუთშაბათი', 'პარასკევი', 'შაბათი'];
const DASH = { date: '', shop: 'all', data: null, loading: false, ready: false };
const weekdayOfDate = d => new Date(d + 'T00:00:00Z').getUTCDay();
const weekdayAt = d => { const w = WEEKDAY_KA[weekdayOfDate(d)]; return w.endsWith('ი') ? w.slice(0, -1) + 'ს' : w + 'ს'; };
const dayShiftLocal = (d, n) => { const x = new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5); return x.toISOString().slice(0, 10); };
function ensureDashUI() {
  if (DASH.ready) return;
  DASH.ready = true;
  DASH.date = tbToday();
  DASH.shop = 'all';
  $('#dash-date').value = DASH.date;
  const el = $('#dash-shop');
  el.innerHTML = chipsHtml(DASH_SHOP, DASH.shop);
  el.addEventListener('click', e => {
    const b = e.target.closest('.chip'); if (!b) return;
    DASH.shop = b.dataset.k; el.innerHTML = chipsHtml(DASH_SHOP, DASH.shop); loadDash(true);
  });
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
  if (!isMgrRole()) return;
  ensureDashUI();
  if (!DASH.date) DASH.date = tbToday();
  $('#dash-date').value = DASH.date;
  $('#dash-today').hidden = DASH.date === tbToday();
  const q = `dashboard?date=${DASH.date}&shop=${DASH.shop}`;
  if (DASH.loading === q && !force) return;
  DASH.loading = q;
  try {
    const d = await api(q);
    if (DASH.loading !== q) return;
    DASH.data = d;
    renderDash();
  } catch (e) {
    if (DASH.loading !== q) return;
    toast(e.message);
    if (!DASH.data) $('#dash').innerHTML = empty('📊', 'მიმოხილვა ვერ ჩაიტვირთა.');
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
  const title = trend.map(t => `${t.date}: ${t.count} შეკვეთა, ${money(t.revenue) || '0.00 ₾'}`).join('; ');
  return `<svg class="dash-trend" viewBox="0 0 ${w} ${h}" role="img" aria-label="ბოლო 7 დღის შემოსავალი: ${esc(title)}">${bars}</svg>`;
}
function renderDash() {
  const d = DASH.data, box = $('#dash'), note = $('#dash-note');
  if (!d) return;
  const bits = [];
  if (d.unassignedOrders && DASH.shop !== 'all') bits.push(`${d.unassignedOrders} ძველი შეკვეთა მაღაზიის გარეშე მხოლოდ „ყველაში“ ჩანს.`);
  else if (d.unassignedOrders && DASH.shop === 'all') bits.push(`${d.unassignedOrders} შეკვეთას ამ დღეს მაღაზია არ აქვს და მხოლოდ „ყველაში“ ითვლება.`);
  if (DASH.shop !== 'all') bits.push('ჩამოწერებს მაღაზია არ აქვს, ამიტომ მხოლოდ „ყველაში“ ჩანს.');
  note.hidden = !bits.length;
  note.textContent = bits.join(' ');

  const o = d.orders, ago = d.weekAgo;
  const wd = weekdayAt(ago.date);
  const cmp = (o.count === ago.count && o.revenue === ago.revenue)
    ? `იგივე, რაც ერთი კვირის წინ, ${wd} (${fmtDate(ago.date)}): ${ago.count} შეკვეთა, ${money(ago.revenue) || '0.00 ₾'}.`
    : `ერთი კვირის წინ, ${wd} (${fmtDate(ago.date)}): ${ago.count} შეკვეთა, ${money(ago.revenue) || '0.00 ₾'}. სხვაობა: ${dashDelta(o.count, ago.count, 'შეკვეთა')}, ${dashDelta(o.revenue, ago.revenue, '₾')}.`;
  const pills = Object.entries(o.byStatus).filter(([, v]) => v.count).map(([st, v]) =>
    `<span class="dash-pill st-${esc(st)}"><i>${v.count}</i> ${esc(STATUS_KA[st] || st)}${v.revenue ? ' · ' + money(v.revenue) : ''}</span>`).join('');
  const overdue = o.overdue.length ? `<ul class="dash-list">${o.overdue.map(x =>
    `<li><button type="button" data-doid="${x.id}"><span class="grow"><b>${x.number == null ? 'უნომრო შეკვეთა' : 'შეკვეთა №' + esc(x.number)}</b><small>${esc(fmtWhen(x.dueAt) || 'ვადა გადაცილებულია')}${x.shop ? ' · ' + esc(SHOP_SHORT[x.shop] || x.shop) : ''}</small></span>${statusPill(x.status)}</button></li>`).join('')}</ul>`
    : '<p class="dash-cmp">ვადაგადაცილებული შეკვეთა არ არის.</p>';

  const wo = d.writeoffs;
  const woBlock = !wo.shown ? '' : `<section class="card dash-card"><h3>ჩამოწერები</h3>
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
    return `<li><button type="button" class="dash-row" data-dcid="${r.id}"><span class="grow"><b>${esc(r.name)}</b><small>${esc(SHOP_SHORT[r.shop] || r.shop)} · ${r.done}/${r.total}${r.overdue ? ' · ვადა გადაცილებულია' : ''}</small><span class="dash-bar" role="progressbar" aria-valuemin="0" aria-valuemax="${r.total}" aria-valuenow="${r.done}"><i style="width:${pct}%"></i></span></span></button></li>`;
  }).join('')}</ul>` : '<p class="dash-cmp">ამ დღეს ჩეკლისტი არ არის.</p>';

  const sh = d.shifts.length ? `<ul class="dash-list">${d.shifts.map(s =>
    `<li class="dash-row"><span class="who">${avatar(s.name, s.userId)}<span class="grow"><b>${esc(s.name)}</b><small>${esc(s.start)}–${esc(s.end)} · ${esc(SHOP_SHORT[s.shop] || s.shop)}</small></span></span></li>`).join('')}</ul>`
    : '<p class="dash-cmp">ამ დღეს ცვლა არ არის.</p>';

  const ROLE_SHORT = { owner: 'მფლობელი', manager: 'მენეჯერი', florist: 'ფლორისტი', courier: 'კურიერი' };
  const staff = d.staff.length ? `<div class="dash-staff">${d.staff.map(u =>
    `<div class="dash-st"><div class="who">${avatar(u.name, u.id)}<span class="grow"><b>${esc(u.name)}</b>${u.name === (ROLE_SHORT[u.role] || u.role) ? "" : `<small>${esc(ROLE_SHORT[u.role] || u.role)}</small>`}</span></div><div class="dash-st-m"><span><b>${u.ordersCreated}</b> შეკვ.</span><span><b>${u.ordersDelivered}</b> ჩაბარ.</span><span><b>${u.tasksDone}</b> დავალ.</span><span><b>${u.checklistChecks}</b> ჩეკლ.</span></div></div>`).join('')}</div>`
    : '<p class="dash-cmp">თანამშრომელი არ არის.</p>';

  box.innerHTML = `
    <section class="card dash-card"><h3>შეკვეთები</h3>
      <div class="dash-kpis"><div class="dash-kpi"><b>${o.count}</b><span>შეკვეთა</span></div><div class="dash-kpi"><b>${money(o.revenue) || '0.00 ₾'}</b><span>შემოსავალი</span></div></div>
      ${o.cancelled ? `<p class="dash-cmp">გაუქმებული ${o.cancelled} შეკვეთა რაოდენობასა და შემოსავალში არ ითვლება.</p>` : ''}
      <div class="dash-pills">${pills || '<span class="dash-cmp">ამ დღეს შეკვეთა არ არის.</span>'}</div>
      <p class="dash-cmp">${cmp}</p>
      <h3 style="margin-top:14px">ბოლო 7 დღე</h3>
      ${dashTrendSvg(d.trend)}
      <h3 style="margin-top:14px">ვადაგადაცილებული შეკვეთები</h3>
      ${overdue}
    </section>
    ${woBlock}
    ${flBlock}
    <section class="card dash-card"><h3>დავალებები</h3>
      <div class="dash-kpis"><div class="dash-kpi"><b>${t.open}</b><span>ღია</span></div><div class="dash-kpi"><b>${t.overdue}</b><span>ვადაგადაცილებული</span></div></div>
      <p class="dash-cmp">დღეს შესრულებული: ${t.done}</p>
      ${taskPeople}
    </section>
    <section class="card dash-card${d.checklists.some(r => r.overdue) ? ' late' : ''}"><h3>ჩეკლისტები</h3>${cls}</section>
    <section class="card dash-card"><h3>დღის ცვლები</h3>${sh}</section>
    <section class="card dash-card"><h3>თანამშრომლები</h3>${staff}</section>`;
}

let booted = false;
/* ---------- გუნდის ჩატი ---------- */
// სია: არხები (მთელი გუნდი, მაღაზიები) + შეკვეთის საუბრები. ღია საუბარი ახლდება ყოველ 3 წამში, სია და ნიშანი — ყოველ 30 წამში (ჩატის სიაზე — 10 წამში).
const CHAT = { list: null, listAt: 0, cur: null, msgs: [], more: false, readId: 0, order: null, now: null, loaded: false, busy: false, pend: [], ment: new Map(), editId: null, menu: null };
const CH_NAMES = { all: 'მთელი გუნდი', mono: 'Mono Flowers', friends: 'Friends Flower Shop' };
const CH_SUB = { all: 'ყველა თანამშრომელი, კურიერების ჩათვლით', mono: 'Mono Flowers-ის გუნდი', friends: 'Friends Flower Shop-ის გუნდი' };
const isOrderCh = ch => /^order:\d+$/.test(ch || '');
const chOrderId = ch => Number(String(ch).slice(6));
const orderTitle = n => n == null ? 'უნომრო შეკვეთა' : `შეკვეთა №${n}`;
function chTitle(ch, number) {
  if (!isOrderCh(ch)) return CH_NAMES[ch] || ch;
  if (number !== undefined) return orderTitle(number);
  const o = db.orders.find(x => sameId(x.id, chOrderId(ch)));
  return orderTitle(o ? o.number : CHAT.order?.number);
}
// იგივე წესი, რაც სერვერზე (_lib/chat.js): ვის ჩანს ეს საუბარი — მოხსენიების სიისთვის
function seesChat(u, ch, order) {
  if (ch === 'all') return true;
  if (ch === 'mono' || ch === 'friends') return u.role === 'owner' || u.role === 'manager' || u.shop === 'both' || u.shop === ch;
  return u.role !== 'courier' || ['ready', 'shipped'].includes(order?.status);
}
const firstName = n => String(n || '—').split(/\s+/)[0];
function chTime(iso) {
  const d = new Date(iso); if (isNaN(d)) return '';
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const y = new Date(now); y.setDate(y.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return 'გუშინ';
  return `${d.getDate()} ${SHORT_M[d.getMonth()]}`;
}
function chPreview(last) {
  if (!last) return '<i>შეტყობინება ჯერ არ არის</i>';
  const who = last.byId === ME.id ? 'თქვენ' : esc(firstName(last.by));
  const txt = last.body ? esc(last.body) : last.photos ? 'ფოტო' : '';
  return `${who}: ${txt}`;
}

function updateChatBadge() {
  const b = $('#chat-badge'), L = CHAT.list; if (!b || !L) return;
  b.hidden = !L.unread; b.textContent = L.unread > 99 ? '99+' : String(L.unread); b.classList.toggle('late', L.mentions > 0);
  const tab = $('.tab[data-view=chat]');
  if (tab) tab.setAttribute('aria-label', L.unread ? `ჩატი: წაუკითხავი ${L.unread}${L.mentions ? `, მოგიხსენიეს ${L.mentions}-ჯერ` : ''}` : 'ჩატი');
}
async function loadChatList() {
  if (!ME) return;
  try {
    CHAT.list = await api('chat'); CHAT.listAt = Date.now();
    updateChatBadge();
    if (document.body.dataset.view === 'chat' && !CHAT.cur) renderChatList();
    if ($('#dlg-order').open) renderOrderChatBtn();
  } catch (e) { if (e.status && e.status !== 401 && document.body.dataset.view === 'chat' && !CHAT.cur && !CHAT.list) $('#chat-list').innerHTML = `<p class="meta">${esc(e.message)}</p>`; }
}
function chRow(ch, title, sub, last, unread, mentions, icon) {
  return `<button type="button" class="chr${unread ? ' unread' : ''}" data-ch="${esc(ch)}">
    <span class="chr-ic"><svg class="ic"><use href="#${icon}"/></svg></span>
    <span class="chr-main"><b>${title}</b>${sub ? `<span class="chr-sub">${sub}</span>` : ''}<small>${chPreview(last)}</small></span>
    <span class="chr-side">${last ? `<small>${chTime(last.at)}</small>` : ''}${unread ? `<b class="cnt${mentions ? ' at' : ''}" aria-label="წაუკითხავი ${unread}">${mentions ? '@' : ''}${unread > 99 ? '99+' : unread}</b>` : ''}</span>
  </button>`;
}
function renderChatList() {
  const box = $('#chat-list'), L = CHAT.list;
  if (!L) { box.innerHTML = '<p class="meta">იტვირთება…</p>'; return; }
  const chans = L.channels.map(c => chRow(c.ch, esc(c.name), '', c.last, c.unread, c.mentions, c.ch === 'all' ? 'i-users' : 'i-chat')).join('');
  const threads = [...L.threads].sort((a, b) => (b.unread > 0) - (a.unread > 0) || (b.last?.id || 0) - (a.last?.id || 0));
  const th = threads.map(t => chRow(t.ch, esc(orderTitle(t.number)), `${statusPill(t.status)}${t.shop ? `<span class="shop-b">${esc(shopLabel(t.shop))}</span>` : ''}${t.involved ? '<span class="chr-mine">თქვენ ხართ ჩართული</span>' : ''}`, t.last, t.unread, t.mentions, 'i-board')).join('');
  box.innerHTML = `<div class="chat-sec">არხები</div>${chans}
    <div class="chat-sec">შეკვეთების საუბრები</div>
    ${th || '<p class="meta">ჯერ არცერთ შეკვეთაზე არ უსაუბრიათ. საუბარს შეკვეთის ბარათიდან დაიწყებთ, ღილაკით „საუბარი“.</p>'}`;
}
$('#chat-list').addEventListener('click', e => { const r = e.target.closest('[data-ch]'); if (r) openChat(r.dataset.ch); });

function openChat(ch) {
  if (CHAT.cur !== ch) { CHAT.cur = ch; CHAT.msgs = []; CHAT.more = false; CHAT.readId = 0; CHAT.order = null; CHAT.now = null; CHAT.loaded = false; CHAT.menu = null; chatClearComposer(); }
  show('chat');
  loadThread();
}
function closeChat() { CHAT.cur = null; CHAT.menu = null; chatClearComposer(); renderChat(); window.scrollTo(0, 0); loadChatList(); }
$('#ch-back').onclick = closeChat;
$('#ch-order').onclick = () => { if (!isOrderCh(CHAT.cur)) return; const id = chOrderId(CHAT.cur); if (db.orders.some(o => sameId(o.id, id))) openOrder(id); else toast('ეს შეკვეთა სიაში ვერ მოიძებნა. განაახლეთ გვერდი.'); };

function renderChat() {
  const inThread = !!CHAT.cur;
  $('#chat-home').hidden = inThread; $('#chat-thread').hidden = !inThread;
  document.body.classList.toggle('in-thread', inThread && document.body.dataset.view === 'chat');
  if (inThread) renderThread(); else renderChatList();
}
const nearBottom = () => window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 160;
const toBottom = () => requestAnimationFrame(() => window.scrollTo(0, document.documentElement.scrollHeight));
async function loadThread(older = false) {
  const ch = CHAT.cur; if (!ch) return;
  const before = older && CHAT.msgs.length ? CHAT.msgs[0].id : null;
  if (!older) renderThread();
  try {
    const r = await api(`chat/messages?ch=${encodeURIComponent(ch)}${before ? `&before=${before}` : ''}`);
    if (CHAT.cur !== ch) return;
    if (older) {
      const h = document.documentElement.scrollHeight;
      CHAT.msgs = [...r.messages, ...CHAT.msgs]; CHAT.more = r.more; renderThread();
      requestAnimationFrame(() => window.scrollBy(0, document.documentElement.scrollHeight - h));
      return;
    }
    CHAT.msgs = r.messages; CHAT.more = r.more; CHAT.readId = r.readId; CHAT.order = r.order; CHAT.now = r.now; CHAT.loaded = true;
    renderThread(); toBottom(); markChatRead();
  } catch (e) {
    toast(e.message);
    if ([403, 404].includes(e.status) && CHAT.cur === ch) closeChat();
  }
}
async function pollThread() {
  const ch = CHAT.cur;
  if (!ch || !CHAT.loaded || CHAT.busy || document.body.dataset.view !== 'chat' || document.visibilityState !== 'visible') return;
  const after = CHAT.msgs.reduce((m, x) => Math.max(m, x.id), 0);
  CHAT.busy = true;
  try {
    const r = await api(`chat/messages?ch=${encodeURIComponent(ch)}&after=${after}${CHAT.now ? `&since=${encodeURIComponent(CHAT.now)}` : ''}`);
    if (CHAT.cur !== ch) return;
    CHAT.now = r.now; CHAT.order = r.order || CHAT.order;
    if (!r.messages.length) return;
    const stick = nearBottom();
    let added = false;
    for (const m of r.messages) { const i = CHAT.msgs.findIndex(x => x.id === m.id); if (i >= 0) CHAT.msgs[i] = m; else { CHAT.msgs.push(m); added = true; } }
    CHAT.msgs.sort((a, b) => a.id - b.id);
    renderThread();
    if (added && stick) toBottom();
    markChatRead();
  } catch (e) {
    if ([403, 404].includes(e.status) && CHAT.cur === ch) { toast(e.status === 404 ? 'ეს საუბარი აღარ არსებობს.' : e.message); closeChat(); }
  } finally { CHAT.busy = false; }
}
function markChatRead() {
  const ch = CHAT.cur; if (!ch || document.visibilityState !== 'visible' || document.body.dataset.view !== 'chat') return;
  const last = CHAT.msgs.reduce((m, x) => Math.max(m, x.id), 0);
  if (last <= CHAT.readId) return;
  CHAT.readId = last;
  api('chat/read', { method: 'POST', body: { ch, lastId: last } }).catch(() => {});
  const L = CHAT.list; if (!L) return;
  const row = L.channels.find(c => c.ch === ch) || L.threads.find(t => t.ch === ch);
  if (row) { row.unread = 0; row.mentions = 0; }
  L.unread = [...L.channels, ...L.threads].reduce((s, c) => s + c.unread, 0);
  L.mentions = [...L.channels, ...L.threads].reduce((s, c) => s + c.mentions, 0);
  updateChatBadge();
}
// ტექსტი: უსაფრთხო HTML + მოხსენიებების გამოყოფა
function chBody(m) {
  let h = esc(m.body);
  for (const uid of m.mentions || []) {
    const n = (db.team.find(u => u.id === uid) || (uid === ME.id ? ME : null))?.name; if (!n) continue;
    h = h.split('@' + esc(n)).join(`<span class="ment${uid === ME.id ? ' me' : ''}">@${esc(n)}</span>`);
  }
  return h;
}
const chPhotoUrl = (mid, pid) => `/api/chat/messages/${mid}/photos/${pid}`;
function renderThread() {
  const ch = CHAT.cur; if (!ch) return;
  $('#ch-name').textContent = chTitle(ch);
  const o = CHAT.order;
  $('#ch-sub').innerHTML = isOrderCh(ch) ? (o ? `${statusPill(o.status)} ${esc(fmtDate(o.date))}` : '') : esc(CH_SUB[ch] || '');
  $('#ch-order').hidden = !isOrderCh(ch);
  const box = $('#ch-msgs');
  if (!CHAT.loaded) { box.innerHTML = '<p class="meta">იტვირთება…</p>'; return; }
  if (!CHAT.msgs.length) { box.innerHTML = `<div class="ch-empty"><svg class="ic"><use href="#i-chat"/></svg><p>${isOrderCh(ch) ? 'ამ შეკვეთაზე ჯერ არავის დაუწერია. აქ დაწერეთ ყველაფერი, რაც ამ შეკვეთას ეხება.' : 'ჯერ არავის დაუწერია. დაწერეთ პირველი შეტყობინება.'}</p></div>`; return; }
  let html = CHAT.more ? '<button type="button" class="btn ghost sm ch-older" data-older>ძველი შეტყობინებები</button>' : '';
  let prevDay = '', prev = null;
  for (const m of CHAT.msgs) {
    const d = new Date(m.at), day = d.toDateString();
    if (day !== prevDay) { html += `<div class="ch-day"><span>${d.toDateString() === new Date().toDateString() ? 'დღეს' : esc(fmtDate(toDateInput(d)))}</span></div>`; prevDay = day; prev = null; }
    const mine = m.byId === ME.id;
    const cont = prev && prev.byId === m.byId && !prev.deleted && d - new Date(prev.at) < 5 * 60000;
    const toMe = !mine && (m.mentions || []).includes(ME.id);
    const acts = !m.deleted && (mine || isMgrRole());
    html += `<div class="msg ${mine ? 'mine' : 'theirs'}${cont ? ' cont' : ''}${toMe ? ' to-me' : ''}" data-mid="${m.id}">
      ${mine ? '' : cont ? '<span class="av-sp"></span>' : avatar(m.by || '?', m.byId)}
      <div class="bub">
        ${!mine && !cont ? `<b class="who">${esc(m.by || '—')}</b>` : ''}
        ${m.deleted ? '<i class="gone">შეტყობინება წაიშალა</i>' : `${m.body ? `<div class="txt">${chBody(m)}</div>` : ''}${m.photos.length ? `<div class="ch-ph n${Math.min(m.photos.length, 4)}">${m.photos.map(p => `<button type="button" class="pth" data-cphoto="${m.id}:${p.id}" aria-label="ფოტოს გახსნა"><img loading="lazy" decoding="async" alt="" src="${chPhotoUrl(m.id, p.id)}"></button>`).join('')}</div>` : ''}`}
        <small class="tm">${pad(d.getHours())}:${pad(d.getMinutes())}${m.editedAt && !m.deleted ? ' · შესწორდა' : ''}</small>
        ${CHAT.menu === m.id && acts ? `<div class="msg-menu">${mine && m.body !== undefined ? '<button type="button" class="btn ghost sm" data-medit>რედაქტირება</button>' : ''}<button type="button" class="btn danger sm" data-mdel>წაშლა</button></div>` : ''}
      </div>
      ${acts ? `<button type="button" class="msg-act" data-mact="${m.id}" aria-label="შეტყობინების მოქმედებები" aria-expanded="${CHAT.menu === m.id}"><svg class="ic"><use href="#i-more"/></svg></button>` : ''}
    </div>`;
    prev = m;
  }
  box.innerHTML = html;
}
$('#ch-msgs').addEventListener('click', async e => {
  const b = n => e.target.closest(n);
  if (b('[data-older]')) { b('[data-older]').disabled = true; loadThread(true); return; }
  const ph = b('[data-cphoto]'); if (ph) { const [mid, pid] = ph.dataset.cphoto.split(':'); showPhoto(chPhotoUrl(mid, pid)); return; }
  const act = b('[data-mact]'); if (act) { const id = Number(act.dataset.mact); CHAT.menu = CHAT.menu === id ? null : id; renderThread(); return; }
  const row = b('[data-mid]'), id = row && Number(row.dataset.mid), m = CHAT.msgs.find(x => x.id === id);
  if (!m) return;
  if (b('[data-medit]')) {
    CHAT.menu = null; CHAT.editId = m.id; renderThread();
    $('#ch-text').value = m.body; $('#ch-edit').hidden = false; $('#ch-photo').hidden = true; chGrow(); $('#ch-text').focus();
  } else if (b('[data-mdel]')) {
    if (!confirm(m.byId === ME.id ? 'წავშალოთ შეტყობინება?' : `წავშალოთ ${m.by || 'თანამშრომლის'} შეტყობინება?`)) return;
    try { await api(`chat/messages/${m.id}`, { method: 'DELETE' }); Object.assign(m, { deleted: true, body: '', photos: [], mentions: [] }); CHAT.menu = null; if (CHAT.editId === m.id) chatClearComposer(); renderThread(); }
    catch (err) { toast(err.message); }
  }
});

// ---- შეტყობინების დაწერა: ტექსტი, ფოტოები (≤4), @მოხსენიება, რედაქტირება ----
function chatClearComposer() {
  CHAT.pend.forEach(p => URL.revokeObjectURL(p.url)); CHAT.pend = []; CHAT.ment = new Map(); CHAT.editId = null;
  const t = $('#ch-text'); if (t) { t.value = ''; t.style.height = ''; }
  $('#ch-edit').hidden = true; $('#ch-photo').hidden = false; $('#ch-mpop').hidden = true; chRenderPending();
}
function chRenderPending() {
  const box = $('#ch-prev'); box.hidden = !CHAT.pend.length;
  box.innerHTML = CHAT.pend.map((p, i) => `<span class="pv"><img alt="" src="${p.url}"><button type="button" data-rm="${i}" aria-label="ფოტოს მოხსნა"><svg class="ic"><use href="#i-x"/></svg></button></span>`).join('');
}
function chGrow() { const el = $('#ch-text'); el.style.height = 'auto'; el.style.height = Math.min(el.scrollHeight, 140) + 'px'; }
$('#ch-edit-x').onclick = chatClearComposer;
$('#ch-photo').onclick = () => $('#ch-input').click();
$('#ch-input').onchange = e => {
  for (const f of e.target.files) { if (CHAT.pend.length >= 4) { toast('ერთ შეტყობინებაზე მაქსიმუმ 4 ფოტოა.'); break; } CHAT.pend.push({ file: f, url: URL.createObjectURL(f) }); }
  e.target.value = ''; chRenderPending();
};
$('#ch-prev').addEventListener('click', e => { const r = e.target.closest('[data-rm]'); if (!r) return; const [p] = CHAT.pend.splice(Number(r.dataset.rm), 1); URL.revokeObjectURL(p.url); chRenderPending(); });
let mentionHits = [];
function chMentionCheck() {
  const el = $('#ch-text'), pop = $('#ch-mpop');
  const m = /(?:^|\s)@([^\s@]{0,24})$/.exec(el.value.slice(0, el.selectionStart));
  if (!m || !CHAT.cur) { pop.hidden = true; mentionHits = []; return; }
  const q = m[1].toLowerCase();
  mentionHits = db.team.filter(u => u.id !== ME.id && seesChat(u, CHAT.cur, CHAT.order) && u.name.toLowerCase().includes(q)).slice(0, 6);
  pop.hidden = !mentionHits.length;
  pop.innerHTML = mentionHits.map((u, i) => `<button type="button" role="option" data-uid="${u.id}"${i === 0 ? ' class="on"' : ''}>${avatar(u.name, u.id)}<span>${esc(u.name)}</span></button>`).join('');
}
function chMentionPick(uid) {
  const u = db.team.find(x => x.id === uid), el = $('#ch-text'); if (!u) return;
  const pos = el.selectionStart, before = el.value.slice(0, pos).replace(/@([^\s@]{0,24})$/, `@${u.name} `);
  el.value = before + el.value.slice(pos); el.selectionStart = el.selectionEnd = before.length;
  CHAT.ment.set(u.name, u.id); $('#ch-mpop').hidden = true; mentionHits = []; el.focus(); chGrow();
}
$('#ch-mpop').addEventListener('mousedown', e => e.preventDefault());
$('#ch-mpop').addEventListener('click', e => { const b = e.target.closest('[data-uid]'); if (b) chMentionPick(Number(b.dataset.uid)); });
$('#ch-text').addEventListener('input', () => { chGrow(); chMentionCheck(); });
$('#ch-text').addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey && mentionHits.length && !$('#ch-mpop').hidden) { e.preventDefault(); chMentionPick(mentionHits[0].id); return; }
  if (e.key === 'Escape' && !$('#ch-mpop').hidden) { $('#ch-mpop').hidden = true; return; }
  // კომპიუტერზე Enter აგზავნის (Shift+Enter — ახალი ხაზი); ტელეფონზე Enter ახალი ხაზია
  if (e.key === 'Enter' && !e.shiftKey && matchMedia('(pointer: fine)').matches) { e.preventDefault(); $('#ch-form').requestSubmit(); }
});
async function sendChatPhoto(mid, file) {
  const p = await prepPhoto(file);
  const q = new URLSearchParams({ name: p.name, type: p.type, w: p.w || '', h: p.h || '' });
  return (await xhrSend('POST', `/api/chat/messages/${mid}/photos?${q}`, p.blob, { 'content-type': p.type })).photo;
}
$('#ch-form').addEventListener('submit', async e => {
  e.preventDefault();
  const ch = CHAT.cur, text = $('#ch-text').value.trim(), files = CHAT.pend.map(p => p.file);
  if (!ch || (!text && !files.length && !CHAT.editId)) return;
  const btn = $('#ch-send'); btn.disabled = true;
  try {
    if (CHAT.editId) {
      const { message } = await api(`chat/messages/${CHAT.editId}`, { method: 'PATCH', body: { body: text } });
      const i = CHAT.msgs.findIndex(x => x.id === message.id); if (i >= 0) CHAT.msgs[i] = message;
      chatClearComposer(); renderThread(); return;
    }
    const mentionIds = [...CHAT.ment].filter(([n]) => text.includes('@' + n)).map(([, id]) => id);
    const { message } = await api('chat/messages', { method: 'POST', body: { ch, body: text, mentionIds, withPhotos: files.length > 0 } });
    chatClearComposer();
    if (CHAT.cur === ch && !CHAT.msgs.some(x => x.id === message.id)) { CHAT.msgs.push(message); CHAT.readId = Math.max(CHAT.readId, message.id); renderThread(); toBottom(); }
    if (files.length) {
      if (files.length > 1) toast('ფოტოები იტვირთება…'); else toast('ფოტო იტვირთება…');
      for (const f of files) { try { message.photos.push(await sendChatPhoto(message.id, f)); renderThread(); toBottom(); } catch (err) { toast(err.message); } }
      if (!message.photos.length && !text) {
        await api(`chat/messages/${message.id}`, { method: 'DELETE' }).catch(() => {});
        CHAT.msgs = CHAT.msgs.filter(x => x.id !== message.id); renderThread();
        toast('ფოტო ვერ აიტვირთა, შეტყობინება არ გაიგზავნა.');
      }
    }
  } catch (err) { toast(err.message); } finally { btn.disabled = false; }
});

// შეკვეთის ბარათში: „საუბარი“ (წაუკითხავის რაოდენობით)
function renderOrderChatBtn() {
  const b = $('#od-chat'); if (!b) return;
  const t = CHAT.list?.threads.find(x => x.ch === `order:${odId}`);
  b.querySelector('span').textContent = t?.unread ? `საუბარი · ${t.unread} ახალი` : t?.last ? 'საუბარი' : 'საუბრის დაწყება';
}
$('#od-body').addEventListener('click', e => { if (!e.target.closest('#od-chat')) return; const id = odId; $('#dlg-order').close(); openChat(`order:${id}`); });

// ავტომატური განახლება
setInterval(pollThread, 3000);
setInterval(() => {
  if (!booted || document.visibilityState !== 'visible') return;
  const onList = document.body.dataset.view === 'chat' && !CHAT.cur;
  if (Date.now() - CHAT.listAt > (onList ? 10000 : 30000)) loadChatList();
}, 5000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && booted) { loadChatList(); pollThread(); } });

// ===== კალენდარი =====
// თვის ბადე (ორშაბათიდან): შეკვეთები (მიტანის დღით, თუ არ არის — შეკვეთის თარიღით), ვადიანი დავალებები და ცვლები.
// შეკვეთები და დავალებები უკვე ჩატვირთულია; ცვლებს ბადის პერიოდზე ერთხელ ვითხოვთ (თვეზე).
const CAL = { month: null, sel: null, who: 'all', shifts: {}, loading: null };
const WD_SHORT = ['ორ', 'სა', 'ოთ', 'ხუ', 'პა', 'შა', 'კვ'];
const calDayOfOrder = o => o.dueAt ? toDateInput(new Date(o.dueAt)) : dayOf(o.date);
const calMonthKey = d => d.slice(0, 7);
function calRange(monthKey) {
  const [y, m] = monthKey.split('-').map(Number);
  const first = new Date(y, m - 1, 1), start = new Date(first);
  start.setDate(1 - ((first.getDay() + 6) % 7));            // ორშაბათი
  const days = [];
  for (let i = 0; i < 42; i++) { const d = new Date(start); d.setDate(start.getDate() + i); days.push(toDateInput(d)); }
  return days;
}
function calItems(day) {
  const mine = CAL.who === 'mine';
  const orders = db.orders.filter(o => o.status !== 'cancelled' && calDayOfOrder(o) === day && (!mine || o.assigneeId === ME.id || o.cb === ME.id))
    .sort((a, b) => (a.dueAt || '9').localeCompare(b.dueAt || '9') || (a.number || 0) - (b.number || 0));
  const tasks = db.tasks.filter(t => t.dueAt && toDateInput(new Date(t.dueAt)) === day && (!mine || t.assigneeId === ME.id))
    .sort((a, b) => (a.status === 'done') - (b.status === 'done') || a.dueAt.localeCompare(b.dueAt));
  const shifts = (CAL.shifts[calMonthKey(CAL.month)] || []).filter(x => x.date === day && (!mine || x.userId === ME.id))
    .sort((a, b) => a.start.localeCompare(b.start));
  return { orders, tasks, shifts };
}
async function loadCalShifts(force = false) {
  const key = calMonthKey(CAL.month);
  if (!force && CAL.shifts[key]) return;
  if (CAL.loading === key) return;
  CAL.loading = key;
  const days = calRange(key);
  try {
    const d = await api(`shifts?from=${days[0]}&to=${days[days.length - 1]}`);
    CAL.shifts[key] = d.shifts;
    if (document.body.dataset.view === 'calendar' && calMonthKey(CAL.month) === key) renderCalendar();
  } catch (e) { if (e.status !== 401) toast(e.message); }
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
    const out = day.slice(0, 7) !== key, late = it.orders.some(isLate) || it.tasks.some(t => t.status !== 'done' && isLate(t));
    const n = it.orders.length;
    const label = [`${d} ${MONTHS[Number(day.slice(5, 7)) - 1]}`, n ? `${n} შეკვეთა` : '', it.tasks.length ? `${it.tasks.length} დავალება` : '', it.shifts.length ? `${it.shifts.length} ცვლა` : ''].filter(Boolean).join(', ');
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
  const parts = [`<div class="cal-dh"><h3>${WEEKDAY_KA[dt.getDay()]}, ${dt.getDate()} ${MONTHS[dt.getMonth()]}</h3>${can.write ? `<button type="button" class="btn ghost sm" id="cal-new">+ შეკვეთა ამ დღეს</button>` : ''}</div>`];
  parts.push(`<section class="td-sec"><div class="td-h"><h3>შეკვეთები</h3><span class="cnt">${it.orders.length}</span></div>
    ${it.orders.map(tdOrder).join('') || '<p class="muted-card">ამ დღეს შეკვეთა არ არის.</p>'}</section>`);
  if (it.tasks.length) parts.push(`<section class="td-sec"><div class="td-h"><h3>დავალებები</h3><span class="cnt">${it.tasks.length}</span></div><div class="tlist">${it.tasks.map(tCard).join('')}</div></section>`);
  if (it.shifts.length || !shiftsKnown) parts.push(`<section class="td-sec"><div class="td-h"><h3>ცვლები</h3>${it.shifts.length ? `<span class="cnt">${it.shifts.length}</span>` : ''}</div>
    ${it.shifts.length ? `<div class="cal-shifts">${it.shifts.map(x => `<div class="cal-sh"><b>${esc(x.name)}</b><span>${esc(x.start)}–${esc(x.end)}</span><span class="shop-b">${esc(SHOP_SHORT[x.shop] || '')}</span></div>`).join('')}</div>` : '<p class="meta">იტვირთება…</p>'}</section>`);
  $('#cal-day').innerHTML = parts.join('');
}
(() => {
  const go = delta => { const d = dayDate(CAL.month); d.setMonth(d.getMonth() + delta, 1); CAL.month = toDateInput(d); renderCalendar(); };
  $('#cal-prev').onclick = () => go(-1);
  $('#cal-next').onclick = () => go(1);
  $('#cal-this').onclick = () => { const t = toDateInput(new Date()); CAL.month = t.slice(0, 7) + '-01'; CAL.sel = t; renderCalendar(); };
  $('#cal-back').onclick = () => show('today');
  $('#cal-who').addEventListener('click', e => { const b = e.target.closest('[data-who]'); if (!b) return; CAL.who = b.dataset.who; renderCalendar(); });
  $('#cal-grid').addEventListener('click', e => {
    const c = e.target.closest('[data-day]'); if (!c) return;
    CAL.sel = c.dataset.day;
    if (CAL.sel.slice(0, 7) !== calMonthKey(CAL.month)) CAL.month = CAL.sel.slice(0, 7) + '-01';
    renderCalendar();
    $('#cal-day').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  $('#cal-day').addEventListener('click', e => {
    if (e.target.closest('#cal-new')) { const day = CAL.sel; resetForm(); show('new'); $('#f-date').value = day; $('#form-title').textContent = `ახალი შეკვეთა · ${fmtDate(day)}`; return; }
    const mv = e.target.closest('[data-move]'), tk = e.target.closest('[data-take]');
    if (mv) { setOrder(mv.dataset.move, { status: mv.dataset.to }); return; }
    if (tk) { setOrder(tk.dataset.take, { assigneeId: ME.id }); return; }
    const dn = e.target.closest('[data-done]'); if (dn) { toggleDone(dn.dataset.done); return; }
    const row = e.target.closest('[data-oid]'); if (row) { openOrder(row.dataset.oid); return; }
    const tc = e.target.closest('.tcard'); if (tc) openTask(tc.dataset.id);
  });
})();

// ===== აქტივობის ჟურნალი (მფლობელი/მენეჯერი) =====
// ერთი დღე თბილისის დროით: ვინ რა გააკეთა. სერვერი აწყობს არსებული ჩანაწერებიდან (GET /api/activity).
const ACT = { day: null, user: '', filter: 'all', items: [], more: false, loading: false, err: '' };
const ACT_ICON = { order: 'i-board', task: 'i-task', writeoff: 'i-waste', checklist: 'i-check', shift: 'i-cal' };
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
  if (ACT.loading && !ACT.items.length) { box.innerHTML = '<p class="meta">იტვირთება…</p>'; return; }
  if (ACT.err) { box.innerHTML = `<p class="muted-card">${esc(ACT.err)}</p>`; return; }
  const items = ACT.items.filter(i => ACT.filter === 'all' || (ACT.filter === 'other' ? !['order', 'task'].includes(actGroup(i.kind)) : actGroup(i.kind) === ACT.filter));
  if (!items.length) { box.innerHTML = '<p class="muted-card">ამ დღეს ჩანაწერი არ არის.</p>'; return; }
  let hour = null;
  box.innerHTML = items.map(i => {
    const d = new Date(i.at), h = d.getHours();
    const head = h !== hour ? `<div class="act-h">${pad(h)}:00</div>` : '';
    hour = h;
    const detail = i.kind === 'order_due' ? `${i.from ? fmtWhen(i.from) : '—'} → ${i.to ? fmtWhen(i.to) : '—'}` : i.detail;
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
  $('#act-back').onclick = () => show('today');
  $('#act-user').onchange = e => { ACT.user = e.target.value; ACT.items = []; loadActivity(); };
  $('#act-filter').addEventListener('click', e => { const b = e.target.closest('[data-af]'); if (!b) return; ACT.filter = b.dataset.af; renderActivity(); });
  $('#act-list').addEventListener('click', e => { const b = e.target.closest('[data-link]'); if (b) openNotifLink(b.dataset.link); });
})();

// ===== ავტომატიზაციები (მფლობელი/მენეჯერი) =====
// „როცა … → მაშინ …“ წესები შეკვეთებისთვის. სერვერი ასრულებს შეკვეთის შექმნისა და სტატუსის ცვლილებისას.
const AU = { list: [], loaded: false, editing: null };
const AU_SHOP = { mono: 'Mono Flowers', friends: 'Friends Flower Shop' };
function auSentence(r) {
  const when = r.trigger === 'order_created' ? 'როცა ახალი შეკვეთა შეიქმნება' : `როცა შეკვეთა გახდება „${STATUS_KA[r.status] || r.status}“`;
  const filt = [r.shop ? AU_SHOP[r.shop] : '', r.delivery === 'delivery' ? 'მიტანით' : r.delivery === 'pickup' ? 'თვითგატანით' : ''].filter(Boolean).join(', ');
  const who = esc(r.userName || '—');
  const then = r.action === 'assign' ? `მიანიჭე: ${who} (თუ შემსრულებელი ჯერ არ ჰყავს)`
    : r.action === 'notify' ? `შეატყობინე: ${who}`
    : `შექმენი დავალება „${esc(r.taskTitle)}“${r.userId ? `, შემსრულებელი ${who}` : ''}${r.taskDueMin != null ? `, ვადა ${auDueText(r.taskDueMin)}` : ''}`;
  return `<b>${when}</b>${filt ? ` <span class="meta">(${esc(filt)})</span>` : ''}<br>→ ${then}`;
}
const auDueText = m => m === 0 ? 'მაშინვე' : m % 60 === 0 ? `${m / 60} სთ-ში` : `${m} წთ-ში`;
async function loadAutomations() {
  try { AU.list = (await api('automations')).automations; AU.loaded = true; renderAutomations(); }
  catch (e) { if (e.status !== 401) { toast(e.message); if (!AU.loaded) { AU.list = []; renderAutomations(); } } }
}
function renderAutomations() {
  const box = $('#au-list');
  if (!AU.loaded) { box.innerHTML = '<p class="meta">იტვირთება…</p>'; return; }
  box.innerHTML = AU.list.map(r => `<article class="card au-card${r.active ? '' : ' off'}" data-id="${r.id}">
    <p class="au-s">${auSentence(r)}</p>
    <div class="au-meta"><span class="meta">${r.fired ? `შესრულდა ${r.fired}-ჯერ` : 'ჯერ არ შესრულებულა'}${r.by ? ` · დაამატა ${esc(r.by)}` : ''}</span></div>
    <div class="card-a">
      <button class="btn ghost sm" data-autog="${r.id}">${r.active ? 'გამორთვა' : 'ჩართვა'}</button>
      <button class="btn ghost sm" data-auedit="${r.id}"><svg class="ic"><use href="#i-edit"/></svg>შეცვლა</button>
      <button class="btn danger sm" data-audel="${r.id}"><svg class="ic"><use href="#i-trash"/></svg>წაშლა</button>
    </div>
  </article>`).join('') || `<div class="muted-card au-empty"><p>წესი ჯერ არ არის. მაგალითად:</p>
    <ul><li>როცა შეკვეთა გახდება „მზადაა“ (Mono, მიტანით) → მიანიჭე კურიერს</li><li>როცა ახალი შეკვეთა შეიქმნება → შეატყობინე მენეჯერს</li><li>როცა შეკვეთა გახდება „აწყობაშია“ → შექმენი დავალება „ბარათის დაწერა“</li></ul></div>`;
}
function auFormSync() {
  const trig = $('#au-trigger').value, act = $('#au-action').value;
  $('#au-status-l').hidden = trig !== 'order_status';
  $('#au-task-l').hidden = act !== 'task'; $('#au-due-l').hidden = act !== 'task';
  $('#au-user-l').querySelector('span').textContent = act === 'task' ? 'შემსრულებელი (არასავალდებულო)' : act === 'assign' ? 'ვის მიენიჭოს' : 'ვის შეატყობინოს';
  const sel = $('#au-user'), keep = sel.value;
  const people = db.team.filter(u => u.active !== false);
  sel.innerHTML = (act === 'task' ? '<option value="">არავინ</option>' : '<option value="" disabled>აირჩიეთ…</option>') + people.map(u => `<option value="${u.id}">${esc(u.name)} · ${esc(ROLE_KA[u.role] || u.role)}</option>`).join('');
  sel.value = keep && people.some(u => String(u.id) === keep) ? keep : '';
}
function openAutoForm(r) {
  AU.editing = r ? r.id : null;
  $('#au-title').textContent = r ? 'წესის შეცვლა' : 'ახალი წესი';
  $('#au-trigger').value = r?.trigger || 'order_status';
  $('#au-status').innerHTML = Object.keys(STATUS_KA).map(s => `<option value="${s}">${esc(STATUS_KA[s])}</option>`).join('');
  $('#au-status').value = r?.status || 'ready';
  $('#au-shop').value = r?.shop || ''; $('#au-delivery').value = r?.delivery || '';
  $('#au-action').value = r?.action || 'assign';
  auFormSync();
  $('#au-user').value = r?.userId != null ? String(r.userId) : '';
  $('#au-task').value = r?.taskTitle || ''; $('#au-due').value = r?.taskDueMin != null ? String(r.taskDueMin) : '';
  $('#au-err').textContent = '';
  $('#dlg-auto').showModal();
}
(() => {
  $('#au-back').onclick = () => show('today');
  $('#au-new').onclick = () => openAutoForm(null);
  $('#au-trigger').onchange = auFormSync; $('#au-action').onchange = auFormSync;
  $('#au-form').addEventListener('submit', async e => {
    e.preventDefault();
    const act = $('#au-action').value, uid = $('#au-user').value;
    const body = { trigger: $('#au-trigger').value, status: $('#au-trigger').value === 'order_status' ? $('#au-status').value : null,
      shop: $('#au-shop').value || null, delivery: $('#au-delivery').value || null, action: act, userId: uid ? Number(uid) : null,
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
// სერვერი ქმნის: შემსრულებლად დანიშვნა, ჩატში მოხსენიება, კომენტარი დავალებაზე, შეკვეთის სტატუსი, მისატანი შეკვეთა (კურიერს).
// განახლება: ყოველ წუთში (ხილულ გვერდზე) და გვერდზე დაბრუნებისას.
const NT = { items: [], more: false, unread: 0, at: 0, loading: false };
const NT_ICON = { order_assigned: 'i-board', order_status: 'i-board', order_ready: 'i-pin', task_assigned: 'i-list', task_done: 'i-check', task_comment: 'i-chat', mention: 'i-at' };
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
    NT.unread = r.unread; NT.at = Date.now();
    updateNotifBadge();
    if ($('#dlg-notif').open) renderNotifs();
  } catch (e) { if (e.status && e.status !== 401 && $('#dlg-notif').open) toast(e.message); }
  finally { NT.loading = false; }
}
function renderNotifs() {
  const box = $('#nt-list');
  $('#nt-all').hidden = !NT.unread; $('#nt-more').hidden = !NT.more;
  if (!NT.items.length) { box.innerHTML = '<p class="meta nt-empty">ახალი არაფერია. აქ გამოჩნდება, როცა შეკვეთას ან დავალებას მოგანდობენ, ჩატში მოგიხსენიებენ ან თქვენს შეკვეთას სტატუსი შეეცვლება.</p>'; return; }
  box.innerHTML = NT.items.map(n => `<button type="button" class="nt${n.read ? '' : ' new'}" data-nt="${n.id}">
      <span class="nt-ic"><svg class="ic"><use href="#${NT_ICON[n.kind] || 'i-bell'}"/></svg></span>
      <span class="nt-main"><b>${esc(n.title)}</b>${n.body ? `<span class="nt-body">${esc(n.body)}</span>` : ''}<small>${n.actor ? `${esc(n.actor)} · ` : ''}${ntAgo(n.at)}</small></span>
    </button>`).join('');
}
async function markNotifs(body) {
  try { const r = await api('notifications/read', { method: 'POST', body }); NT.unread = r.unread; updateNotifBadge(); }
  catch (e) { if (e.status !== 401) toast(e.message); }
}
// ბმულის გახსნა: 'order:12' | 'task:5' | 'chat:<არხი>@<id>'
function openNotifLink(link) {
  let m;
  if ((m = /^order:(\d+)$/.exec(link))) {
    if (db.orders.some(o => sameId(o.id, m[1]))) { openOrder(m[1]); return true; }
    toast(isRole('courier') ? 'ეს შეკვეთა თქვენს სიაში აღარ არის.' : 'ეს შეკვეთა ვერ მოიძებნა. შესაძლოა წაშლილია.'); return false;
  }
  if ((m = /^task:(\d+)$/.exec(link))) {
    if (taskById(m[1])) { openTask(m[1]); return true; }
    toast('ეს დავალება ვერ მოიძებნა. შესაძლოა წაშლილია.'); return false;
  }
  if ((m = /^chat:([a-z]+(?::\d+)?)@\d+$/.exec(link))) { openChat(m[1]); return true; }
  return false;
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
  loadChatList(); loadNotifs();
  show('today');   // ყველას მთავარი ეკრანი — „დღეს“ (მენეჯერს „დღის მიმოხილვა“ ერთი შეხებით აქვს)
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
  startUI(); saveCache();
}
$('#btn-retry').onclick = boot;
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') maybeSync(10000); });
// iOS Safari-ში „უკან“ ღილაკით (bfcache) დაბრუნებისას
window.addEventListener('pageshow', e => { if (e.persisted) { if (!booted) location.reload(); else maybeSync(0); } });
boot();
