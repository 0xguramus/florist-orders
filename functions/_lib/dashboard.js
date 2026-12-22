// დღის მიმოხილვა: ერთი D1 batch, თბილისის კალენდარული დღე (UTC+4).
import { HttpError } from './db.js';
import { isDate, tbilisiToday, dayShift, nearToday, ensureRuns, RUN_VISIBLE } from './checklists.js';

const STATUSES = ['new', 'assembling', 'ready', 'shipped', 'delivered', 'cancelled'];
const n = v => Number(v) || 0;

export function parseQuery(sp) {
  const raw = sp.get('date');
  if (raw && !isDate(raw)) throw new HttpError(400, 'თარიღი არასწორია.');
  const date = raw || tbilisiToday();
  const shop = sp.get('shop') || 'all';
  if (!['all', 'mono', 'friends'].includes(shop)) throw new HttpError(400, 'აირჩიეთ მაღაზია.');
  return { date, shop };
}

// თბილისის დღე D UTC-ში: [D-1 20:00, D 20:00)
export function dayWindow(date) {
  return { start: `${dayShift(date, -1)} 20:00:00`, end: `${date} 20:00:00` };
}

const orderShop = (alias, shop) => shop === 'all' ? { sql: '1=1', binds: [] } : { sql: `${alias}.shop = ?`, binds: [shop] };
// დავალება მაღაზიის გარეშე = ორივე მაღაზია, ამიტომ კონკრეტულ ფილტრშიც შედის
const taskShop = (alias, shop) => shop === 'all' ? { sql: '1=1', binds: [] } : { sql: `(${alias}.shop IS NULL OR ${alias}.shop = ?)`, binds: [shop] };
const shopEq = (alias, shop) => shop === 'all' ? { sql: '1=1', binds: [] } : { sql: `${alias}.shop = ?`, binds: [shop] };

