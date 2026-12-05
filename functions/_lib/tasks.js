// დავალებები: ვალიდაცია და უფლებები (სერვერზე; UI-ს ღილაკების დამალვა მხოლოდ მოსახერხებლობისთვისაა).
import { HttpError, forbidden, TASK_SELECT, taskOut } from './db.js';
import { bucket } from './media.js';

export const TASK_STATUSES = ['todo', 'doing', 'done'];
export const PRIORITIES = ['normal', 'important', 'urgent'];
export const TASK_SHOPS = ['mono', 'friends'];
export const MAX_TASK_PHOTOS = 40;
export const PHOTO_MAX = 25 * 1024 ** 2;   // ერთი ფოტო ≤ 25 MB (ბრაუზერი წინასწარ ამცირებს)

export const isMgr = u => u.role === 'owner' || u.role === 'manager';
const has = (o, k) => o && Object.prototype.hasOwnProperty.call(o, k);

// „მისი მაღაზიის“ დავალება: მაღაზიის გარეშე დავალება ყველას ეხება; თანამშრომელი „both“ ორივე მაღაზიას ემსახურება
export const shopMatches = (user, t) => !t.shop || user.shop === 'both' || user.shop === t.shop;
// სტატუსის შეცვლა შეუძლია: მფლობელს/მენეჯერს ნებისმიერზე; სხვას — მხოლოდ თავისზე ან თავისი მაღაზიის შეუსაბამებელზე
export const canChangeTask = (user, t) => isMgr(user) || t.assignee_id === user.id || (t.assignee_id == null && shopMatches(user, t));
// რედაქტირება: მფლობელი/მენეჯერი ნებისმიერი; სხვა — მხოლოდ თავისივე შექმნილი და თავისთვის მინიჭებული
export const canEditTask = (user, t) => isMgr(user) || (t.created_by === user.id && t.assignee_id === user.id);

export function cleanTitle(v) {
  const t = String(v ?? '').trim().replace(/\s+/g, ' ');
  if (!t) throw new HttpError(400, 'ჩაწერეთ დავალების სათაური.');
  if (t.length > 200) throw new HttpError(400, 'სათაური ძალიან გრძელია (მაქსიმუმ 200 სიმბოლო).');
  return t;
}

// მოთხოვნიდან ველები; რაც არ არის მოთხოვნაში, undefined რჩება (= უცვლელი)
export function parseTask(b) {
  const out = {};
  if (has(b, 'title')) out.title = cleanTitle(b.title);
  if (has(b, 'description')) {
    const d = String(b.description ?? '').trim();
    if (d.length > 2000) throw new HttpError(400, 'აღწერა ძალიან გრძელია (მაქსიმუმ 2000 სიმბოლო).');
    out.description = d;
  }
  if (has(b, 'assigneeId')) {
    if (b.assigneeId === null || b.assigneeId === '') out.assigneeId = null;
    else { const n = Number(b.assigneeId); if (!Number.isInteger(n) || n < 1) throw new HttpError(400, 'შემსრულებელი არასწორია.'); out.assigneeId = n; }
  }
  if (has(b, 'shop')) {
    if (b.shop === null || b.shop === '') out.shop = null;
    else if (TASK_SHOPS.includes(b.shop)) out.shop = b.shop;
    else throw new HttpError(400, 'მაღაზია არასწორია.');
  }
  if (has(b, 'dueAt')) {
    if (b.dueAt === null || b.dueAt === '') out.dueAt = null;
    else {
      const t = Date.parse(String(b.dueAt));
      if (!Number.isFinite(t) || t < Date.UTC(2000, 0, 1) || t > Date.UTC(2100, 0, 1)) throw new HttpError(400, 'ვადა არასწორია.');
      out.dueAt = new Date(t).toISOString();
    }
  }
  if (has(b, 'priority')) {
    if (!PRIORITIES.includes(b.priority)) throw new HttpError(400, 'პრიორიტეტი არასწორია.');
    out.priority = b.priority;
  }
  if (has(b, 'photoRequired')) out.photoRequired = b.photoRequired ? 1 : 0;
  if (has(b, 'orderId')) {
    if (b.orderId === null || b.orderId === '') out.orderId = null;
    else { const n = Number(b.orderId); if (!Number.isInteger(n) || n < 1) throw new HttpError(400, 'შეკვეთა არასწორია.'); out.orderId = n; }
  }
  if (has(b, 'status')) {
    if (!TASK_STATUSES.includes(b.status)) throw new HttpError(400, 'სტატუსი არასწორია.');
    out.status = b.status;
  }
  return out;
}

// შემსრულებელი: აქტიური თანამშრომელი (ან უკვე მიბმული და უცვლელი) → { id, name } | null
export async function resolveTaskAssignee(db, id, unchangedFrom) {
  if (id === null || id === undefined) return null;
  const u = await db.prepare('SELECT id, name, active FROM users WHERE id = ?').bind(id).first();
  if (!u || (!u.active && id !== unchangedFrom)) throw new HttpError(400, 'ეს თანამშრომელი ვერ მოიძებნა ან გათიშულია.');
  return { id: u.id, name: u.name };
}

// დაკავშირებული შეკვეთა უნდა არსებობდეს (კურიერი მხოლოდ თავისთვის ხილულს მიაბამს)
export async function checkOrderLink(db, user, orderId, unchangedFrom) {
  if (orderId == null || orderId === unchangedFrom) return;
  const o = await db.prepare('SELECT status FROM orders WHERE id = ?').bind(orderId).first();
  if (!o || (user.role === 'courier' && !['ready', 'shipped'].includes(o.status))) throw new HttpError(400, 'ეს შეკვეთა ვერ მოიძებნა.');
}

export const notFoundTask = () => new HttpError(404, 'დავალება ვერ მოიძებნა. შესაძლოა უკვე წაშლილია.');
export async function getTaskRow(db, id) {
  const row = await db.prepare(`${TASK_SELECT} WHERE t.id = ?`).bind(id).first();
  if (!row) throw notFoundTask();
  return row;
}
export const loadTask = async (db, id) => taskOut(await getTaskRow(db, id));

// დავალების ფოტოების წაშლა (R2 + media; task_media იშლება cascade-ით). mediaIds — კონკრეტული, ან null = ყველა ამ დავალების
export async function dropPhotos(env, db, where, binds) {
  const { results } = await db.prepare(`SELECT m.id, m.r2_key, m.thumb_key FROM media m WHERE m.id IN (SELECT media_id FROM task_media WHERE ${where})`).bind(...binds).all();
  if (!results.length) return 0;
  await db.batch(results.map(r => db.prepare('DELETE FROM media WHERE id = ?').bind(r.id)));
  const M = bucket(env);
  await Promise.all(results.flatMap(r => [M.delete(r.r2_key), r.thumb_key ? M.delete(r.thumb_key) : null]).filter(Boolean).map(p => p.catch(() => {})));
  return results.length;
}

export { forbidden };
