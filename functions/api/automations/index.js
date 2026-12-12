import { handler, json, readJson, HttpError } from '../../_lib/db.js';
import { parseRule, listRules, getRule, MAX_RULES } from '../../_lib/automations.js';

// GET /api/automations — ყველა წესი (მფლობელი/მენეჯერი)
export const onRequestGet = handler(async ({ env }) => json({ automations: await listRules(env.DB) }));

// POST /api/automations — ახალი წესი
export const onRequestPost = handler(async ({ request, env, data }) => {
  const db = env.DB, r = await parseRule(db, await readJson(request));
  const n = await db.prepare('SELECT COUNT(*) AS n FROM automations').first('n');
  if (n >= MAX_RULES) throw new HttpError(400, `წესების რაოდენობა ${MAX_RULES}-ს არ უნდა აღემატებოდეს.`);
  const row = await db.prepare(`INSERT INTO automations (trigger, status, shop, delivery, action, user_id, task_title, task_due_min, active, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`)
    .bind(r.trigger, r.status, r.shop, r.delivery, r.action, r.userId, r.taskTitle, r.taskDueMin, r.active, data.user.id).first();
  return json({ automation: await getRule(db, row.id) }, 201);
});
