import { handler, json, readJson, HttpError } from '../../../_lib/db.js';
import { loadMonth, pointsOut, requireOpenMonth, isMonth } from '../../../_lib/points.js';
import { pointsApproved } from '../../../_lib/notify.js';

// POST /api/points/months { month } — თვის დამტკიცება: ჯამები ინახება და აღარ იცვლება. თანხას აპი არ იხდის.
export const onRequestPost = handler(async ctx => {
  const { month } = await readJson(ctx.request), db = ctx.env.DB, me = ctx.data.user;
  if (!isMonth(month)) throw new HttpError(400, 'თვე არასწორია.');
  await requireOpenMonth(db, month);
  const p = pointsOut(await loadMonth(db, month), month, me);
  if (!p.on || !p.canClose) throw new HttpError(409, 'თვის დამტკიცება მხოლოდ მისი დასრულების შემდეგ შეიძლება.');
  if (p.pending.length) throw new HttpError(409, 'ჯერ გადაწყვიტეთ დაგვიანებით ჩაწერილი ცვლები: ქულები მათზეა დამოკიდებული.');
  if (!p.users.length) throw new HttpError(409, 'ამ თვეში ფლორისტი არ არის.');
  await db.batch(p.users.map(u => db.prepare('INSERT OR IGNORE INTO point_months (month, user_id, lists, photos, tasks, points, price, amount, approved_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(month, u.id, u.paid.lists, u.paid.photos, u.paid.tasks, u.paid.points, p.price, u.amount, me.id)));
  await pointsApproved(ctx, month);
  return json({ ok: true });
});
