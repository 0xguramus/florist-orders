// აქტივობის ჟურნალი: ვინ რა გააკეთა ერთ დღეს (თბილისის დროით). ცალკე ცხრილი არ სჭირდება — იკრიბება უკვე არსებული ჩანაწერებიდან:
// შეკვეთის ისტორია (შექმნა, სტატუსი, შემსრულებელი, დრო, გადახდა), დავალებები (შექმნა, შესრულება), კომენტარები,
// ჩამოწერები, ჩეკლისტის მონიშვნები და ცვლების განრიგის ცვლილებები. ამიტომ ძველი დღეებიც მაშინვე ჩანს.
// წაშლილი შეკვეთის/დავალების კვალი მათთან ერთად ქრება (ისტორია კასკადით იშლება).
import { HttpError } from './db.js';
import { isDate, tbilisiToday } from './checklists.js';
import { STATUS_KA } from './orders.js';

export const DAY_LIMIT = 500;
const iso = v => v ? String(v).replace(' ', 'T') + 'Z' : null;
const short = (s, n = 120) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };

// თითო წყარო ცალკე SELECT-ია და ყველა ერთ batch-ში მიდის: D1 ერთ UNION-ში 5-ზე მეტ SELECT-ს არ იღებს, ამიტომ ერთიანი მოთხოვნა ნამდვილ ბაზაზე არ მუშაობდა.
// სვეტები: at, user_id, kind, ref (გაყიდვის/დავალების/სიის id), no (გაყიდვის ნომერი), a, b
const PARTS = [
  `SELECT h.at, h.user_id, 'order_' || h.kind AS kind, h.order_id AS ref, o.number AS no, h.old_val AS a, h.new_val AS b, o.price,
     (SELECT group_concat(i.flower_name || ' × ' || i.qty, ', ') FROM order_items i WHERE i.order_id = o.id) AS items FROM order_history h JOIN orders o ON o.id = h.order_id WHERE h.at >= ?1 AND h.at < ?2 AND h.kind != 'shop'`,
  `SELECT t.created_at AS at, t.created_by AS user_id, 'task_created' AS kind, t.id AS ref, NULL AS no, t.title AS a, NULL AS b FROM tasks t WHERE t.created_at >= ?1 AND t.created_at < ?2`,
  `SELECT t.completed_at AS at, t.completed_by AS user_id, 'task_done' AS kind, t.id AS ref, NULL AS no, t.title AS a, NULL AS b FROM tasks t WHERE t.completed_at >= ?1 AND t.completed_at < ?2`,
  `SELECT c.created_at AS at, c.user_id AS user_id, 'task_comment' AS kind, c.task_id AS ref, NULL AS no, t.title AS a, c.body AS b FROM task_comments c JOIN tasks t ON t.id = c.task_id WHERE c.created_at >= ?1 AND c.created_at < ?2`,
  `SELECT w.created_at AS at, w.created_by AS user_id, 'writeoff' AS kind, w.id AS ref, NULL AS no, w.reason AS a, (SELECT group_concat(i.flower_name || ' × ' || i.qty, ', ') FROM write_off_items i WHERE i.write_off_id = w.id) AS b
     FROM write_offs w WHERE w.created_at >= ?1 AND w.created_at < ?2`,
  `SELECT l.at, l.user_id, 'checklist_' || l.action AS kind, l.run_id AS ref, NULL AS no, r.name AS a, i.text AS b
     FROM checklist_log l JOIN checklist_runs r ON r.id = l.run_id JOIN checklist_run_items i ON i.id = l.item_id WHERE l.at >= ?1 AND l.at < ?2`,
  `SELECT s.updated_at AS at, COALESCE(s.updated_by, s.created_by) AS user_id, 'shift' AS kind, s.id AS ref, NULL AS no, u.name AS a, s.date AS b, s.start_time || '–' || s.end_time AS items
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
const MONTHS_KA = ['იანვარი', 'თებერვალი', 'მარტი', 'აპრილი', 'მაისი', 'ივნისი', 'ივლისი', 'აგვისტო', 'სექტემბერი', 'ოქტომბერი', 'ნოემბერი', 'დეკემბერი'];
const dayKa = d => `${Number(d.slice(8))} ${MONTHS_KA[Number(d.slice(5, 7)) - 1]}`;
const paidKa = v => v === '1' ? 'გადახდილია' : v === '0' ? 'გადასახდელია' : 'უცნობი';

// ერთი ჩანაწერი → { at, userId, by, kind, text, detail, link }
function describe(r) {
  // ნომერი თუ არ უწერია, გაყიდვას თავისი ყვავილები და ფასი ამოაცნობინებს (შიდა id არავის არაფერს ეუბნება)
  const no = r.no == null ? '' : ` №${r.no}`, what = [short(r.items, 90), r.price == null ? '' : `${Math.round(r.price * 100) / 100} ₾`].filter(Boolean).join(' · ');
  const order = (text, detail = '') => ({ text, detail: [detail, what].filter(Boolean).join(' · '), link: `order:${r.ref}` });
  switch (r.kind) {
    case 'order_status':
      return r.a == null ? order(r.b === 'delivered' ? `ჩაწერა გაყიდვა${no}` : `ჩაწერა გაყიდვა${no}, ${(STATUS_KA[r.b] || r.b || '')}`)
        : order(`გაყიდვა${no}: ${STATUS_KA[r.a] || r.a} → ${STATUS_KA[r.b] || r.b}`);
    case 'order_assignee': return order(`გაყიდვა${no}: შემსრულებელი`, `${r.a || '—'} → ${r.b || 'არავინ'}`);
    case 'order_due': return order(`გაყიდვა${no}: დრო შეიცვალა`);
    case 'order_paid': return order(`გაყიდვა${no}: ${paidKa(r.b)}`);
    case 'task_created': return { text: 'შექმნა დავალება', detail: short(r.a), link: `task:${r.ref}` };
    case 'task_done': return { text: 'შეასრულა დავალება', detail: short(r.a), link: `task:${r.ref}` };
    case 'task_comment': return { text: `კომენტარი: „${short(r.a, 60)}“`, detail: short(r.b) || '📷 ფოტო', link: `task:${r.ref}` };
    case 'writeoff': return { text: `ჩამოწერა (${WO_REASON[r.a] || r.a})`, detail: short(r.b), link: null };
    case 'checklist_check': return { text: `ჩეკლისტი „${short(r.a, 40)}“`, detail: `✓ ${short(r.b)}`, link: `checklist:${r.ref}` };
    case 'checklist_uncheck': return { text: `ჩეკლისტი „${short(r.a, 40)}“`, detail: `მოხსნა: ${short(r.b)}`, link: `checklist:${r.ref}` };
    case 'shift': return { text: `ცვლა: ${r.a || '—'}`, detail: `${dayKa(r.b)}, ${r.items}`, link: `shift:${r.b}` };
    default: return { text: r.kind, detail: '', link: null };
  }
}

// ჟურნალს მხოლოდ მფლობელი ხედავს (perm.js)
export async function loadActivity(db, day, userId) {
  const { from, to } = dayRange(day);
  const sets = await db.batch(PARTS.map(q => { const s = `SELECT x.*, u.name AS user_name FROM (${q}) x LEFT JOIN users u ON u.id = x.user_id ${userId ? 'WHERE x.user_id = ?3' : ''} ORDER BY x.at DESC LIMIT ${DAY_LIMIT + 1}`; return userId ? db.prepare(s).bind(from, to, userId) : db.prepare(s).bind(from, to); }));
  const results = sets.flatMap(s => s.results).sort((x, y) => String(y.at).localeCompare(String(x.at)));
  const items = results.slice(0, DAY_LIMIT).map(r => {
    const d = describe(r);
    const out = { at: iso(r.at), userId: r.user_id ?? null, by: r.user_name ?? null, kind: r.kind, text: d.text, detail: d.detail, link: d.link };
    if (r.kind === 'order_due') { out.from = r.a ?? null; out.to = r.b ?? null; }
    return out;
  });
  return { items, more: results.length > DAY_LIMIT };
}
