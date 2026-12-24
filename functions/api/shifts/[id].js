import { handler, json, readJson, parseId } from '../../_lib/db.js';
import { parseShift, findOverlaps, requireUser, requireOwnShift, getShift } from '../../_lib/shifts.js';

// PUT /api/shifts/:id
export const onRequestPut = handler(async ({ params, request, env, data }) => {
  const id = parseId(params.id), t = parseShift(await readJson(request)), db = env.DB;
  requireOwnShift(data, (await getShift(db, id)).userId);   // 404, თუ აღარ არსებობს
  requireOwnShift(data, t.userId);                          // სხვას ვერ გადააბარებს
  await requireUser(db, t.userId, { mustBeActive: false });
  const u = await db.prepare('SELECT active FROM users WHERE id = ?').bind(t.userId).first();
  if (u && !u.active) {
    const cur = await getShift(db, id);
    if (cur.userId !== t.userId) await requireUser(db, t.userId); // ახალ გათიშულს ვერ გადავაკუთვნებთ
  }
  const overlaps = await findOverlaps(db, { ...t, excludeId: id });
  await db.prepare(`UPDATE shifts SET user_id = ?, date = ?, start_time = ?, end_time = ?, note = ?, updated_by = ?, updated_at = datetime('now') WHERE id = ?`)
    .bind(t.userId, t.date, t.start, t.end, t.note, data.user.id, id).run();
  return json({ shift: await getShift(db, id), overlaps });
});

// DELETE /api/shifts/:id
export const onRequestDelete = handler(async ({ params, env, data }) => {
  const id = parseId(params.id);
  requireOwnShift(data, (await getShift(env.DB, id)).userId);
  await env.DB.prepare('DELETE FROM shifts WHERE id = ?').bind(id).run();
  return json({ ok: true });
});
