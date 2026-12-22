import { handler, json } from '../../_lib/db.js';
import { tbilisiToday, dayShift, RUN_VISIBLE } from '../../_lib/checklists.js';

// GET /api/checklists/history?days=14 — (მფლობელი/მენეჯერი) ბოლო დღეების ეგზემპლარები: ვინ რამდენი შეასრულა და როდის დაასრულა
export const onRequestGet = handler(async ({ request, env }) => {
  const days = Math.min(Math.max(parseInt(new URL(request.url).searchParams.get('days'), 10) || 14, 1), 90);
  const from = dayShift(tbilisiToday(), -(days - 1));
  const { results } = await env.DB.prepare(`SELECT r.id, r.date, r.shop, r.name, r.due_time, COUNT(i.id) AS total, COALESCE(SUM(i.checked), 0) AS done, MAX(i.checked_at) AS last_at, COALESCE(t.sort, 99) AS srt
    FROM checklist_runs r LEFT JOIN checklist_run_items i ON i.run_id = r.id LEFT JOIN checklist_templates t ON t.id = r.template_id WHERE r.date >= ? AND ${RUN_VISIBLE} GROUP BY r.id ORDER BY r.date DESC, srt, r.id`).bind(from).all();
  return json({ runs: results.map(r => ({ id: r.id, date: r.date, shop: r.shop, name: r.name, due: r.due_time ?? null, total: r.total, done: r.done, lastAt: r.last_at ? String(r.last_at).replace(' ', 'T') + 'Z' : null })) });
});
