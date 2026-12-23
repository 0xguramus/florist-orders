import { handler, json, loadAll } from '../_lib/db.js';
import { publicUser } from '../_lib/users.js';
import { loadDay, tbilisiToday } from '../_lib/checklists.js';
import { loadRange } from '../_lib/shifts.js';
import { pickList } from '../_lib/stock.js';

// GET /api/bootstrap — current user + flowers + orders + write-offs + tasks + today's checklists and shifts
export const onRequestGet = handler(async ({ env, data }) => {
  const date = tbilisiToday();
  const [all, runs, today] = await Promise.all([
    loadAll(env.DB),
    loadDay(env.DB, data.user, date),
    loadRange(env.DB, date, date),
  ]);
  return json({ me: publicUser(data.user), ...all, flowers: pickList(env, all.flowers), flowapp: !!env.STOCK_DB, checklists: { date, runs }, shifts: { date, today } });
});
