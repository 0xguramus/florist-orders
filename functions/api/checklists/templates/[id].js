import { handler, json, readJson, parseId, HttpError } from '../../../_lib/db.js';
import { parseTemplate, loadTemplates, deleteRuns, tbilisiToday } from '../../../_lib/checklists.js';

const gone = () => new HttpError(404, 'ჩეკლისტის შაბლონი ვერ მოიძებნა.');
// ცვლილების შემდეგ დღევანდელი და მომავალი ეგზემპლარები, რომლებშიც ჯერ არაფერი არის მონიშნული, წაიშლება და ახალი შაბლონით თავიდან შეიქმნება (მონიშნულები უცვლელი რჩება)
const dropUntouched = (env, id) => deleteRuns(env, env.DB, `r.template_id = ? AND r.date >= ? AND NOT EXISTS (SELECT 1 FROM checklist_run_items x WHERE x.run_id = r.id AND x.checked = 1)`, [id, tbilisiToday()]);

// PUT /api/checklists/templates/:id — შაბლონისა და პუნქტების სრული ჩანაცვლება. გასულ დღეებს არ ეხება (ეგზემპლარებს ასლი აქვთ).
export const onRequestPut = handler(async ({ params, request, env, data }) => {
  const id = parseId(params.id), db = env.DB, t = parseTemplate(await readJson(request));
  if (!await db.prepare('SELECT 1 FROM checklist_templates WHERE id = ?').bind(id).first()) throw gone();
  await db.batch([
    db.prepare(`UPDATE checklist_templates SET name = ?, shop = ?, weekdays = ?, start_time = ?, due_time = ?, roles = ?, active = ?, updated_by = ?, updated_at = datetime('now') WHERE id = ?`).bind(t.name, t.shop, t.weekdays, t.startTime, t.dueTime, t.roles, t.active, data.user.id, id),
    db.prepare('DELETE FROM checklist_items WHERE template_id = ?').bind(id),
    ...t.items.map((it, k) => db.prepare('INSERT INTO checklist_items (template_id, position, text, photo_required) SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM checklist_templates WHERE id = ?)').bind(id, k + 1, it.text, it.photoRequired, id)),
  ]);
  await dropUntouched(env, id);
  return json({ template: (await loadTemplates(db)).find(x => x.id === id) });
});

// DELETE /api/checklists/templates/:id[?runs=1] — შაბლონის წაშლა. ?runs=1 — მისი ყველა ეგზემპლარიც (ისტორიაც) იშლება; სხვაგვარად ისტორია რჩება.
export const onRequestDelete = handler(async ({ params, request, env }) => {
  const id = parseId(params.id), db = env.DB;
  if (!await db.prepare('SELECT 1 FROM checklist_templates WHERE id = ?').bind(id).first()) throw gone();
  if (new URL(request.url).searchParams.has('runs')) await deleteRuns(env, db, 'r.template_id = ?', [id]);
  else await dropUntouched(env, id);
  await db.prepare('DELETE FROM checklist_templates WHERE id = ?').bind(id).run();
  return json({ ok: true });
});
