import { handler, json, readJson, HttpError } from '../../_lib/db.js';
import { parseRange, parseShift, loadRange, loadPresets, findOverlaps, requireUser, requireOwnShift, insertShift, getShift } from '../../_lib/shifts.js';

// GET /api/shifts?from=&to= — კვირის (ან პერიოდის) ცვლები. ყველა ხედავს მთელ განრიგს.
export const onRequestGet = handler(async ({ request, env }) => {
  const { from, to } = parseRange(request.url);
  const [shifts, presets] = await Promise.all([loadRange(env.DB, from, to), loadPresets(env.DB)]);
  return json({ from, to, shifts, presets });
});

// POST /api/shifts — ერთი ცვლა (მფლობელი — ყველასთვის, ფლორისტი — მხოლოდ საკუთარი). გადაფარვა არ ბლოკავს, მხოლოდ ბრუნდება გასაფრთხილებლად.
export const onRequestPost = handler(async ({ request, env, data }) => {
  const t = parseShift(await readJson(request));
  requireOwnShift(data, t.userId);
  await requireUser(env.DB, t.userId);
  const overlaps = await findOverlaps(env.DB, t);
  const id = await insertShift(env.DB, t, data.user.id);
  return json({ shift: await getShift(env.DB, id), overlaps }, 201);
});
