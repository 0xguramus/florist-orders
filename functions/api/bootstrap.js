import { handler, json, allFrom, ALL_COUNT } from '../_lib/db.js';
import { publicUser } from '../_lib/users.js';
import { dayFrom, tbilisiToday, DAY_COUNT } from '../_lib/checklists.js';
import { shiftOut } from '../_lib/shifts.js';
import { pickList } from '../_lib/stock.js';
import { parseCfg } from '../_lib/points-cfg.js';
import { bootstrapStmts } from '../_lib/preload.js';

// GET /api/bootstrap — current user + flowers + orders + write-offs + tasks + today's checklists and shifts
export const onRequestGet = handler(async ({ env, data }) => {
  const date = data.preDate ?? tbilisiToday(), res = data.pre ?? await env.DB.batch(bootstrapStmts(env.DB, date));
  const all = allFrom(res.slice(0, ALL_COUNT)), today = res.at(-1).results.map(shiftOut);
  const runs = await dayFrom(env.DB, data.user, date, res.slice(ALL_COUNT, ALL_COUNT + DAY_COUNT));
  return json({ me: publicUser(data.user), ...all, flowers: pickList(env, all.flowers), flowapp: !!env.STOCK_DB, checklists: { date, runs }, shifts: { date, today }, points: parseCfg(res.at(-2).results[0]?.value) });
});
