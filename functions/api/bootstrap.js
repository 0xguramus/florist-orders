import { handler, json, loadAll } from '../_lib/db.js';
import { publicUser } from '../_lib/users.js';
import { loadDay, tbilisiToday } from '../_lib/checklists.js';

// GET /api/bootstrap — current user + flowers + orders + write-offs + tasks + today's checklists in one go (no write-offs for couriers)
export const onRequestGet = handler(async ({ env, data }) => {
  const date = tbilisiToday();
  const [all, runs] = await Promise.all([loadAll(env.DB, data.user.role), loadDay(env.DB, data.user, date)]);
  return json({ me: publicUser(data.user), ...all, checklists: { date, runs } });
});
