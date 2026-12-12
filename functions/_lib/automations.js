// ავტომატიზაციები: „როცა … → მაშინ …“ წესები შეკვეთებისთვის (მართავს მფლობელი/მენეჯერი).
// როცა: ახალი შეკვეთა შეიქმნა | შეკვეთის სტატუსი გახდა X. შეიძლება შეიზღუდოს მაღაზიით და მიტანის სახით.
// მაშინ: მიანიჭე თანამშრომელს (თუ შეკვეთას ჯერ არავინ ჰყავს) | შეატყობინე თანამშრომელს | შექმენი დავალება (შეკვეთაზე მიბმული).
// ერთი წესი ერთ შეკვეთაზე მხოლოდ ერთხელ სრულდება (automation_fired), ამიტომ სტატუსის წინ-უკან გადატანა დავალებებს არ ამრავლებს.
// წესის ქმედება სხვა წესს არ იწვევს (მინიჭება სტატუსს არ ცვლის), ასე რომ ჯაჭვური ციკლი შეუძლებელია.
import { HttpError } from './db.js';
import { STATUSES, STATUS_KA } from './orders.js';
import { notify } from './notify.js';

export const TRIGGERS = ['order_created', 'order_status'];
export const ACTIONS = ['assign', 'notify', 'task'];
export const MAX_RULES = 50;
const SHOPS = ['mono', 'friends'];
const DELIVERY = ['delivery', 'pickup'];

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
  const shop = b.shop ?? null;
  if (shop !== null && !SHOPS.includes(shop)) throw new HttpError(400, 'მაღაზია არასწორია.');
  const delivery = b.delivery ?? null;
  if (delivery !== null && !DELIVERY.includes(delivery)) throw new HttpError(400, 'მიტანის სახე არასწორია.');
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
  return { trigger, status, shop, delivery, action, userId, taskTitle, taskDueMin, active };
}

const COLS = `a.id, a.trigger, a.status, a.shop, a.delivery, a.action, a.user_id, u.name AS user_name, a.task_title, a.task_due_min, a.active,
  a.created_by, cu.name AS created_by_name, a.created_at, (SELECT COUNT(*) FROM automation_fired f WHERE f.automation_id = a.id) AS fired`;
const FROM = `automations a LEFT JOIN users u ON u.id = a.user_id LEFT JOIN users cu ON cu.id = a.created_by`;
export const ruleOut = r => ({
  id: r.id, trigger: r.trigger, status: r.status, shop: r.shop, delivery: r.delivery, action: r.action, userId: r.user_id, userName: r.user_name ?? null,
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
// prev — ძველი { status } (ახალზე null); next — { id, number, status, assigneeId, shop, delivery, dueAt }
export async function runAutomations(db, actor, prev, next) {
  try {
    const created = !prev, statusChanged = prev && prev.status !== next.status;
    if (!created && !statusChanged) return;
    const { results } = await db.prepare(`SELECT a.*, u.name AS user_name, u.active AS user_active FROM automations a LEFT JOIN users u ON u.id = a.user_id
      WHERE a.active = 1 AND (a.trigger = 'order_created' AND ?1 = 1 OR a.trigger = 'order_status' AND a.status = ?2)
        AND (a.shop IS NULL OR a.shop = ?3) AND (a.delivery IS NULL OR a.delivery = ?4)
        AND NOT EXISTS (SELECT 1 FROM automation_fired f WHERE f.automation_id = a.id AND f.order_id = ?5) ORDER BY a.id`)
      .bind(created ? 1 : 0, next.status, next.shop ?? null, next.delivery ?? null, next.id).all();
    // ახალი შეკვეთა უკვე ნიშნავს სტატუსსაც (მაგ. „ახალი“) — order_status წესი ამ სტატუსზეც ამუშავდება
    let assignee = next.assigneeId ?? null;
    const no = `#${next.number ?? next.id}`;
    for (const r of results) {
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
        await notify(db, actor.id, [{ userId: r.user_id, kind: 'order_assigned', title: `შეკვეთა ${no} თქვენ მოგენიჭათ`, body: 'ავტომატიზაცია', link: `order:${next.id}` }]);
      } else if (r.action === 'notify') {
        const what = r.trigger === 'order_created' ? `ახალი შეკვეთა ${no}` : `შეკვეთა ${no}: ${STATUS_KA[next.status] || next.status}`;
        await notify(db, actor.id, [{ userId: r.user_id, kind: 'automation', title: what, body: next.address || '', link: `order:${next.id}` }]);
      } else if (r.action === 'task') {
        const due = r.task_due_min != null ? new Date(Date.now() + r.task_due_min * 60000).toISOString() : (next.dueAt ?? null);
        const t = await db.prepare(`INSERT INTO tasks (title, assignee_id, shop, due_at, order_id, created_by, status) VALUES (?, ?, ?, ?, ?, ?, 'todo') RETURNING id`)
          .bind(r.task_title, r.user_id ?? null, next.shop ?? null, due, next.id, r.created_by ?? null).first();
        if (r.user_id != null) await notify(db, actor.id, [{ userId: r.user_id, kind: 'task_assigned', title: 'ახალი დავალება მოგენიჭათ', body: `${r.task_title} · ${no}`, link: `task:${t.id}` }]);
      }
    }
  } catch (e) { console.error('automations failed', e); }   // წესის შეცდომამ შეკვეთის შენახვა არ უნდა ჩაშალოს
}
