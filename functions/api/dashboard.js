import { handler, json } from '../_lib/db.js';
import { parseQuery, loadDashboard } from '../_lib/dashboard.js';

// GET /api/dashboard?date=YYYY-MM-DD&shop=all|mono|friends — მხოლოდ მფლობელი/მენეჯერი (perm.js)
export const onRequestGet = handler(async ({ request, env }) => {
  const q = parseQuery(new URL(request.url).searchParams);
  return json(await loadDashboard(env.DB, q));
});
