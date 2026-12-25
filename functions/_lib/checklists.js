// ჩეკლისტები: დროის/თარიღის დამხმარეები, უფლებები (სერვერზე), ეგზემპლარების „ზარმაცი“ შექმნა და ჩატვირთვა.
import { HttpError, forbidden } from './db.js';
import { removeMediaRows } from './media.js';
import { ROLES } from './perm.js';
import { SHOP } from './shop.js';
import { loadCfg, countsOn } from './points-cfg.js';

export const MAX_ITEMS = 30, MAX_ITEM_PHOTOS = 10;
export const isMgr = u => u.role === 'owner';

// დღე ითვლება თბილისის დროით (UTC+4). ბრაუზერი თარიღს თავისი დროით აგზავნის, სერვერი კი ± 1 დღეს იღებს.
export const tbilisiToday = () => new Date(Date.now() + 4 * 3600e3).toISOString().slice(0, 10);
export const isDate = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(Date.parse(v + 'T00:00:00Z')) && new Date(v + 'T00:00:00Z').toISOString().slice(0, 10) === v;
export const dayShift = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
export const dayDiff = (a, b) => Math.round((Date.parse(a + 'T00:00:00Z') - Date.parse(b + 'T00:00:00Z')) / 864e5);
export const weekdayOf = d => new Date(d + 'T00:00:00Z').getUTCDay();
export const nearToday = d => Math.abs(dayDiff(d, tbilisiToday())) <= 1;

// ხედავს: მფლობელი ყველაფერს; ფლორისტი — იმ ჩეკლისტებს, რომელთა როლებშიც ფლორისტია
export const canSee = (user, run) => isMgr(user) || String(run.roles).split(',').includes(user.role);
// მონიშვნა/ფოტო: დღევანდელზე (± 1 დღე); ძველ თარიღებს მხოლოდ მფლობელი ასწორებს
export const canActOn = (user, run) => isMgr(user) || nearToday(run.date);

const has = (o, k) => o && Object.prototype.hasOwnProperty.call(o, k);
const timeOrNull = (v, label) => {
  if (v === null || v === undefined || v === '') return null;
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(v))) throw new HttpError(400, `${label} არასწორია (ფორმატი: სთ:წთ).`);
  return String(v);
};
// შაბლონის მოთხოვნის ვალიდაცია → ჩასაწერი ველები
export function parseTemplate(b) {
  const name = String(b?.name ?? '').trim().replace(/\s+/g, ' ');
  if (!name) throw new HttpError(400, 'ჩაწერეთ ჩეკლისტის სახელი.');
  if (name.length > 60) throw new HttpError(400, 'სახელი ძალიან გრძელია (მაქსიმუმ 60 სიმბოლო).');
  const days = Array.isArray(b?.weekdays) ? b.weekdays.map(Number) : String(b?.weekdays ?? '').split('').map(Number);
  if (!days.length || days.some(d => !Number.isInteger(d) || d < 0 || d > 6)) throw new HttpError(400, 'აირჩიეთ კვირის დღეები.');
  const weekdays = [...new Set(days)].sort().join('');
  const startTime = timeOrNull(b?.startTime, 'დაწყების დრო'), dueTime = timeOrNull(b?.dueTime, 'ვადა');
  if (startTime && dueTime && startTime >= dueTime) throw new HttpError(400, 'დაწყების დრო ვადაზე ადრე უნდა იყოს.');
  if (!Array.isArray(b?.items) || !b.items.length) throw new HttpError(400, 'დაამატეთ მინიმუმ ერთი პუნქტი.');
  if (b.items.length > MAX_ITEMS) throw new HttpError(400, `ერთ ჩეკლისტში მაქსიმუმ ${MAX_ITEMS} პუნქტია.`);
  const items = b.items.map(it => {
    const text = String(it?.text ?? '').trim().replace(/\s+/g, ' ');
    if (!text) throw new HttpError(400, 'პუნქტის ტექსტი ცარიელია.');
    if (text.length > 120) throw new HttpError(400, 'პუნქტი ძალიან გრძელია (მაქსიმუმ 120 სიმბოლო).');
    return { text, photoRequired: it?.photoRequired ? 1 : 0 };
  });
  return { name, weekdays, startTime, dueTime, roles: ROLES.join(','), active: has(b, 'active') ? (b.active ? 1 : 0) : 1, items };
}

