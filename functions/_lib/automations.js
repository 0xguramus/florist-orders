// ავტომატიზაციები: „როცა … → მაშინ …“ წესები გაყიდვებისთვის (მართავს მფლობელი).
// როცა: ახალი გაყიდვა ჩაიწერა | გაყიდვის სტატუსი გახდა X.
// მაშინ: მიანიჭე თანამშრომელს (თუ შეკვეთას ჯერ არავინ ჰყავს) | შეატყობინე თანამშრომელს | შექმენი დავალება (შეკვეთაზე მიბმული).
// ერთი წესი ერთ შეკვეთაზე მხოლოდ ერთხელ სრულდება (automation_fired), ამიტომ სტატუსის წინ-უკან გადატანა დავალებებს არ ამრავლებს.
// წესის ქმედება სხვა წესს არ იწვევს (მინიჭება სტატუსს არ ცვლის), ასე რომ ჯაჭვური ციკლი შეუძლებელია.
import { HttpError } from './db.js';
import { STATUSES, STATUS_KA } from './orders.js';
import { broadcast } from './notify.js';

export const TRIGGERS = ['order_created', 'order_status'];
export const ACTIONS = ['assign', 'notify', 'task'];
export const MAX_RULES = 50;

const str = (v, max, label) => {
  const s = String(v ?? '').replace(/\s+/g, ' ').trim();
  if (s.length > max) throw new HttpError(400, `${label} ძალიან გრძელია (მაქსიმუმ ${max} სიმბოლო).`);
  return s;
};

// ბრაუზერიდან მოსული წესის შემოწმება → სუფთა ობიექტი
export async function parseRule(db, b) {
  if (!b || typeof b !== 'object') throw new HttpError(400, 'არასწორი მოთხოვნა.');
  const trigger = b.trigger, action = b.action;
  if (!TRIGGERS.includes(trigger)) throw new HttpError(400, 'აირჩიეთ, როდის უნდა ამუშავდეს წესი.');
  if (!ACTIONS.includes(action)) throw new HttpError(400, 'აირჩიეთ, რა უნდა მოხდეს.');
  const status = trigger === 'order_status' ? b.status : null;
  if (trigger === 'order_status' && !STATUSES.includes(status)) throw new HttpError(400, 'აირჩიეთ სტატუსი.');
  const userId = b.userId == null ? null : Number(b.userId);
  if (action !== 'task' && userId == null) throw new HttpError(400, 'აირჩიეთ თანამშრომელი.');
  if (userId != null) {
    const u = Number.isInteger(userId) ? await db.prepare('SELECT id, active FROM users WHERE id = ?').bind(userId).first() : null;
    if (!u || !u.active) throw new HttpError(400, 'ეს თანამშრომელი ვერ მოიძებნა ან გათიშულია.');
  }
  let taskTitle = '', taskDueMin = null;
  if (action === 'task') {
    taskTitle = str(b.taskTitle, 200, 'დავალების სათაური');
    if (!taskTitle) throw new HttpError(400, 'ჩაწერეთ დავალების სათაური.');
    if (b.taskDueMin != null && b.taskDueMin !== '') {
      taskDueMin = Number(b.taskDueMin);
      if (!Number.isInteger(taskDueMin) || taskDueMin < 0 || taskDueMin > 7 * 24 * 60) throw new HttpError(400, 'ვადა წუთებში უნდა იყოს 0-დან 10080-მდე.');
    }
  }
  const active = b.active === undefined ? 1 : b.active ? 1 : 0;
  return { trigger, status, action, userId, taskTitle, taskDueMin, active };
}

const COLS = `a.id, a.trigger, a.status, a.action, a.user_id, u.name AS user_name, a.task_title, a.task_due_min, a.active,
  a.created_by, cu.name AS created_by_name, a.created_at, (SELECT COUNT(*) FROM automation_fired f WHERE f.automation_id = a.id) AS fired`;
const FROM = `automations a LEFT JOIN users u ON u.id = a.user_id LEFT JOIN users cu ON cu.id = a.created_by`;
export const ruleOut = r => ({
  id: r.id, trigger: r.trigger, status: r.status, action: r.action, userId: r.user_id, userName: r.user_name ?? null,
  taskTitle: r.task_title, taskDueMin: r.task_due_min, active: !!r.active, by: r.created_by_name ?? null, fired: r.fired ?? 0,
});
export async function listRules(db) {
  const { results } = await db.prepare(`SELECT ${COLS} FROM ${FROM} ORDER BY a.id`).all();
  return results.map(ruleOut);
}
export async function getRule(db, id) {
  const r = await db.prepare(`SELECT ${COLS} FROM ${FROM} WHERE a.id = ?`).bind(id).first();
  if (!r) throw new HttpError(404, 'წესი ვერ მოიძებნა. შესაძლოა უკვე წაშლილია.');
  return ruleOut(r);
}

