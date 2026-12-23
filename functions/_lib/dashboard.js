// დღის მიმოხილვა: ერთი D1 batch, თბილისის კალენდარული დღე (UTC+4).
import { HttpError } from './db.js';
import { isDate, tbilisiToday, dayShift, nearToday, ensureRuns, ONE_RUN } from './checklists.js';

const n = v => Number(v) || 0;

export function parseQuery(sp) {
  const raw = sp.get('date');
  if (raw && !isDate(raw)) throw new HttpError(400, 'თარიღი არასწორია.');
  const date = raw || tbilisiToday();
  return { date };
}

// თბილისის დღე D UTC-ში: [D-1 20:00, D 20:00)
export function dayWindow(date) {
  return { start: `${dayShift(date, -1)} 20:00:00`, end: `${date} 20:00:00` };
}

// გაყიდვად და შემოსავლად მხოლოდ „გაყიდულია“ (delivered) ითვლება; მოსამზადებელი და გაუქმებული ცალკე რაოდენობებია
function aggOrders(rows) {
  let count = 0, revenue = 0, cancelled = 0, open = 0;
  for (const o of rows) {
    if (o.status === 'delivered') { count++; revenue += o.price == null ? 0 : Number(o.price); }
    else if (o.status === 'cancelled') cancelled++;
    else open++;
  }
  return { count, revenue, open, cancelled };
}

function clOverdue(r, date, today) {
  if (r.total && r.done === r.total) return false;
  if (date < today) return true;
  if (date > today) return false;
  if (!r.due_time) return false;
  const now = new Date(Date.now() + 4 * 3600e3);
  const hm = now.getUTCHours() * 60 + now.getUTCMinutes();
  const [h, m] = String(r.due_time).split(':').map(Number);
  return hm > h * 60 + m;
}

