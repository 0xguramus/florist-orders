// ფლორისტების ქულები. წესები (Gurami, 2026-12-25):
//   დღეში მაქსიმუმ 10: ცვლის ჩეკლისტები ვადაში — 6 (იმ დღის სიებზე იყოფა), თაიგულის ფოტო — 2 (ორი ითვლება). დაგვიანებული სია — 1.
//   Boss-ის დავალება ვადაში — 5, დაგვიანებით — 1; დღის ათს ემატება. საკუთარი თავისთვის მიცემული, უვადო დავალება, გაყიდვა, ჩამოწერა და ჩატი არ ითვლება.
// ქულა ბაზაში არ იწერება: ყოველ ჯერზე ნამდვილი ჩანაწერებიდან ითვლება (compute), ამიტომ მოხსნილი მონიშვნა ან წაშლილი ფოტო თვითონ აკლდება.
// სია საერთოა: ქულას იღებს ყველა, ვის ცვლაშიც მისი ვადა ხვდება. ფლორისტის მიერ დღის დასრულების მერე ჩაწერილი ან შეცვლილი ცვლა Boss-ის თანხმობას ელოდება.
// პირველი TRIAL_DAYS დღის ქულები მხოლოდ ჩანს და თანხად არ იქცევა. დამტკიცებული თვე (point_months) აღარ იცვლება.
import { HttpError } from './db.js';
import { isDate, dayShift, dayDiff, tbilisiToday, ONE_RUN } from './checklists.js';
import { cfgStmt, parseCfg, countsOn, priceOf } from './points-cfg.js';

export const LISTS = 6, PHOTO = 2, PHOTOS_MAX = 2, TASK = 5, LATE = 1, DAY_MAX = LISTS + PHOTO * PHOTOS_MAX;
export const VOID_DAYS = 3;                    // რამდენი დღე შეუძლია Boss-ს ქულის მოხსნა
const AFTER_MIN = 60;                          // დახურვის სიის ვადა ცვლის დასრულების შემდეგაა: ამდენი წუთი ისევ იმ ცვლისაა
const SLIP_MS = 10 * 60e3;                     // შემთხვევით მოხსნილი და 10 წუთში დაბრუნებული მონიშვნა თავის დროს ინარჩუნებს

export const isMonth = v => typeof v === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(v);
export const monthOf = d => d.slice(0, 7);
export const nextMonth = m => { const [y, n] = m.split('-').map(Number); return n === 12 ? `${y + 1}-01` : `${y}-${String(n + 1).padStart(2, '0')}`; };
const lastDay = m => dayShift(nextMonth(m) + '-01', -1);
const min = t => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const ms = v => v ? Date.parse(v.includes('T') ? v : v.replace(' ', 'T') + 'Z') : null;      // D1 datetime (UTC) ან ISO
const dayAt = t => new Date(t + 4 * 3600e3).toISOString().slice(0, 10);                        // თბილისის დღე
const sqlUtc = d => new Date(Date.parse(d + 'T00:00:00+04:00')).toISOString().slice(0, 19).replace('T', ' ');
const iso = t => t == null ? null : new Date(t).toISOString();

// ერთი თვის ყველა ჩანაწერი ერთ batch-ში (მხოლოდ SELECT; იხ. _lib/preload.js)
export function monthStmts(db, month) {
  const a = month + '-01', z = lastDay(month), from = sqlUtc(a), to = sqlUtc(dayShift(z, 1));
  return [
    cfgStmt(db),
    db.prepare(`SELECT id, name, active FROM users WHERE role = 'florist' ORDER BY id`),
    db.prepare(`SELECT s.id, s.user_id, s.date, s.start_time, s.end_time, s.created_at, s.updated_at, COALESCE(u.role, '') AS by_role FROM shifts s LEFT JOIN users u ON u.id = COALESCE(s.updated_by, s.created_by) WHERE s.date >= ? AND s.date <= ? ORDER BY s.date, s.start_time, s.id`).bind(a, z),
    db.prepare(`SELECT r.id, r.date, r.name, r.due_time FROM checklist_runs r WHERE r.date >= ? AND r.date <= ? AND r.due_time IS NOT NULL AND instr(',' || r.roles || ',', ',florist,') > 0 AND ${ONE_RUN} ORDER BY r.date, r.due_time, r.id`).bind(a, z),
    db.prepare(`SELECT i.id, i.run_id, i.checked, i.checked_at, COALESCE(u.role, '') AS by_role FROM checklist_run_items i JOIN checklist_runs r ON r.id = i.run_id LEFT JOIN users u ON u.id = i.checked_by WHERE r.date >= ? AND r.date <= ?`).bind(a, z),
    db.prepare(`SELECT l.item_id, l.action, l.at FROM checklist_log l JOIN checklist_runs r ON r.id = l.run_id WHERE r.date >= ? AND r.date <= ? ORDER BY l.id`).bind(a, z),
    db.prepare(`SELECT t.id, t.title, t.due_at, t.status, t.completed_at, COALESCE(t.assignee_id, t.completed_by) AS user_id FROM tasks t JOIN users c ON c.id = t.created_by AND c.role = 'owner'
      WHERE t.due_at IS NOT NULL AND ((t.status = 'done' AND t.completed_at >= ?1 AND t.completed_at < ?2) OR t.status != 'done') ORDER BY t.due_at, t.id`).bind(from, to),
    db.prepare(`SELECT id, user_id, date, name, created_at FROM bouquet_photos WHERE date >= ? AND date <= ? ORDER BY id`).bind(a, z),
    db.prepare(`SELECT id, user_id, kind, ref, mark, date, reason, created_at FROM point_marks WHERE date >= ? AND date <= ?`).bind(a, z),
    db.prepare(`SELECT * FROM point_months WHERE month = ?`).bind(month),
  ];
}

