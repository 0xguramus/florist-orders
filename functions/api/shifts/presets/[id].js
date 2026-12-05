import { handler, json, readJson, parseId, HttpError } from '../../../_lib/db.js';
import { parsePreset, presetOut } from '../../../_lib/shifts.js';

const gone = () => new HttpError(404, 'მზა ცვლა ვერ მოიძებნა.');
const load = (db, id) => db.prepare('SELECT id, name, start_time, end_time, sort FROM shift_presets WHERE id = ?').bind(id).first();

// PUT /api/shifts/presets/:id
export const onRequestPut = handler(async ({ params, request, env, data }) => {
  const id = parseId(params.id), t = parsePreset(await readJson(request));
  if (!await load(env.DB, id)) throw gone();
  await env.DB.prepare(`UPDATE shift_presets SET name = ?, start_time = ?, end_time = ?, updated_by = ?, updated_at = datetime('now') WHERE id = ?`).bind(t.name, t.start, t.end, data.user.id, id).run();
  return json({ preset: presetOut(await load(env.DB, id)) });
});

// DELETE /api/shifts/presets/:id
export const onRequestDelete = handler(async ({ params, env }) => {
  const id = parseId(params.id);
  if (!await load(env.DB, id)) throw gone();
  await env.DB.prepare('DELETE FROM shift_presets WHERE id = ?').bind(id).run();
  return json({ ok: true });
});
