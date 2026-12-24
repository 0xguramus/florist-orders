// ცვლების განრიგი: ვალიდაცია, კვირის ანგარიში (ორშაბათი–კვირა, თბილისის დროით), გადაფარვის შემოწმება.
import { HttpError, forbidden } from './db.js';
import { SHOP } from './shop.js';
import { isDate, dayShift, weekdayOf, tbilisiToday, dayDiff } from './checklists.js';

export { isDate, dayShift, weekdayOf, tbilisiToday, dayDiff };

export const isTime = v => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
export const parseTime = (v, label) => {
  if (v === null || v === undefined || v === '') throw new HttpError(400, `მიუთითეთ ${label}.`);
  const t = String(v).slice(0, 5);
  if (!isTime(t)) throw new HttpError(400, `${label} არასწორია (ფორმატი: სთ:წთ).`);
  return t;
};
// კვირა იწყება ორშაბათით (საქართველოს ჩვეულება)
export const weekStart = d => dayShift(d, -((weekdayOf(d) + 6) % 7));
export const weekDays = mon => Array.from({ length: 7 }, (_, i) => dayShift(mon, i));

export const shiftOut = s => ({
  id: s.id, userId: s.user_id, name: s.name, role: s.role ?? null,
  date: s.date, start: s.start_time, end: s.end_time, note: s.note || '',
});
export const presetOut = p => ({ id: p.id, name: p.name, start: p.start_time, end: p.end_time, sort: p.sort });

export function parseShift(b) {
  const userId = Number(b?.userId);
  if (!Number.isInteger(userId) || userId < 1) throw new HttpError(400, 'აირჩიეთ თანამშრომელი.');
  if (!isDate(b?.date)) throw new HttpError(400, 'თარიღი არასწორია.');
  const start = parseTime(b?.start ?? b?.startTime, 'დაწყების დრო');
  const end = parseTime(b?.end ?? b?.endTime, 'დასრულების დრო');
  if (start >= end) throw new HttpError(400, 'დასრულების დრო დაწყების დროზე გვიან უნდა იყოს.');
  const note = String(b?.note ?? '').trim().replace(/\s+/g, ' ');
  if (note.length > 200) throw new HttpError(400, 'შენიშვნა ძალიან გრძელია (მაქსიმუმ 200 სიმბოლო).');
  return { userId, date: b.date, start, end, note };
}

export function parsePreset(b) {
  const name = String(b?.name ?? '').trim().replace(/\s+/g, ' ');
  if (!name) throw new HttpError(400, 'ჩაწერეთ ცვლის სახელი.');
  if (name.length > 60) throw new HttpError(400, 'სახელი ძალიან გრძელია (მაქსიმუმ 60 სიმბოლო).');
  const start = parseTime(b?.start ?? b?.startTime, 'დაწყების დრო');
  const end = parseTime(b?.end ?? b?.endTime, 'დასრულების დრო');
  if (start >= end) throw new HttpError(400, 'დასრულების დრო დაწყების დროზე გვიან უნდა იყოს.');
  return { name, start, end };
}

export function parseRange(url) {
  const q = new URL(url).searchParams;
  const today = tbilisiToday();
  const mon = weekStart(today);
  const from = q.get('from') || mon, to = q.get('to') || dayShift(mon, 6);
  if (!isDate(from) || !isDate(to)) throw new HttpError(400, 'თარიღი არასწორია.');
  if (from > to) throw new HttpError(400, 'საწყისი თარიღი საბოლოოზე ადრე უნდა იყოს.');
  if (dayDiff(to, from) > 90) throw new HttpError(400, 'პერიოდი ძალიან გრძელია (მაქსიმუმ 90 დღე).');
  return { from, to };
}

const SEL = `SELECT s.id, s.user_id, u.name, u.role, s.date, s.start_time, s.end_time, s.note
  FROM shifts s JOIN users u ON u.id = s.user_id`;

export const rangeStmt = (db, from, to) => db.prepare(`${SEL} WHERE s.date >= ? AND s.date <= ? ORDER BY s.date, s.start_time, s.id`).bind(from, to);
export const loadRange = async (db, from, to) => (await rangeStmt(db, from, to).all()).results.map(shiftOut);

// ორი ცვლა ემთხვევა, თუ დროის შუალედები იკვეთება (საზღვარი, მაგ. 15:00, გადაფარვად არ ითვლება)
export const overlapsTime = (a, b) => a.start < b.end && b.start < a.end;

export async function findOverlaps(db, { userId, date, start, end, excludeId = 0 }) {
  const { results } = await db.prepare(`${SEL} WHERE s.user_id = ? AND s.date = ? AND s.id != ? AND s.start_time < ? AND ? < s.end_time ORDER BY s.start_time`)
    .bind(userId, date, excludeId, end, start).all();
  return results.map(shiftOut);
}

// ფლორისტი (scope = 'own') მხოლოდ საკუთარ ცვლას მართავს: ვისია ცვლა (user_id), და არა ვინ ჩაწერა
export function requireOwnShift(data, userId) {
  if (data.scope !== 'any' && userId !== data.user.id) throw forbidden('სხვისი ცვლის ჩაწერა ან შეცვლა მხოლოდ Boss-ს შეუძლია.');
}

export async function requireUser(db, id, { mustBeActive = true } = {}) {
  const u = await db.prepare('SELECT id, name, role, active FROM users WHERE id = ?').bind(id).first();
  if (!u) throw new HttpError(400, 'თანამშრომელი ვერ მოიძებნა.');
  if (mustBeActive && !u.active) throw new HttpError(400, 'გათიშულ თანამშრომელს ცვლა ვერ დაენიშნება.');
  return u;
}

export async function getShift(db, id) {
  const row = await db.prepare(`${SEL} WHERE s.id = ?`).bind(id).first();
  if (!row) throw new HttpError(404, 'ცვლა ვერ მოიძებნა.');
  return shiftOut(row);
}

export async function insertShift(db, t, by) {
  const r = await db.prepare(`INSERT INTO shifts (user_id, shop, date, start_time, end_time, note, created_by) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id`).bind(t.userId, SHOP, t.date, t.start, t.end, t.note, by).first();
  return r.id;
}

export const presetsStmt = db => db.prepare('SELECT id, name, start_time, end_time, sort FROM shift_presets ORDER BY sort, id');
export const loadPresets = async db => (await presetsStmt(db).all()).results.map(presetOut);

// ზუსტი დუბლიკატი (იგივე ადამიანი, დღე და საათები) — კოპირებისას/გამეორებისას გამოტოვდება
export const stamp = s => `${s.userId}:${s.date}:${s.start}:${s.end}`;