// პუნქტის მონიშვნის დრო ჟურნალიდან: ბოლო მონიშვნა, ოღონდ SLIP_MS-ში გასწორებული შეცდომა დროს არ ცვლის
function tickTimes(log) {
  const t = new Map();   // item → { at, off }
  for (const l of log) {
    const x = t.get(l.item_id), now = ms(l.at);
    if (l.action === 'uncheck') { if (x) x.off = now; }
    else t.set(l.item_id, x?.off != null && now - x.off <= SLIP_MS ? { at: x.at, off: null } : { at: now, off: null });
  }
  return t;
}
// LISTS ქულა n სიაზე: 6 | 3+3 | 2+2+2 | 2+2+1+1
const share = (n, i) => Math.floor(LISTS / n) + (i < LISTS % n ? 1 : 0);

// rows — monthStmts-ის შედეგები (results), now — ms. აბრუნებს { cfg, users: [{ id, name, active, days, trial, paid }], pending }
export function compute(rows, month, now = Date.now()) {
  const [cfgR, users, shifts, runs, items, log, tasks, photos, marks, closed] = rows, cfg = parseCfg(cfgR[0]?.value), today = dayAt(now);
  if (!cfg) return { cfg, today, users: [], pending: [], closed: [] };
  const ticks = tickTimes(log), byRun = new Map(), mark = new Map(marks.map(m => [`${m.user_id}:${m.kind}:${m.ref}`, m]));
  for (const i of items) (byRun.get(i.run_id) || byRun.set(i.run_id, []).get(i.run_id)).push(i);
  // სიის მდგომარეობა: at — როდის დასრულდა ბოლო პუნქტი; Boss-ის მიერ მთლიანად მონიშნული სია ფლორისტს ქულას არ აძლევს
  const list = runs.filter(r => r.date >= cfg.start).map(r => {
    const it = byRun.get(r.id) || [], done = it.length > 0 && it.every(i => i.checked), due = Date.parse(`${r.date}T${r.due_time}:59+04:00`);
    const at = done ? Math.max(...it.map(i => ticks.get(i.id)?.at ?? ms(i.checked_at) ?? 0)) : null;
    return { ...r, due, at, byBoss: done && !it.some(i => i.by_role === 'florist') };
  });
  const pending = [];
  const out = users.map(u => {
    const days = new Map(), day = d => days.get(d) || days.set(d, { date: d, trial: d < cfg.payFrom, shift: null, waiting: false, items: [] }).get(d);
    const put = (d, x) => {
      const v = mark.get(`${u.id}:${x.kind}:${x.ref}`);
      if (v?.mark === 'void') Object.assign(x, { lost: x.pts, pts: 0, state: 'void', reason: v.reason, markId: v.id });
      day(d).items.push(x);
    };
    // ცვლები: დღის დასრულების შემდეგ ფლორისტის ჩაწერილი/შეცვლილი ცვლა თანხმობამდე არ ითვლება
    const mine = shifts.filter(s => s.user_id === u.id && s.date >= cfg.start), spans = new Map();
    for (const s of mine) {
      const d = day(s.date), ok = mark.get(`${u.id}:shift:${s.id}`), late = s.by_role !== 'owner' && dayAt(ms(s.updated_at || s.created_at)) > s.date;
      (d.shift ||= []).push(`${s.start_time}–${s.end_time}`);
      if (late && !(ok?.mark === 'ok' && ms(ok.created_at) >= ms(s.updated_at || s.created_at))) { d.waiting = true; pending.push({ id: s.id, userId: u.id, name: u.name, date: s.date, start: s.start_time, end: s.end_time }); continue; }
      (spans.get(s.date) || spans.set(s.date, []).get(s.date)).push([min(s.start_time), min(s.end_time) + AFTER_MIN]);
    }
    for (const [d, sp] of spans) {
      const ls = list.filter(r => r.date === d && sp.some(([a, z]) => { const t = min(r.due_time); return t >= a && t <= z; }));
      ls.forEach((r, i) => {
        const max = share(ls.length, i), late = r.at > r.due, base = { kind: 'list', ref: r.id, title: r.name, due: iso(r.due - 59e3), at: iso(r.at), max };
        if (r.at == null) put(d, { ...base, pts: 0, state: now > r.due ? (d < today ? 'missed' : 'overdue') : 'open' });
        else if (r.byBoss) put(d, { ...base, pts: 0, state: 'boss' });
        else put(d, { ...base, pts: late ? Math.min(LATE, max) : max, state: late ? 'late' : 'ok' });
      });
    }
    const n = {};
    for (const p of photos) if (p.user_id === u.id && p.date >= cfg.start) {
      const x = { kind: 'photo', ref: p.id, title: p.name, at: iso(ms(p.created_at)), max: PHOTO, pts: 0, state: 'noshift' };
      const gone = mark.get(`${u.id}:photo:${p.id}`)?.mark === 'void';
      if (spans.has(p.date)) Object.assign(x, gone || (n[p.date] = (n[p.date] || 0) + 1) <= PHOTOS_MAX ? { pts: PHOTO, state: 'ok' } : { state: 'extra' });
      put(p.date, x);
    }
    for (const t of tasks) if (t.user_id === u.id) {
      const due = ms(t.due_at), at = ms(t.completed_at), base = { kind: 'task', ref: t.id, title: t.title, due: t.due_at, at: iso(at), max: TASK };
      if (t.status !== 'done') { if (monthOf(today) === month && countsOn(cfg, today) && dayAt(due) <= today) put(today, { ...base, at: null, pts: 0, state: now > due ? 'overdue' : 'open' }); continue; }
      if (dayAt(at) >= cfg.start) put(dayAt(at), { ...base, pts: at > due ? LATE : TASK, state: at > due ? 'late' : 'ok' });
    }
    const list_ = [...days.values()].map(d => ({ ...d, total: d.items.reduce((a, x) => a + x.pts, 0), base: d.items.reduce((a, x) => a + (x.kind === 'task' ? 0 : x.pts), 0) })).sort((a, b) => b.date.localeCompare(a.date));
    const total = ds => { const by = k => ds.reduce((a, d) => a + d.items.reduce((b, x) => b + (x.kind === k ? x.pts : 0), 0), 0), lists = by('list'), ph = by('photo'), tk = by('task'); return { lists, photos: ph, tasks: tk, points: lists + ph + tk }; };
    return { id: u.id, name: u.name, active: !!u.active, days: list_, trial: total(list_.filter(d => d.trial)), paid: total(list_.filter(d => !d.trial)) };
  });
  return { cfg, today, users: out.filter(u => u.active || u.trial.points || u.paid.points), pending, closed };
}
export const loadMonth = async (db, month, now) => compute((await db.batch(monthStmts(db, month))).map(r => r.results), month, now);

