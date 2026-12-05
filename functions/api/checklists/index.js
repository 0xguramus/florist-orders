import { handler, json, HttpError } from '../../_lib/db.js';
import { isDate, tbilisiToday, loadDay } from '../../_lib/checklists.js';

// GET /api/checklists[?date=YYYY-MM-DD] — დღის ჩეკლისტები (პირველივე ნახვისას იქმნება, თბილისის დღევანდელ ± 1 დღეზე). ბრაუზერი ხედავს მხოლოდ იმას, რაც მის როლსა და მაღაზიას ეხება.
export const onRequestGet = handler(async ({ request, env, data }) => {
  const q = new URL(request.url).searchParams.get('date');
  if (q && !isDate(q)) throw new HttpError(400, 'თარიღი არასწორია.');
  const date = q || tbilisiToday();
  return json({ date, runs: await loadDay(env.DB, data.user, date) });
});
