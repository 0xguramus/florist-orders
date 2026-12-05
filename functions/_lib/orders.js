// შეკვეთის სტატუსები, დაფის წესები (ვის რა უფლება აქვს) და ცვლილებების ისტორია.
import { HttpError, forbidden } from './db.js';

export const STATUSES = ['new', 'assembling', 'ready', 'shipped', 'delivered', 'cancelled'];
export const STATUS_KA = { new: 'ახალი', assembling: 'აწყობაშია', ready: 'მზადაა', shipped: 'გაგზავნილია', delivered: 'ჩაბარებულია', cancelled: 'გაუქმებულია' };
export const ORDER_SHOPS = ['mono', 'friends'];

// კურიერი: ხედავს მხოლოდ „მზადაა“ და „გაგზავნილია“ შეკვეთებს და მხოლოდ „გაგზავნილია“ ან „ჩაბარებულია“ სტატუსზე გადაიყვანს
export const COURIER_FROM = ['ready', 'shipped'];
export const COURIER_TO = ['shipped', 'delivered'];

const has = (o, k) => o && Object.prototype.hasOwnProperty.call(o, k);

// ჩაწერილი ველების ამოღება და შემოწმება. ველი, რომელიც მოთხოვნაში არ არის, undefined რჩება (= უცვლელი).
// დაბრუნებული dueAt: ISO (UTC) | null (გასუფთავება); assigneeId: რიცხვი | null (მოხსნა); shop: 'mono' | 'friends' | null
export function parseExtras(b) {
  const out = {};
  if (has(b, 'status')) {
    if (!STATUSES.includes(b.status)) throw new HttpError(400, 'სტატუსი არასწორია.');
    out.status = b.status;
  }
  if (has(b, 'assigneeId')) {
    if (b.assigneeId === null || b.assigneeId === '') out.assigneeId = null;
    else {
      const n = Number(b.assigneeId);
      if (!Number.isInteger(n) || n < 1) throw new HttpError(400, 'შემსრულებელი არასწორია.');
      out.assigneeId = n;
    }
  }
  if (has(b, 'dueAt')) {
    if (b.dueAt === null || b.dueAt === '') out.dueAt = null;
    else {
      const t = Date.parse(String(b.dueAt));
      if (!Number.isFinite(t) || t < Date.UTC(2000, 0, 1) || t > Date.UTC(2100, 0, 1)) throw new HttpError(400, 'მიტანის დრო არასწორია.');
      out.dueAt = new Date(t).toISOString();
    }
  }
  if (has(b, 'shop')) {
    if (b.shop === null || b.shop === '') out.shop = null;
    else if (ORDER_SHOPS.includes(b.shop)) out.shop = b.shop;
    else throw new HttpError(400, 'მაღაზია არასწორია.');
  }
  return out;
}

// შემსრულებლად შეიძლება იყოს აქტიური თანამშრომელი (ან უკვე მიბმული, ახლა გათიშული, თუ არ იცვლება) → { id, name } | null
export async function resolveAssignee(db, id, unchangedFrom) {
  if (id === null || id === undefined) return null;
  const u = await db.prepare('SELECT id, name, active FROM users WHERE id = ?').bind(id).first();
  if (!u || (!u.active && id !== unchangedFrom)) throw new HttpError(400, 'ეს თანამშრომელი ვერ მოიძებნა ან გათიშულია.');
  return { id: u.id, name: u.name };
}

// მფლობელი/მენეჯერი — ყველაფერი; ფლორისტი — სტატუსი და „ავიღებ / მოვიხსენი“ (სხვას ვერ მიაბამს და სხვის მიბმულს ვერ მოხსნის); კურიერი — მხოლოდ PATCH-ით, ზემოთ მოცემული წესით.
// cur — ახლანდელი ჩანაწერი (POST-ზე null), next — { status, assigneeId } საბოლოო მნიშვნელობები
export function checkOrderRights(user, cur, next) {
  const role = user.role;
  if (role === 'owner' || role === 'manager') return;
  if (role === 'florist') {
    const was = cur ? cur.assignee_id ?? null : null, now = next.assigneeId ?? null;
    if (now !== was && now !== user.id && !(now === null && was === user.id)) {
      throw forbidden('შემსრულებლად მხოლოდ საკუთარი თავის დანიშვნა შეგიძლიათ. სხვას მენეჯერი ან მფლობელი მიაბამს.');
    }
    return;
  }
  throw forbidden();
}

export function checkCourierChange(cur, body, extras) {
  if (Object.keys(extras).some(k => k !== 'status') || extras.status === undefined) throw forbidden('კურიერს მხოლოდ სტატუსის შეცვლა შეუძლია.');
  if (!COURIER_FROM.includes(cur.status)) throw forbidden('კურიერს მხოლოდ „მზადაა“ ან „გაგზავნილია“ შეკვეთების შეცვლა შეუძლია.');
  if (!COURIER_TO.includes(extras.status)) throw forbidden('კურიერს შეუძლია მხოლოდ „გაგზავნილია“ ან „ჩაბარებულია“ სტატუსის არჩევა.');
}

// ცვლილებების ჩანაწერები ისტორიისთვის: [{ kind, from, to }] — მხოლოდ რაც მართლა შეიცვალა
export function diffOrder(cur, next, assigneeName) {
  const out = [];
  if (!cur) {
    out.push({ kind: 'status', from: null, to: next.status });
    if (next.assigneeId != null) out.push({ kind: 'assignee', from: null, to: assigneeName });
    return out;
  }
  if (next.status !== cur.status) out.push({ kind: 'status', from: cur.status, to: next.status });
  if ((next.assigneeId ?? null) !== (cur.assignee_id ?? null)) out.push({ kind: 'assignee', from: cur.assignee_name ?? null, to: assigneeName });
  if ((next.dueAt ?? null) !== (cur.due_at ?? null)) out.push({ kind: 'due', from: cur.due_at ?? null, to: next.dueAt ?? null });
  if ((next.shop ?? null) !== (cur.shop ?? null)) out.push({ kind: 'shop', from: cur.shop ?? null, to: next.shop ?? null });
  return out;
}

// ისტორიის ჩასმა. orderIdSql: რიცხვი (არსებული შეკვეთა) ან null → ახლად ჩასმული (MAX(id), იგივე batch-ში)
export function historyStmts(db, orderId, userId, changes) {
  return changes.map(c => db.prepare(
    orderId == null
      ? 'INSERT INTO order_history (order_id, kind, old_val, new_val, user_id) VALUES ((SELECT MAX(id) FROM orders), ?, ?, ?, ?)'
      : 'INSERT INTO order_history (order_id, kind, old_val, new_val, user_id) SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM orders WHERE id = ?)')
    .bind(...(orderId == null ? [c.kind, c.from, c.to, userId] : [orderId, c.kind, c.from, c.to, userId, orderId])));
}