// პასუხი ეკრანისთვის. ფლორისტს მხოლოდ საკუთარი მონაცემები ეგზავნება, სხვისი არც სახელით
export function pointsOut(c, month, user) {
  const boss = user.role === 'owner', { cfg, today } = c;
  if (!cfg) return { on: false };
  const price = priceOf(cfg, month), rules = { lists: LISTS, photo: PHOTO, photos: PHOTOS_MAX, task: TASK, late: LATE, day: DAY_MAX, voidDays: VOID_DAYS };
  const users = c.users.filter(u => boss || u.id === user.id).map(u => {
    const z = c.closed.find(x => x.user_id === u.id);
    const paid = z ? { lists: z.lists, photos: z.photos, tasks: z.tasks, points: z.points } : u.paid;
    return { id: u.id, name: u.name, trial: u.trial, paid, amount: z ? z.amount : u.paid.points * price, days: u.days };
  });
  const first = monthOf(cfg.start), months = []; for (let m = first; m <= monthOf(today); m = nextMonth(m)) months.push(m);
  const closed = c.closed[0] ? { at: iso(ms(c.closed[0].approved_at)) } : null;
  return { on: true, month, months: months.length ? months : [first], today, start: cfg.start, trialEnd: cfg.trialEnd, payFrom: cfg.payFrom, price: closed ? c.closed[0].price : price, rules, users, closed,
    ...(boss ? { pending: c.pending, prices: cfg.prices, canClose: !closed && month < monthOf(today) && lastDay(month) >= cfg.payFrom } : {}) };
}

export async function requireOpenMonth(db, month) {
  if (await db.prepare('SELECT 1 FROM point_months WHERE month = ? LIMIT 1').bind(month).first()) throw new HttpError(409, 'ეს თვე უკვე დამტკიცებულია. შესაცვლელად ჯერ დამტკიცება გააუქმეთ.');
}
export { isDate, dayDiff, tbilisiToday, lastDay };
