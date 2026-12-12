import { handler, json, readJson, parseId, HttpError } from '../../_lib/db.js';
import { parseRule, getRule } from '../../_lib/automations.js';

// PUT /api/automations/:id — წესის შეცვლა (სრული), ან მხოლოდ ჩართვა/გამორთვა: {active}
// შეცვლილი წესი უკვე შესრულებულ შეკვეთებზე თავიდან არ ამუშავდება.
export const onRequestPut = handler(async ({ params, request, env, data }) => {
  const id = parseId(params.id), db = env.DB;
  const b = await readJson(request);
  await getRule(db, id);
  let res;
  if (b && Object.keys(b).length === 1 && 'active' in b) {
    res = await db.prepare(`UPDATE automations SET active = ?, updated_by = ?, updated_at = datetime('now') WHERE id = ?`).bind(b.active ? 1 : 0, data.user.id, id).run();
  } else {
    const r = await parseRule(db, b);
    res = await db.prepare(`UPDATE automations SET trigger = ?, status = ?, shop = ?, delivery = ?, action = ?, user_id = ?, task_title = ?, task_due_min = ?, active = ?, updated_by = ?, updated_at = datetime('now') WHERE id = ?`)
      .bind(r.trigger, r.status, r.shop, r.delivery, r.action, r.userId, r.taskTitle, r.taskDueMin, r.active, data.user.id, id).run();
  }
  if (!res.meta.changes) throw new HttpError(404, 'წესი ვერ მოიძებნა. შესაძლოა უკვე წაშლილია.');
  return json({ automation: await getRule(db, id) });
});

// DELETE /api/automations/:id — უკვე შექმნილი დავალებები და მინიჭებები რჩება
export const onRequestDelete = handler(async ({ params, env }) => {
  const id = parseId(params.id), db = env.DB;
  const [, del] = await db.batch([
    db.prepare('DELETE FROM automation_fired WHERE automation_id = ?').bind(id),
    db.prepare('DELETE FROM automations WHERE id = ?').bind(id),
  ]);
  if (!del.meta.changes) throw new HttpError(404, 'წესი ვერ მოიძებნა. შესაძლოა უკვე წაშლილია.');
  return json({ ok: true });
});