export async function loadDashboard(db, { date }) {
  const today = tbilisiToday();
  const { start, end } = dayWindow(date);
  const weekDate = dayShift(date, -7);
  const trendFrom = dayShift(date, -6);
  const dueLimit = date < today ? `${date}T20:00:00.000Z` : new Date().toISOString();

  // დღევანდელი ± 1 დღის ჩეკლისტები ჯერ შეიქმნას (თუ ჯერ არავის გახსნია დავალებების ჩანართი)
  if (nearToday(date)) await ensureRuns(db, date);

  const [ordersR, overdueR, weekR, trendR, woR, flowersR, tasksR, clR, shiftsR, actR, usersR] = await db.batch([
    db.prepare(`SELECT status, price FROM orders o WHERE o.date = ?`).bind(date),
    db.prepare(`SELECT o.id, o.number, o.status, o.price, o.due_at FROM orders o
      WHERE o.status NOT IN ('delivered', 'cancelled') AND o.due_at IS NOT NULL AND o.due_at < ?
      ORDER BY o.due_at ASC LIMIT 40`).bind(dueLimit),
    db.prepare(`SELECT status, price FROM orders o WHERE o.date = ?`).bind(weekDate),
    db.prepare(`SELECT o.date AS d,
        COUNT(*) AS cnt, COALESCE(SUM(o.price), 0) AS revenue
      FROM orders o WHERE o.date BETWEEN ? AND ? AND o.status = 'delivered'
      GROUP BY o.date`).bind(trendFrom, date),
    db.prepare(`SELECT w.id AS wid, i.flower_name, i.qty FROM write_offs w JOIN write_off_items i ON i.write_off_id = w.id WHERE w.date = ?`).bind(date),
    db.prepare(`SELECT i.flower_name AS name, SUM(i.qty) AS qty
      FROM order_items i JOIN orders o ON o.id = i.order_id
      WHERE o.date = ? AND o.status = 'delivered'
      GROUP BY i.flower_name ORDER BY qty DESC LIMIT 8`).bind(date),
    db.prepare(`SELECT t.id, t.title, t.status, t.assignee_id, u.name AS assignee_name, t.due_at, t.completed_at, t.completed_by, t.created_at
      FROM tasks t LEFT JOIN users u ON u.id = t.assignee_id
      WHERE t.created_at < ?
        AND (t.status != 'done' OR t.completed_at >= ? OR (t.completed_at >= ? AND t.completed_at < ?))`).bind(end, end, start, end),
    db.prepare(`SELECT r.id, r.name, r.start_time, r.due_time,
        (SELECT COUNT(*) FROM checklist_run_items i WHERE i.run_id = r.id) AS total,
        (SELECT COUNT(*) FROM checklist_run_items i WHERE i.run_id = r.id AND i.checked = 1) AS done
      FROM checklist_runs r WHERE r.date = ? AND ${ONE_RUN} ORDER BY r.id`).bind(date),
    db.prepare(`SELECT s.id, s.user_id, u.name, s.start_time, s.end_time, s.note
      FROM shifts s JOIN users u ON u.id = s.user_id
      WHERE s.date = ? ORDER BY s.start_time, u.name`).bind(date),
    db.prepare(`SELECT 'sales' AS k, created_by AS id, COUNT(*) AS n, COALESCE(SUM(price), 0) AS sum FROM orders
        WHERE date = ?1 AND status = 'delivered' AND created_by IS NOT NULL GROUP BY created_by
      UNION ALL
      SELECT 'tasks', completed_by, COUNT(*), 0 FROM tasks
        WHERE completed_at >= ?2 AND completed_at < ?3 AND completed_by IS NOT NULL GROUP BY completed_by
      UNION ALL
      SELECT 'checks', user_id, COUNT(*), 0 FROM checklist_log
        WHERE action = 'check' AND at >= ?2 AND at < ?3 AND user_id IS NOT NULL GROUP BY user_id`).bind(date, start, end),
    db.prepare('SELECT id, name, role, active FROM users'),
  ]);

  const orders = aggOrders(ordersR.results);
  const weekAgg = aggOrders(weekR.results);
  const byD = new Map(trendR.results.map(r => [r.d, r]));
  const trend = [];
  for (let i = 0; i < 7; i++) {
    const d = dayShift(trendFrom, i);
    const row = byD.get(d);
    trend.push({ date: d, count: n(row?.cnt), revenue: n(row?.revenue) });
  }

  const woIds = new Set(), woFlowers = new Map();
  let stems = 0;
  for (const r of woR.results) {
    woIds.add(r.wid);
    stems += n(r.qty);
    woFlowers.set(r.flower_name, n(woFlowers.get(r.flower_name)) + n(r.qty));
  }

  let open = 0, overdue = 0, done = 0;
  const people = new Map();
  const person = (id, name) => {
    const k = id == null ? 'none' : String(id);
    if (!people.has(k)) people.set(k, { id: id ?? null, name: name || 'თავისუფალი', open: 0, overdue: 0, done: 0, late: [] });
    return people.get(k);
  };
  for (const t of tasksR.results) {
    const openAtEnd = t.status !== 'done' || (t.completed_at && t.completed_at >= end);
    const doneToday = t.completed_at && t.completed_at >= start && t.completed_at < end;
    const isLate = openAtEnd && t.due_at && t.due_at < dueLimit;
    const p = person(t.assignee_id ?? null, t.assignee_name);
    if (openAtEnd) { open++; p.open++; }
    if (isLate) { overdue++; p.overdue++; p.late.push({ id: t.id, title: t.title, dueAt: t.due_at }); }
    if (doneToday) { done++; p.done++; }
  }

  const act = { sales: new Map(), revenue: new Map(), tasks: new Map(), checks: new Map() };
  for (const r of actR.results) { act[r.k].set(r.id, n(r.n)); if (r.k === 'sales') act.revenue.set(r.id, n(r.sum)); }
  const activeIds = new Set();
  for (const m of Object.values(act)) for (const id of m.keys()) activeIds.add(id);
  const staff = usersR.results
    .filter(u => u.active || activeIds.has(u.id))
    .map(u => ({
      id: u.id, name: u.name, role: u.role,
      sales: act.sales.get(u.id) || 0,
      revenue: act.revenue.get(u.id) || 0,
      tasksDone: act.tasks.get(u.id) || 0,
      checklistChecks: act.checks.get(u.id) || 0,
    }))
    .sort((a, b) => a.name.localeCompare(b.name, 'ka'));

  return {
    date,
    orders: {
      ...orders,
      overdue: overdueR.results.map(o => ({ id: o.id, number: o.number, status: o.status, price: o.price, dueAt: o.due_at })),
    },
    weekAgo: { date: weekDate, count: weekAgg.count, revenue: weekAgg.revenue },
    trend,
    writeoffs: {
      count: woIds.size,
      stems,
      flowers: [...woFlowers.entries()].map(([name, qty]) => ({ name, qty })).sort((a, b) => b.qty - a.qty),
    },
    flowers: flowersR.results.map(r => ({ name: r.name, qty: n(r.qty) })),
    tasks: {
      open, overdue, done,
      byPerson: [...people.values()].map(p => ({ id: p.id, name: p.name, open: p.open, overdue: p.overdue, done: p.done, late: p.late })),
    },
    checklists: clR.results.map(r => ({
      id: r.id, name: r.name, start: r.start_time ?? null, due: r.due_time ?? null,
      total: n(r.total), done: n(r.done), overdue: clOverdue(r, date, today),
    })),
    shifts: shiftsR.results.map(s => ({ id: s.id, userId: s.user_id, name: s.name, start: s.start_time, end: s.end_time, note: s.note || '' })),
    staff,
  };
}
