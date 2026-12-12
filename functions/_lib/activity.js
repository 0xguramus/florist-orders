// აქტივობის ჟურნალი: ვინ რა გააკეთა ერთ დღეს (თბილისის დროით). ცალკე ცხრილი არ სჭირდება — იკრიბება უკვე არსებული ჩანაწერებიდან:
// შეკვეთის ისტორია (შექმნა, სტატუსი, შემსრულებელი, დრო, მაღაზია, გადახდა), დავალებები (შექმნა, შესრულება), კომენტარები,
// ჩამოწერები, ჩეკლისტის მონიშვნები და ცვლების განრიგის ცვლილებები. ამიტომ ძველი დღეებიც მაშინვე ჩანს.
// წაშლილი შეკვეთის/დავალების კვალი მათთან ერთად ქრება (ისტორია კასკადით იშლება).
import { HttpError } from './db.js';
import { isDate, tbilisiToday } from './checklists.js';
import { STATUS_KA } from './orders.js';

export const DAY_LIMIT = 500;
const SHOP = { mono: 'Mono Flowers', friends: 'Friends Flower Shop' };
const iso = v => v ? String(v).replace(' ', 'T') + 'Z' : null;
const short = (s, n = 120) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };

// ერთი SELECT-ის სვეტები: at, user_id, kind, ref (შეკვეთის/დავალების id), no (შეკვეთის ნომერი), a, b, c
const PARTS = [
  `SELECT h.at AS at, h.user_id AS user_id, 'order_' || h.kind AS kind, h.order_id AS ref, o.number AS no, h.old_val AS a, h.new_val AS b, NULL AS c
     FROM order_history h JOIN orders o ON o.id = h.order_id WHERE h.at >= ?1 AND h.at < ?2`,
  `SELECT t.created_at, t.created_by, 'task_created', t.id, NULL, t.title, NULL, NULL FROM tasks t WHERE t.created_at >= ?1 AND t.created_at < ?2`,
  `SELECT t.completed_at, t.completed_by, 'task_done', t.id, NULL, t.title, NULL, NULL FROM tasks t WHERE t.completed_at >= ?1 AND t.completed_at < ?2`,
  `SELECT c.created_at, c.user_id, 'task_comment', c.task_id, NULL, t.title, c.body, NULL FROM task_comments c JOIN tasks t ON t.id = c.task_id WHERE c.created_at >= ?1 AND c.created_at < ?2`,
  `SELECT w.created_at, w.created_by, 'writeoff', w.id, NULL, w.reason, (SELECT group_concat(i.flower_name || ' × ' || i.qty, ', ') FROM write_off_items i WHERE i.write_off_id = w.id), NULL
     FROM write_offs w WHERE w.created_at >= ?1 AND w.created_at < ?2`,
  `SELECT l.at, l.user_id, 'checklist_' || l.action, l.run_id, NULL, r.name, i.text, r.shop
     FROM checklist_log l JOIN checklist_runs r ON r.id = l.run_id JOIN checklist_run_items i ON i.id = l.item_id WHERE l.at >= ?1 AND l.at < ?2`,
  `SELECT s.updated_at, COALESCE(s.updated_by, s.created_by), 'shift', s.id, NULL, u.name, s.date || ' ' || s.start_time || '–' || s.end_time, s.shop
     FROM shifts s LEFT JOIN users u ON u.id = s.user_id WHERE s.updated_at >= ?1 AND s.updated_at < ?2 AND COALESCE(s.updated_by, s.created_by) IS NOT NULL`,
];

// თბილისის დღე (UTC+4, ზაფხულის დროის გარეშე) → UTC დიაპაზონი sqlite-ის ფორმატში
export function dayRange(day) {
  const d = day || tbilisiToday();
  if (!isDate(d)) throw new HttpError(400, 'თარიღი არასწორია.');
  const start = new Date(`${d}T00:00:00+04:00`), end = new Date(start.getTime() + 86400000);
  const f = x => x.toISOString().slice(0, 19).replace('T', ' ');
  return { day: d, from: f(start), to: f(end) };
}

