import { handler, json, readJson } from '../../../_lib/db.js';
import { parseTemplate, loadTemplates } from '../../../_lib/checklists.js';
import { SHOP } from '../../../_lib/shop.js';

// GET /api/checklists/templates — შაბლონები (მფლობელი)
export const onRequestGet = handler(async ({ env }) => json({ templates: await loadTemplates(env.DB) }));

// POST /api/checklists/templates
export const onRequestPost = handler(async ({ request, env, data }) => {
  const db = env.DB, t = parseTemplate(await readJson(request));
  const max = await db.prepare('SELECT COALESCE(MAX(sort), 0) AS m FROM checklist_templates').first('m');
  await db.batch([
    db.prepare(`INSERT INTO checklist_templates (name, shop, weekdays, start_time, due_time, roles, active, sort, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(t.name, SHOP, t.weekdays, t.startTime, t.dueTime, t.roles, t.active, max + 1, data.user.id),
    ...t.items.map((it, k) => db.prepare('INSERT INTO checklist_items (template_id, position, text, photo_required) VALUES ((SELECT MAX(id) FROM checklist_templates), ?, ?, ?)').bind(k + 1, it.text, it.photoRequired)),
  ]);
  const id = await db.prepare('SELECT MAX(id) AS id FROM checklist_templates').first('id');
  return json({ template: (await loadTemplates(db)).find(x => x.id === id) }, 201);
});
