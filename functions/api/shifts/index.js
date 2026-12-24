import { handler, json, readJson, HttpError } from '../../_lib/db.js';
import { parseRange, parseShift, shiftOut, presetOut, findOverlaps, requireUser, requireOwnShift, insertShift, getShift } from '../../_lib/shifts.js';
import { shiftsStmts } from '../../_lib/preload.js';
import { shiftEvent } from '../../_lib/notify.js';

// GET /api/shifts?from=&to= — კვირის (ან პერიოდის) ცვლები. ყველა ხედავს მთელ განრიგს.
export const onRequestGet = handler(async ({ request, env, data }) => {
  const { from, to } = parseRange(request.url);
  const [s, p] = data.pre ?? await env.DB.batch(shiftsStmts(env.DB, from, to));
  return json({ from, to, shifts: s.results.map(shiftOut), presets: p.results.map(presetOut) });
});

// POST /api/shifts — ერთი ცვლა (მფლობელი — ყველასთვის, ფლორისტი — მხოლოდ საკუთარი). გადაფარვა არ ბლოკავს, მხოლოდ ბრუნდება გასაფრთხილებლად.
export const onRequestPost = handler(async ctx => {
  const { request, env, data } = ctx;
  const t = parseShift(await readJson(request));
  requireOwnShift(data, t.userId);
  const [, overlaps] = await Promise.all([requireUser(env.DB, t.userId), findOverlaps(env.DB, t)]);
  const id = await insertShift(env.DB, t, data.user.id);
  const shift = await getShift(env.DB, id);
  await shiftEvent(ctx, 'new', shift);
  return json({ shift, overlaps }, 201);
});