// ეგზემპლარების „ზარმაცი“ შექმნა: აქტიური შაბლონები, რომლებიც ამ კვირის დღეს ეხება; დღეში ერთი (UNIQUE). უკვე არსებულს არ ეხება.
const runCheckStmts = (db, date) => [
  db.prepare(`SELECT t.id, t.name, t.start_time, t.due_time, t.roles FROM checklist_templates t WHERE t.active = 1 AND instr(t.weekdays, ?) > 0 AND EXISTS (SELECT 1 FROM checklist_items i WHERE i.template_id = t.id)`).bind(String(weekdayOf(date))),
  db.prepare('SELECT template_id FROM checklist_runs WHERE date = ?').bind(date),
];
export const ensureRuns = async (db, date) => createRuns(db, date, await db.batch(runCheckStmts(db, date)));
// აბრუნებს true-ს, თუ რამე შეიქმნა
async function createRuns(db, date, [t, r]) {
  const have = new Set(r.results.map(x => x.template_id));
  const stmts = [];
  for (const tp of t.results) {
    if (have.has(tp.id)) continue;
    stmts.push(db.prepare(`INSERT OR IGNORE INTO checklist_runs (template_id, date, shop, name, start_time, due_time, roles) VALUES (?, ?, ?, ?, ?, ?, ?)`).bind(tp.id, date, SHOP, tp.name, tp.start_time, tp.due_time, tp.roles));
    // პუნქტების ასლი — მხოლოდ თუ ეგზემპლარს ჯერ პუნქტები არ აქვს (ერთდროული მოთხოვნების დროს არ გაორმაგდება)
    stmts.push(db.prepare(`INSERT INTO checklist_run_items (run_id, position, text, photo_required) SELECT r.id, i.position, i.text, i.photo_required FROM checklist_runs r JOIN checklist_items i ON i.template_id = r.template_id WHERE r.template_id = ?1 AND r.date = ?2 AND r.shop = ?3 AND NOT EXISTS (SELECT 1 FROM checklist_run_items x WHERE x.run_id = r.id) ORDER BY i.position`).bind(tp.id, date, SHOP));
  }
  if (stmts.length) {
    await db.batch(stmts);
    // ქულების დღეებში ყოველ ახალ სიაში ერთი შემთხვევითი პუნქტი ფოტოსაც ითხოვს (ერთხელ, სიის შექმნისას)
    if (countsOn(await loadCfg(db), date)) await db.prepare(`UPDATE checklist_run_items SET spot = 1, photo_required = 1 WHERE id IN (
      SELECT (SELECT i.id FROM checklist_run_items i WHERE i.run_id = r.id AND i.photo_required = 0 ORDER BY random() LIMIT 1) FROM checklist_runs r
      WHERE r.date = ?1 AND r.due_time IS NOT NULL AND NOT EXISTS (SELECT 1 FROM checklist_run_items x WHERE x.run_id = r.id AND (x.spot = 1 OR x.checked = 1)))`).bind(date).run();
  }
  return stmts.length > 0;
}

const iso = v => v ? String(v).replace(' ', 'T') + 'Z' : null;
export const itemOut = (i, photos = []) => ({ id: i.id, text: i.text, photoRequired: !!i.photo_required, spot: !!i.spot, checked: !!i.checked, byId: i.checked_by ?? null, by: i.by_name ?? null, at: iso(i.checked_at), photos });
export const RUN_COLS = `r.id, r.template_id, r.date, r.name, r.start_time, r.due_time, r.roles`;
const runOut = (r, items) => ({ id: r.id, templateId: r.template_id ?? null, date: r.date, name: r.name, start: r.start_time ?? null, due: r.due_time ?? null, roles: String(r.roles).split(','),
  items, total: items.length, done: items.filter(i => i.checked).length });

// ეგზემპლარები (პუნქტებითა და ფოტოებით) კონკრეტული წესით: where — SQL r-ზე
const whereStmts = (db, where, binds) => [
  db.prepare(`SELECT ${RUN_COLS}, COALESCE(t.sort, 99) AS srt FROM checklist_runs r LEFT JOIN checklist_templates t ON t.id = r.template_id WHERE ${where} ORDER BY srt, r.id`).bind(...binds),
  db.prepare(`SELECT i.id, i.run_id, i.text, i.photo_required, i.spot, i.checked, i.checked_by, u.name AS by_name, i.checked_at FROM checklist_run_items i JOIN checklist_runs r ON r.id = i.run_id LEFT JOIN users u ON u.id = i.checked_by WHERE ${where} ORDER BY i.run_id, i.position`).bind(...binds),
  db.prepare(`SELECT cm.item_id, cm.media_id FROM checklist_media cm JOIN checklist_run_items i ON i.id = cm.item_id JOIN checklist_runs r ON r.id = i.run_id WHERE ${where} ORDER BY cm.media_id`).bind(...binds),
];
const loadWhere = async (db, where, binds) => runsFrom(await db.batch(whereStmts(db, where, binds)));
function runsFrom([rr, ii, pp]) {
  const ph = new Map();
  for (const p of pp.results) (ph.get(p.item_id) || ph.set(p.item_id, []).get(p.item_id)).push(p.media_id);
  const by = new Map(rr.results.map(r => [r.id, []]));
  for (const i of ii.results) by.get(i.run_id)?.push(itemOut(i, ph.get(i.id) || []));
  return rr.results.map(r => ({ row: r, out: runOut(r, by.get(r.id)) }));
}
// ორმაღაზიიან ვერსიაში ერთ ჩეკლისტს დღეში ორი ეგზემპლარი ჰქონდა. მეორე (friends) მხოლოდ მაშინ ჩანს, თუ მასში რამე მონიშნულია ან პირველი საერთოდ არ არსებობს.
export const ONE_RUN = `(r.shop = '${SHOP}' OR EXISTS (SELECT 1 FROM checklist_run_items k WHERE k.run_id = r.id AND k.checked = 1)
  OR NOT EXISTS (SELECT 1 FROM checklist_runs m WHERE m.template_id = r.template_id AND m.date = r.date AND m.shop = '${SHOP}'))`;
