import { handler, json, readJson, HttpError } from '../../_lib/db.js';
import { isDate, weekStart, dayShift, loadRange, findOverlaps, insertShift, getShift, stamp } from '../../_lib/shifts.js';
import { shiftsEvent } from '../../_lib/notify.js';

// POST /api/shifts/copy-week {from, to, preview?} — from და to კვირის ორშაბათებია (ან ნებისმიერი დღე, ორშაბათზე გადავა).
// preview: true — ცვლილება არ იწერება, მხოლოდ რა მოხდებოდა.
export const onRequestPost = handler(async ctx => {
  const { request, env, data } = ctx;
  const b = await readJson(request);
  if (!isDate(b?.from) || !isDate(b?.to)) throw new HttpError(400, 'თარიღი არასწორია.');
  const srcFrom = weekStart(b.from), dstFrom = weekStart(b.to);
  if (srcFrom === dstFrom) throw new HttpError(400, 'აირჩიეთ სხვა კვირა, რომლისთვისაც გინდათ კოპირება.');
  const srcTo = dayShift(srcFrom, 6), dstTo = dayShift(dstFrom, 6);
  const [src, dst] = await Promise.all([loadRange(env.DB, srcFrom, srcTo), loadRange(env.DB, dstFrom, dstTo)]);
  const have = new Set(dst.map(stamp));
  const planned = [], skipped = [];
  for (const s of src) {
    const date = dayShift(dstFrom, Math.round((Date.parse(s.date + 'T00:00:00Z') - Date.parse(srcFrom + 'T00:00:00Z')) / 864e5));
    const t = { userId: s.userId, date, start: s.start, end: s.end, note: s.note };
    if (have.has(stamp(t))) { skipped.push({ date, name: s.name, start: s.start, end: s.end }); continue; }
    planned.push(t); have.add(stamp(t));
  }
  if (b.preview) {
    const overlaps = [];
    for (const t of planned) {
      const ov = await findOverlaps(env.DB, t);
      if (ov.length) overlaps.push({ date: t.date, userId: t.userId, overlaps: ov });
    }
    return json({ from: srcFrom, to: dstFrom, copy: planned.length, skip: skipped.length, skipped, overlaps });
  }
  const created = [], overlaps = [];
  for (const t of planned) {
    const ov = await findOverlaps(env.DB, t);
    const id = await insertShift(env.DB, t, data.user.id);
    const shift = await getShift(env.DB, id);
    created.push(shift);
    if (ov.length) overlaps.push({ date: t.date, shiftId: id, overlaps: ov });
  }
  await shiftsEvent(ctx, created, true);
  return json({ from: srcFrom, to: dstFrom, created, skipped, overlaps });
});