// ერთი შეკვეთის ცვლილების შემდეგ: რომელი აქტიური წესები ერგება და შესრულდეს.
// prev — ძველი { status } (ახალზე null); next — { id, number, status, assigneeId, dueAt }
// rules — rulesStmt-ის უკვე წაკითხული პასუხი: ჩაწერასთან ერთად, ერთ batch-ში მოდის და ცარიელზე აღარაფერი კეთდება
export const rulesStmt = (db, created, status, orderId) => db.prepare(`SELECT a.*, u.name AS user_name, u.active AS user_active FROM automations a LEFT JOIN users u ON u.id = a.user_id
      WHERE a.active = 1 AND (a.trigger = 'order_created' AND ?1 = 1 OR a.trigger = 'order_status' AND a.status = ?2)
        AND NOT EXISTS (SELECT 1 FROM automation_fired f WHERE f.automation_id = a.id AND f.order_id = COALESCE(?3, (SELECT MAX(id) FROM orders))) ORDER BY a.id`)
  .bind(created ? 1 : 0, status, orderId);   // orderId null → ახლად ჩასმული გაყიდვა
export async function runAutomations(ctx, prev, next, rules) {
  const db = ctx.env.DB;
  const only = (userId, n) => broadcast(ctx, { ...n, audience: u => u.id === userId });   // წესის შეტყობინება ერთ ადამიანს ეხება
  try {
    const created = !prev, statusChanged = prev && prev.status !== next.status;
    if (!created && !statusChanged) return;
    // ახალი შეკვეთა უკვე ნიშნავს სტატუსსაც (მაგ. „ახალი“) — order_status წესი ამ სტატუსზეც ამუშავდება
    let assignee = next.assigneeId ?? null;
    const no = `#${next.number ?? next.id}`;
    for (const r of rules) {
      // ჯერ ვნიშნავთ, რომ შესრულდა (UNIQUE) — ერთდროულ მოთხოვნაში ორჯერ არ შესრულდება
      const mark = await db.prepare('INSERT OR IGNORE INTO automation_fired (automation_id, order_id) VALUES (?, ?)').bind(r.id, next.id).run();
      if (!mark.meta.changes) continue;
      if (r.user_id != null && !r.user_active) continue;   // თანამშრომელი გათიშულია — წესი გამოტოვდება
      if (r.action === 'assign') {
        if (assignee != null) continue;                     // უკვე ჰყავს შემსრულებელი — არ ვცვლით
        const res = await db.prepare(`UPDATE orders SET assignee_id = ?, updated_at = datetime('now') WHERE id = ? AND assignee_id IS NULL`).bind(r.user_id, next.id).run();
        if (!res.meta.changes) continue;
        assignee = r.user_id;
        await db.prepare(`INSERT INTO order_history (order_id, kind, old_val, new_val, user_id) VALUES (?, 'assignee', NULL, ?, NULL)`).bind(next.id, r.user_name).run();
        await only(r.user_id, { kind: 'order_assigned', title: `გაყიდვა ${no} თქვენ მოგენიჭათ`, body: 'ავტომატიზაცია', link: `order:${next.id}` });
      } else if (r.action === 'notify') {
        const what = r.trigger === 'order_created' ? `ახალი გაყიდვა ${no}` : `გაყიდვა ${no}: ${STATUS_KA[next.status] || next.status}`;
        await only(r.user_id, { kind: 'automation', title: what, body: 'ავტომატიზაცია', link: `order:${next.id}` });
      } else if (r.action === 'task') {
        const due = r.task_due_min != null ? new Date(Date.now() + r.task_due_min * 60000).toISOString() : (next.dueAt ?? null);
        const t = await db.prepare(`INSERT INTO tasks (title, assignee_id, due_at, order_id, created_by, status) VALUES (?, ?, ?, ?, ?, 'todo') RETURNING id`)
          .bind(r.task_title, r.user_id ?? null, due, next.id, r.created_by ?? null).first();
        await broadcast(ctx, { kind: 'task_new', title: r.user_name ? `ახალი დავალება: ${r.user_name}` : 'ახალი დავალება', body: `${r.task_title} · ${no}`, link: `task:${t.id}`,
          personal: r.user_id != null ? { [r.user_id]: { kind: 'task_assigned', title: 'ახალი დავალება მოგენიჭათ' } } : {} });
      }
    }
  } catch (e) { console.error('automations failed', e); }   // წესის შეცდომამ შეკვეთის შენახვა არ უნდა ჩაშალოს
}
