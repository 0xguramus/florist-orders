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

// v12: შეკვეთის ბარათის ველები. მხოლოდ მოთხოვნაში არსებული ველები ბრუნდება (დანარჩენი უცვლელია) — ძველი ვერსიის ბრაუზერი მათ ვერ წაშლის.
export const DELIVERY = ['pickup', 'delivery'];
export const DETAIL_COLS = { customerName: 'customer_name', customerPhone: 'customer_phone', recipientName: 'recipient_name', recipientPhone: 'recipient_phone',
  delivery: 'delivery', address: 'address', dueEnd: 'due_end', paid: 'paid', cardText: 'card_text' };
const text = (v, max, label) => {
  const t = String(v ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
  if (t.length > max) throw new HttpError(400, `${label} ძალიან გრძელია (მაქსიმუმ ${max} სიმბოლო).`);
  return t;
};
const oneLine = (v, max, label) => text(v, max, label).replace(/\s+/g, ' ');
const phone = (v, label) => {
  const t = oneLine(v, 40, label);
  if (t && !/^[+0-9()\-\s.]{5,40}$/.test(t)) throw new HttpError(400, `${label} არასწორია. ჩაწერეთ მხოლოდ ციფრები (შეიძლება + და გამოტოვება).`);
  return t;
};
export function parseDetails(b) {
  const out = {};
  if (has(b, 'customerName')) out.customerName = oneLine(b.customerName, 80, 'შემკვეთის სახელი');
  if (has(b, 'customerPhone')) out.customerPhone = phone(b.customerPhone, 'შემკვეთის ტელეფონი');
  if (has(b, 'recipientName')) out.recipientName = oneLine(b.recipientName, 80, 'მიმღების სახელი');
  if (has(b, 'recipientPhone')) out.recipientPhone = phone(b.recipientPhone, 'მიმღების ტელეფონი');
  if (has(b, 'delivery')) {
    if (b.delivery === null || b.delivery === '') out.delivery = null;
    else if (DELIVERY.includes(b.delivery)) out.delivery = b.delivery;
    else throw new HttpError(400, 'მიტანის სახე არასწორია.');
  }
  if (has(b, 'address')) out.address = text(b.address, 300, 'მისამართი');
  if (has(b, 'dueEnd')) {
    if (b.dueEnd === null || b.dueEnd === '') out.dueEnd = null;
    else {
      const t = Date.parse(String(b.dueEnd));
      if (!Number.isFinite(t) || t < Date.UTC(2000, 0, 1) || t > Date.UTC(2100, 0, 1)) throw new HttpError(400, 'მიტანის ფანჯრის დასასრული არასწორია.');
      out.dueEnd = new Date(t).toISOString();
    }
  }
  if (has(b, 'paid')) {
    if (b.paid === null || b.paid === '') out.paid = null;
    else if (typeof b.paid === 'boolean') out.paid = b.paid;
    else throw new HttpError(400, 'გადახდის ნიშანი არასწორია.');
  }
  if (has(b, 'cardText')) out.cardText = text(b.cardText, 500, 'ბარათის ტექსტი');
  return out;
}
// ფანჯრის დასასრული მხოლოდ დაწყების დროსთან ერთად და მის შემდეგ (იმავე 24 საათში)
export function checkWindow(dueAt, dueEnd) {
  if (dueEnd == null) return;
  if (dueAt == null) throw new HttpError(400, 'ჯერ მიუთითეთ მიტანის დრო, მერე ფანჯრის დასასრული.');
  const a = Date.parse(dueAt), b = Date.parse(dueEnd);
  if (b <= a) throw new HttpError(400, 'მიტანის ფანჯრის დასასრული დაწყებაზე გვიან უნდა იყოს.');
  if (b - a > 24 * 3600e3) throw new HttpError(400, 'მიტანის ფანჯარა 24 საათზე გრძელი ვერ იქნება.');
}
// SQL-ის ნაწილი UPDATE-ისთვის: "customer_name = ?, …" + მნიშვნელობები
export function detailSet(d) {
  const keys = Object.keys(d).filter(k => DETAIL_COLS[k]);
  return { sql: keys.map(k => `${DETAIL_COLS[k]} = ?`).join(', '), binds: keys.map(k => k === 'paid' ? (d.paid == null ? null : d.paid ? 1 : 0) : d[k]) };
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
  // v12: გადახდის ნიშანი ('1' | '0' | NULL)
  const pv = v => v == null ? null : v ? '1' : '0';
  if (next.paid !== undefined && pv(next.paid) !== (cur.paid == null ? null : String(cur.paid))) out.push({ kind: 'paid', from: cur.paid == null ? null : String(cur.paid), to: pv(next.paid) });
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
