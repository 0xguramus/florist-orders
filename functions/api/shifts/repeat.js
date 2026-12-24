import { handler, json, readJson, HttpError } from '../../_lib/db.js';
import { isDate, dayShift, weekdayOf, dayDiff, parseTime, findOverlaps, requireUser, requireOwnShift, insertShift, getShift, loadRange, stamp } from '../../_lib/shifts.js';
import { shiftsEvent } from '../../_lib/notify.js';

// POST /api/shifts/repeat — ერთი და იმავე ცვლის დამატება რამდენიმე დღეზე (თანამშრომელი, კვირის დღეები, პერიოდი, საათები).
export const onRequestPost = handler(async ctx => {
  const { request, env, data } = ctx;
  const b = await readJson(request);
  const userId = Number(b?.userId);
  if (!Number.isInteger(userId) || userId < 1) throw new HttpError(400, 'აირჩიეთ თანამშრომელი.');
  requireOwnShift(data, userId);
  const days = Array.isArray(b?.weekdays) ? [...new Set(b.weekdays.map(Number))] : [];
  if (!days.length || days.some(d => !Number.isInteger(d) || d < 0 || d > 6)) throw new HttpError(400, 'აირჩიეთ კვირის დღეები.');
  if (!isDate(b?.from) || !isDate(b?.to) || b.from > b.to) throw new HttpError(400, 'თარიღი არასწორია.');
  if (dayDiff(b.to, b.from) > 90) throw new HttpError(400, 'პერიოდი ძალიან გრძელია (მაქსიმუმ 90 დღე).');
  const start = parseTime(b?.start ?? b?.startTime, 'დაწყების დრო');
  const end = parseTime(b?.end ?? b?.endTime, 'დასრულების დრო');
  if (start >= end) throw new HttpError(400, 'დასრულების დრო დაწყების დროზე გვიან უნდა იყოს.');
  const note = String(b?.note ?? '').trim().replace(/\s+/g, ' ');
  if (note.length > 200) throw new HttpError(400, 'შენიშვნა ძალიან გრძელია (მაქსიმუმ 200 სიმბოლო).');
  await requireUser(env.DB, userId);

  const dates = [];
  for (let d = b.from; d <= b.to; d = dayShift(d, 1)) if (days.includes(weekdayOf(d))) dates.push(d);
  if (!dates.length) throw new HttpError(400, 'ამ პერიოდში არჩეული კვირის დღე არ არის.');
  if (dates.length > 62) throw new HttpError(400, 'ერთ ჯერზე მაქსიმუმ 62 ცვლა ემატება.');

  const have = new Set((await loadRange(env.DB, b.from, b.to)).filter(s => s.userId === userId).map(stamp));
  const created = [], skipped = [], overlaps = [];
  for (const date of dates) {
    const t = { userId, date, start, end, note };
    if (have.has(stamp(t))) { skipped.push({ date, reason: 'duplicate' }); continue; }
    const ov = await findOverlaps(env.DB, t);
    const id = await insertShift(env.DB, t, data.user.id);
    have.add(stamp(t));
    const shift = await getShift(env.DB, id);
    created.push(shift);
    if (ov.length) overlaps.push({ date, shiftId: id, overlaps: ov });
  }
  await shiftsEvent(ctx, created);
  return json({ created, skipped, overlaps }, 201);
});