function aggOrders(rows) {
  const byStatus = Object.fromEntries(STATUSES.map(s => [s, { count: 0, revenue: 0 }]));
  let count = 0, revenue = 0, cancelled = 0;
  for (const o of rows) {
    const st = byStatus[o.status];
    if (!st) continue;
    const p = o.price == null ? 0 : Number(o.price);
    st.count++;
    st.revenue += p;
    if (o.status === 'cancelled') cancelled++;
    else { count++; revenue += p; }
  }
  return { count, revenue, cancelled, byStatus };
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

export async function loadDashboard(db, { date, shop }) {
  const today = tbilisiToday();
  const { start, end } = dayWindow(date);
  const weekDate = dayShift(date, -7);
  const trendFrom = dayShift(date, -6);
  const dueLimit = date < today ? `${date}T20:00:00.000Z` : new Date().toISOString();
  const os = orderShop('o', shop), ts = taskShop('t', shop), rs = shopEq('r', shop), ss = shopEq('s', shop);

  // დღევანდელი ± 1 დღის ჩეკლისტები ჯერ შეიქმნას (თუ ჯერ არავის გახსნია დავალებების ჩანართი)
  if (nearToday(date)) await ensureRuns(db, date);

  const [ordersR, unassignedR, overdueR, weekR, trendR, woR, flowersR, tasksR, clR, shiftsR, actR, usersR] = await db.batch([
    db.prepare(`SELECT id, number, status, price, due_at, shop, created_by FROM orders o WHERE o.date = ? AND ${os.sql}`).bind(date, ...os.binds),
    db.prepare('SELECT COUNT(*) AS n FROM orders WHERE date = ? AND shop IS NULL').bind(date),
    db.prepare(`SELECT o.id, o.number, o.status, o.price, o.due_at, o.shop FROM orders o
      WHERE o.status NOT IN ('delivered', 'cancelled') AND o.due_at IS NOT NULL AND o.due_at < ? AND ${os.sql}
      ORDER BY o.due_at ASC LIMIT 40`).bind(dueLimit, ...os.binds),
    db.prepare(`SELECT status, price FROM orders o WHERE o.date = ? AND ${os.sql}`).bind(weekDate, ...os.binds),
    db.prepare(`SELECT o.date AS d,
        SUM(CASE WHEN o.status != 'cancelled' THEN 1 ELSE 0 END) AS cnt,
        COALESCE(SUM(CASE WHEN o.status != 'cancelled' THEN o.price ELSE 0 END), 0) AS revenue
      FROM orders o WHERE o.date BETWEEN ? AND ? AND ${os.sql}
      GROUP BY o.date`).bind(trendFrom, date, ...os.binds),
    db.prepare(`SELECT w.id AS wid, i.flower_name, i.qty FROM write_offs w JOIN write_off_items i ON i.write_off_id = w.id WHERE w.date = ?`).bind(date),
    db.prepare(`SELECT i.flower_name AS name, SUM(i.qty) AS qty
      FROM order_items i JOIN orders o ON o.id = i.order_id
      WHERE o.date = ? AND o.status != 'cancelled' AND ${os.sql}
      GROUP BY i.flower_name ORDER BY qty DESC LIMIT 8`).bind(date, ...os.binds),
    db.prepare(`SELECT t.id, t.title, t.status, t.assignee_id, u.name AS assignee_name, t.shop, t.due_at, t.completed_at, t.completed_by, t.created_at
      FROM tasks t LEFT JOIN users u ON u.id = t.assignee_id
      WHERE t.created_at < ? AND ${ts.sql}
        AND (t.status != 'done' OR t.completed_at >= ? OR (t.completed_at >= ? AND t.completed_at < ?))`).bind(end, ...ts.binds, end, start, end),
    db.prepare(`SELECT r.id, r.name, r.shop, r.start_time, r.due_time,
        (SELECT COUNT(*) FROM checklist_run_items i WHERE i.run_id = r.id) AS total,
        (SELECT COUNT(*) FROM checklist_run_items i WHERE i.run_id = r.id AND i.checked = 1) AS done
      FROM checklist_runs r WHERE r.date = ? AND ${RUN_VISIBLE} AND ${rs.sql} ORDER BY r.id`).bind(date, ...rs.binds),
    db.prepare(`SELECT s.id, s.user_id, u.name, s.shop, s.start_time, s.end_time, s.note
      FROM shifts s JOIN users u ON u.id = s.user_id
      WHERE s.date = ? AND ${ss.sql} ORDER BY s.start_time, u.name`).bind(date, ...ss.binds),
    db.prepare(`SELECT 'created' AS k, created_by AS id, COUNT(*) AS n FROM orders o
        WHERE o.date = ? AND o.created_by IS NOT NULL AND ${os.sql} GROUP BY created_by
      UNION ALL
      SELECT 'delivered', h.user_id, COUNT(DISTINCT h.order_id) FROM order_history h
        JOIN orders o ON o.id = h.order_id
        WHERE h.kind = 'status' AND h.new_val = 'delivered' AND h.at >= ? AND h.at < ? AND h.user_id IS NOT NULL AND ${os.sql}
        GROUP BY h.user_id
      UNION ALL
      SELECT 'tasks', t.completed_by, COUNT(*) FROM tasks t
        WHERE t.completed_at >= ? AND t.completed_at < ? AND t.completed_by IS NOT NULL AND ${ts.sql}
        GROUP BY t.completed_by
      UNION ALL
      SELECT 'checks', l.user_id, COUNT(*) FROM checklist_log l
        JOIN checklist_runs r ON r.id = l.run_id
        WHERE l.action = 'check' AND l.at >= ? AND l.at < ? AND l.user_id IS NOT NULL AND ${rs.sql}
        GROUP BY l.user_id`).bind(
      date, ...os.binds,
      start, end, ...os.binds,
      start, end, ...ts.binds,
      start, end, ...rs.binds,
    ),
    db.prepare('SELECT id, name, role, shop, active FROM users'),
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

  const shownWo = shop === 'all';
  const woIds = new Set(), woFlowers = new Map();
  let stems = 0;
  if (shownWo) for (const r of woR.results) {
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

  const act = { created: new Map(), delivered: new Map(), tasks: new Map(), checks: new Map() };
  for (const r of actR.results) if (r.id != null && act[r.k]) act[r.k].set(r.id, n(r.n));
  const activeIds = new Set();
  for (const m of Object.values(act)) for (const id of m.keys()) activeIds.add(id);
  const staff = usersR.results
    .filter(u => u.active || activeIds.has(u.id))
    .map(u => ({
      id: u.id, name: u.name, role: u.role, shop: u.shop,
      ordersCreated: act.created.get(u.id) || 0,
      ordersDelivered: act.delivered.get(u.id) || 0,
      tasksDone: act.tasks.get(u.id) || 0,
      checklistChecks: act.checks.get(u.id) || 0,
    }))
    .sort((a, b) => a.name.localeCompare(b.name, 'ka'));

  return {
    date, shop,
    unassignedOrders: n(unassignedR.results[0]?.n),
    orders: {
      ...orders,
      overdue: overdueR.results.map(o => ({ id: o.id, number: o.number, status: o.status, price: o.price, dueAt: o.due_at, shop: o.shop })),
    },
    weekAgo: { date: weekDate, count: weekAgg.count, revenue: weekAgg.revenue },
    trend,
    writeoffs: {
      shopBound: false,
      shown: shownWo,
      count: shownWo ? woIds.size : 0,
      stems: shownWo ? stems : 0,
      flowers: shownWo ? [...woFlowers.entries()].map(([name, qty]) => ({ name, qty })).sort((a, b) => b.qty - a.qty) : [],
    },
    flowers: flowersR.results.map(r => ({ name: r.name, qty: n(r.qty) })),
    tasks: {
      open, overdue, done,
      byPerson: [...people.values()].map(p => ({ id: p.id, name: p.name, open: p.open, overdue: p.overdue, done: p.done, late: p.late })),
    },
    checklists: clR.results.map(r => ({
      id: r.id, name: r.name, shop: r.shop, start: r.start_time ?? null, due: r.due_time ?? null,
      total: n(r.total), done: n(r.done), overdue: clOverdue(r, date, today),
    })),
    shifts: shiftsR.results.map(s => ({ id: s.id, userId: s.user_id, name: s.name, shop: s.shop, start: s.start_time, end: s.end_time, note: s.note || '' })),
    staff,
  };
}
