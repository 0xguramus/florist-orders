import { handler, json, HttpError } from '../../_lib/db.js';
import { monthStmts, compute, pointsOut, isMonth, monthOf, tbilisiToday } from '../../_lib/points.js';

// GET /api/points?month=YYYY-MM — ერთი თვის ქულები დღეების მიხედვით. ფლორისტს მხოლოდ საკუთარი ეგზავნება, მფლობელს ყველასი
export const onRequestGet = handler(async ({ request, env, data }) => {
  const month = new URL(request.url).searchParams.get('month') || monthOf(tbilisiToday());
  if (!isMonth(month)) throw new HttpError(400, 'თვე არასწორია.');
  const res = data.pre ?? await env.DB.batch(monthStmts(env.DB, month));
  return json(pointsOut(compute(res.map(r => r.results), month), month, data.user));
});
