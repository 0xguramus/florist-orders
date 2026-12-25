import { handler, json, HttpError } from '../../../_lib/db.js';
import { isMonth } from '../../../_lib/points.js';

// DELETE /api/points/months/:month — დამტკიცების გაუქმება: თვე ისევ ჩანაწერებიდან ითვლება
export const onRequestDelete = handler(async ({ params, env }) => {
  if (!isMonth(params.month)) throw new HttpError(400, 'თვე არასწორია.');
  const r = await env.DB.prepare('DELETE FROM point_months WHERE month = ?').bind(params.month).run();
  if (!r.meta.changes) throw new HttpError(404, 'ეს თვე დამტკიცებული არ არის.');
  return json({ ok: true });
});
