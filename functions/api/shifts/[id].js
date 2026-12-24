import { handler, json, readJson, parseId } from '../../_lib/db.js';
import { parseShift, findOverlaps, requireUser, requireOwnShift, getShift } from '../../_lib/shifts.js';
import { shiftEvent } from '../../_lib/notify.js';

// PUT /api/shifts/:id
export const onRequestPut = handler(async ctx => {
  const { params, request, env, data } = ctx;
  const id = parseId(params.id), t = parseShift(await readJson(request)), db = env.DB;
  const was = await getShift(db, id);
  requireOwnShift(data, was.userId);                        // 404, თუ აღარ არსებობს
  requireOwnShift(data, t.userId);                          // სხვას ვერ გადააბარებს
  await requireUser(db, t.userId, { mustBeActive: false });
  const u = await db.prepare('SELECT active FROM users WHERE id = ?').bind(t.userId).first();
  if (u && !u.active && was.userId !== t.userId) await requireUser(db, t.userId); // ახალ გათიშულს ვერ გადავაკუთვნებთ
  const overlaps = await findOverlaps(db, { ...t, excludeId: id });
  await db.prepare(`UPDATE shifts SET user_id = ?, date = ?, start_time = ?, end_time = ?, note = ?, updated_by = ?, updated_at = datetime('now') WHERE id = ?`)
    .bind(t.userId, t.date, t.start, t.end, t.note, data.user.id, id).run();
  const shift = await getShift(db, id);
  await shiftEvent(ctx, 'edit', shift, was);
  return json({ shift, overlaps });
});

// DELETE /api/shifts/:id
export const onRequestDelete = handler(async ctx => {
  const { params, env, data } = ctx;
  const id = parseId(params.id);
  const was = await getShift(env.DB, id);
  requireOwnShift(data, was.userId);
  await env.DB.prepare('DELETE FROM shifts WHERE id = ?').bind(id).run();
  await shiftEvent(ctx, 'deleted', was);
  return json({ ok: true });
});