// დღის ჩეკლისტები მომხმარებლისთვის (create = true → ზარმაცი შექმნა; მხოლოდ დღევანდელ ± 1 დღეზე)
export async function loadDay(db, user, date, create = true) {
  if (create && nearToday(date)) await ensureRuns(db, date);
  return (await loadWhere(db, `r.date = ? AND ${ONE_RUN}`, [date])).filter(x => canSee(user, x.row)).map(x => x.out);
}
// იგივე დღევანდელზე, სხვა მოთხოვნებთან ერთად ერთ batch-ში (bootstrap): ჯერ dayStmts, მერე dayFrom. ეგზემპლარის შექმნა დღეში ერთხელ ხდება და მაშინ თავიდან იკითხება
export const DAY_COUNT = 5;
export const dayStmts = (db, date) => [...runCheckStmts(db, date), ...whereStmts(db, `r.date = ? AND ${ONE_RUN}`, [date])];
export async function dayFrom(db, user, date, res) {
  if (await createRuns(db, date, res.slice(0, 2))) return loadDay(db, user, date, false);
  return runsFrom(res.slice(2, DAY_COUNT)).filter(x => canSee(user, x.row)).map(x => x.out);
}
// ერთი ეგზემპლარი ჟურნალით (ვინ რა დროს მონიშნა/მოხსნა)
export async function loadRunDetail(db, user, id) {
  const [x] = await loadWhere(db, 'r.id = ?', [id]);
  if (!x || !canSee(user, x.row)) throw new HttpError(404, 'ჩეკლისტი ვერ მოიძებნა.');
  const { results } = await db.prepare(`SELECT l.id, l.item_id, l.action, l.user_id, u.name AS by_name, l.at, i.text FROM checklist_log l LEFT JOIN users u ON u.id = l.user_id LEFT JOIN checklist_run_items i ON i.id = l.item_id WHERE l.run_id = ? ORDER BY l.id`).bind(id).all();
  return { run: x.out, log: results.map(l => ({ id: l.id, itemId: l.item_id, text: l.text, action: l.action, byId: l.user_id, by: l.by_name, at: iso(l.at) })) };
}

export const notFoundItem = () => new HttpError(404, 'პუნქტი ვერ მოიძებნა.');
export async function getItemRow(db, id) {
  const row = await db.prepare(`SELECT i.id, i.run_id, i.checked, i.photo_required, r.name, r.date, r.roles FROM checklist_run_items i JOIN checklist_runs r ON r.id = i.run_id WHERE i.id = ?`).bind(id).first();
  if (!row) throw notFoundItem();
  return row;
}

// ეგზემპლარების წაშლა (+ ფოტოები R2-იდანაც); where — SQL r-ზე
export async function deleteRuns(env, db, where, binds) {
  const { results } = await db.prepare(`SELECT m.id, m.r2_key, m.thumb_key FROM media m WHERE m.id IN (SELECT cm.media_id FROM checklist_media cm JOIN checklist_run_items i ON i.id = cm.item_id JOIN checklist_runs r ON r.id = i.run_id WHERE ${where})`).bind(...binds).all();
  await removeMediaRows(env, results);
  await db.prepare(`DELETE FROM checklist_runs WHERE id IN (SELECT r.id FROM checklist_runs r WHERE ${where})`).bind(...binds).run();
}

export const templateOut = (t, items) => ({ id: t.id, name: t.name, weekdays: t.weekdays.split('').map(Number), start: t.start_time ?? null, due: t.due_time ?? null, roles: t.roles.split(','), active: !!t.active, sort: t.sort,
  items: items.map(i => ({ text: i.text, photoRequired: !!i.photo_required })) });
export async function loadTemplates(db) {
  const [t, i] = await db.batch([db.prepare('SELECT * FROM checklist_templates ORDER BY sort, id'), db.prepare('SELECT template_id, text, photo_required FROM checklist_items ORDER BY template_id, position')]);
  return t.results.map(x => templateOut(x, i.results.filter(y => y.template_id === x.id)));
}
export { forbidden };
