import { handler, json, parseId, HttpError } from '../../../_lib/db.js';
import { requireOpenMonth, monthOf } from '../../../_lib/points.js';
import { pointsMark } from '../../../_lib/notify.js';

// DELETE /api/points/marks/:id — მოხსნილი ქულის დაბრუნება (სანამ თვე დამტკიცებული არ არის)
export const onRequestDelete = handler(async ctx => {
  const db = ctx.env.DB, m = await db.prepare('SELECT * FROM point_marks WHERE id = ?').bind(parseId(ctx.params.id)).first();
  if (!m) throw new HttpError(404, 'ეს ჩანაწერი აღარ არსებობს. განაახლეთ გვერდი.');
  await requireOpenMonth(db, monthOf(m.date));
  await db.prepare('DELETE FROM point_marks WHERE id = ?').bind(m.id).run();
  if (m.mark === 'void') await pointsMark(ctx, m.user_id, 'back', m.date);
  return json({ ok: true });
});
