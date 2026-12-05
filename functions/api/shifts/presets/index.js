import { handler, json, readJson } from '../../../_lib/db.js';
import { parsePreset, loadPresets, presetOut } from '../../../_lib/shifts.js';

// GET /api/shifts/presets — მზა ცვლები (ყველას, რომ ფორმაში გამოჩნდეს, თუ როდესმე გაიხსნება)
export const onRequestGet = handler(async ({ env }) => json({ presets: await loadPresets(env.DB) }));

// POST /api/shifts/presets
export const onRequestPost = handler(async ({ request, env, data }) => {
  const t = parsePreset(await readJson(request));
  const sort = await env.DB.prepare('SELECT COALESCE(MAX(sort), 0) AS m FROM shift_presets').first('m');
  const row = await env.DB.prepare(`INSERT INTO shift_presets (name, start_time, end_time, sort, created_by) VALUES (?, ?, ?, ?, ?) RETURNING id, name, start_time, end_time, sort`).bind(t.name, t.start, t.end, sort + 1, data.user.id).first();
  return json({ preset: presetOut(row) }, 201);
});