const WO_REASON = { dried: 'გამხმარი', damaged: 'დაზიანებული', other: 'სხვა' };
const paidKa = v => v === '1' ? 'გადახდილია' : v === '0' ? 'გადასახდელია' : 'უცნობი';

// ერთი ჩანაწერი → { at, userId, by, kind, text, detail, link }
function describe(r) {
  const no = `#${r.no ?? r.ref}`;
  const order = (text, detail = '') => ({ text, detail, link: `order:${r.ref}` });
  switch (r.kind) {
    case 'order_status':
      return r.a == null ? order(`შექმნა შეკვეთა ${no}`, STATUS_KA[r.b] || r.b || '')
        : order(`შეკვეთა ${no}: ${STATUS_KA[r.a] || r.a} → ${STATUS_KA[r.b] || r.b}`);
    case 'order_assignee': return order(`შეკვეთა ${no}: შემსრულებელი`, `${r.a || '—'} → ${r.b || 'არავინ'}`);
    case 'order_due': return order(`შეკვეთა ${no}: მიტანის დრო შეიცვალა`);
    case 'order_shop': return order(`შეკვეთა ${no}: მაღაზია`, `${SHOP[r.a] || '—'} → ${SHOP[r.b] || '—'}`);
    case 'order_paid': return order(`შეკვეთა ${no}: ${paidKa(r.b)}`);
    case 'task_created': return { text: 'შექმნა დავალება', detail: short(r.a), link: `task:${r.ref}` };
    case 'task_done': return { text: 'შეასრულა დავალება', detail: short(r.a), link: `task:${r.ref}` };
    case 'task_comment': return { text: `კომენტარი: „${short(r.a, 60)}“`, detail: short(r.b) || '📷 ფოტო', link: `task:${r.ref}` };
    case 'writeoff': return { text: `ჩამოწერა (${WO_REASON[r.a] || r.a})`, detail: short(r.b), link: null };
    case 'checklist_check': return { text: `ჩეკლისტი „${short(r.a, 40)}“`, detail: `✓ ${short(r.b)}${SHOP[r.c] ? ` · ${SHOP[r.c]}` : ''}`, link: null };
    case 'checklist_uncheck': return { text: `ჩეკლისტი „${short(r.a, 40)}“`, detail: `მოხსნა: ${short(r.b)}${SHOP[r.c] ? ` · ${SHOP[r.c]}` : ''}`, link: null };
    case 'shift': return { text: `ცვლა: ${r.a || '—'}`, detail: `${r.b}${SHOP[r.c] ? ` · ${SHOP[r.c]}` : ''}`, link: null };
    default: return { text: r.kind, detail: '', link: null };
  }
}

// courier-ის ჩანაწერები მენეჯერისთვის ჩანს; თავად ჟურნალი მხოლოდ მფლობელს/მენეჯერს (perm.js)
export async function loadActivity(db, day, userId) {
  const { from, to } = dayRange(day);
  const sql = `SELECT x.*, u.name AS user_name FROM (${PARTS.join(' UNION ALL ')}) x LEFT JOIN users u ON u.id = x.user_id
    ${userId ? 'WHERE x.user_id = ?3' : ''} ORDER BY x.at DESC LIMIT ${DAY_LIMIT + 1}`;
  const binds = userId ? [from, to, userId] : [from, to];
  const { results } = await db.prepare(sql).bind(...binds).all();
  const items = results.slice(0, DAY_LIMIT).map(r => {
    const d = describe(r);
    const out = { at: iso(r.at), userId: r.user_id ?? null, by: r.user_name ?? null, kind: r.kind, text: d.text, detail: d.detail, link: d.link };
    if (r.kind === 'order_due') { out.from = r.a ?? null; out.to = r.b ?? null; }
    return out;
  });
  return { items, more: results.length > DAY_LIMIT };
}
