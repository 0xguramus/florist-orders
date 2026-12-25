import { handler, json, readJson, parseId, HttpError } from '../../../_lib/db.js';
import { getItemRow, canSee, canActOn, itemOut } from '../../../_lib/checklists.js';
import { checklistDone } from '../../../_lib/notify.js';
import { forbidden } from '../../../_lib/db.js';

// PATCH /api/checklists/items/:id {checked: true|false} — მონიშვნა / მოხსნა. ორივე იწერება ჟურნალში (ვინ, როდის).
// ფოტოს მოთხოვნიანი პუნქტი ფოტოს გარეშე არ მოინიშნება: შემოწმება იმავე UPDATE-შია (შეჯიბრი არ არის), 409.
export const onRequestPatch = handler(async ctx => {
  const { params, request, env, data } = ctx;
  const id = parseId(params.id), db = env.DB, user = data.user;
  const b = await readJson(request);
  if (typeof b?.checked !== 'boolean') throw new HttpError(400, 'არასწორი მოთხოვნა.');
  const row = await getItemRow(db, id);
  if (!canSee(user, row)) throw new HttpError(404, 'პუნქტი ვერ მოიძებნა.');
  if (!canActOn(user, row)) throw forbidden('ძველი თარიღის ჩეკლისტს მხოლოდ Boss ასწორებს.');
  const stmts = b.checked
    ? [db.prepare(`UPDATE checklist_run_items SET checked = 1, checked_by = ?1, checked_at = datetime('now') WHERE id = ?2 AND checked = 0 AND (photo_required = 0 OR EXISTS (SELECT 1 FROM checklist_media WHERE item_id = ?2))`).bind(user.id, id),
       db.prepare(`INSERT INTO checklist_log (run_id, item_id, action, user_id) SELECT ?, ?, 'check', ? WHERE changes() > 0`).bind(row.run_id, id, user.id)]
    : [db.prepare(`UPDATE checklist_run_items SET checked = 0, checked_by = NULL, checked_at = NULL WHERE id = ? AND checked = 1`).bind(id),
       db.prepare(`INSERT INTO checklist_log (run_id, item_id, action, user_id) SELECT ?, ?, 'uncheck', ? WHERE changes() > 0`).bind(row.run_id, id, user.id)];
  const [upd] = await db.batch(stmts);
  const cur = await db.prepare(`SELECT i.id, i.text, i.photo_required, i.spot, i.checked, i.checked_by, u.name AS by_name, i.checked_at FROM checklist_run_items i LEFT JOIN users u ON u.id = i.checked_by WHERE i.id = ?`).bind(id).first();
  if (!cur) throw new HttpError(404, 'პუნქტი ვერ მოიძებნა.');
  if (!upd.meta.changes && b.checked && !cur.checked) throw new HttpError(409, 'ამ პუნქტს ფოტო სჭირდება. ჯერ ატვირთეთ ფოტო, შემდეგ მონიშნეთ.');
  const ph = await db.prepare('SELECT media_id FROM checklist_media WHERE item_id = ? ORDER BY media_id').bind(id).all();
  const counts = await db.prepare('SELECT COUNT(*) AS total, COALESCE(SUM(checked), 0) AS done FROM checklist_run_items WHERE run_id = ?').bind(row.run_id).first();
  if (b.checked && upd.meta.changes && counts.done === counts.total) await checklistDone(ctx, { id: row.run_id, name: row.name, date: row.date, roles: row.roles });
  return json({ item: itemOut(cur, ph.results.map(p => p.media_id)), run: { id: row.run_id, total: counts.total, done: counts.done } });
});
