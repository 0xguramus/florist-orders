import { handler, json, readJson, HttpError } from '../../../_lib/db.js';
import { loadMonth, requireOpenMonth, monthOf, dayDiff, VOID_DAYS, isDate } from '../../../_lib/points.js';
import { pointsMark } from '../../../_lib/notify.js';

// POST /api/points/marks — მხოლოდ მფლობელი
//   { userId, kind: 'list' | 'photo' | 'task', ref, date, reason } — ქულის მოხსნა მიზეზით (VOID_DAYS დღის განმავლობაში)
//   { userId, kind: 'shift', ref, date } — დღის მერე ჩაწერილი ცვლის დადასტურება
export const onRequestPost = handler(async ctx => {
  const { request, env, data } = ctx, b = await readJson(request), db = env.DB, uid = Number(b.userId), ref = Number(b.ref);
  if (!Number.isInteger(uid) || !Number.isInteger(ref) || !isDate(b.date) || !['list', 'photo', 'task', 'shift'].includes(b.kind)) throw new HttpError(400, 'არასწორი მოთხოვნა.');
  const c = await loadMonth(db, monthOf(b.date)), gone = () => new HttpError(404, 'ეს ჩანაწერი აღარ არსებობს. განაახლეთ გვერდი.');
  await requireOpenMonth(db, monthOf(b.date));
  const put = (mark, reason) => db.prepare(`INSERT INTO point_marks (user_id, kind, ref, mark, date, reason, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id, kind, ref) DO UPDATE SET mark = excluded.mark, date = excluded.date, reason = excluded.reason, created_by = excluded.created_by, created_at = datetime('now')`).bind(uid, b.kind, ref, mark, b.date, reason, data.user.id).run();
  if (b.kind === 'shift') {
    if (!c.pending.some(p => p.id === ref && p.userId === uid && p.date === b.date)) throw gone();
    await put('ok', '');
    await pointsMark(ctx, uid, 'shift', b.date);
    return json({ ok: true });
  }
  const reason = String(b.reason ?? '').trim().replace(/\s+/g, ' ');
  if (!reason) throw new HttpError(400, 'მიუთითეთ მიზეზი: ფლორისტი მას დაინახავს.');
  if (reason.length > 200) throw new HttpError(400, 'მიზეზი ძალიან გრძელია (მაქსიმუმ 200 სიმბოლო).');
  const x = c.users.find(u => u.id === uid)?.days.find(d => d.date === b.date)?.items.find(i => i.kind === b.kind && i.ref === ref);
  if (!x) throw gone();
  if (x.state === 'void') throw new HttpError(409, 'ეს ქულა უკვე მოხსნილია.');
  if (!x.pts) throw new HttpError(409, 'აქ მოსახსნელი ქულა არ არის.');
  if (dayDiff(c.today, b.date) > VOID_DAYS) throw new HttpError(409, `ქულის მოხსნა მხოლოდ ${VOID_DAYS} დღის განმავლობაში შეიძლება.`);
  await put('void', reason);
  await pointsMark(ctx, uid, 'void', b.date, `−${x.pts}: ${x.title}. ${reason}`);
  return json({ ok: true });
});
