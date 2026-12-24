import { handler, json, readJson, parseId, loadWriteOffs, validateWriteOff, requireDeleteRight, HttpError } from '../../_lib/db.js';
import { writeoffEvent } from '../../_lib/notify.js';

const notFound = () => new HttpError(404, 'ჩამოწერა ვერ მოიძებნა. შესაძლოა უკვე წაშლილია.');

export const onRequestGet = handler(async ({ params, env }) => {
  const [writeoff] = await loadWriteOffs(env.DB, 'WHERE o.id = ?', [parseId(params.id)]);
  if (!writeoff) throw notFound();
  return json({ writeoff });
});

// PUT /api/writeoffs/:id — replace fields and items
export const onRequestPut = handler(async ctx => {
  const { params, request, env, data } = ctx;
  const id = parseId(params.id), db = env.DB;
  const body = await readJson(request);
  const [w, [was]] = await Promise.all([validateWriteOff(db, body), loadWriteOffs(db, 'WHERE o.id = ?', [id])]);
  const res = await db.batch([
    db.prepare(`UPDATE write_offs SET date = ?, reason = ?, note = ?, updated_by = ?, updated_at = datetime('now') WHERE id = ?`).bind(w.date, w.reason, w.note, data.user.id, id),
    db.prepare('DELETE FROM write_off_items WHERE write_off_id = ?').bind(id),
    ...w.items.map(it => db.prepare('INSERT INTO write_off_items (write_off_id, flower_id, flower_name, qty) SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM write_offs WHERE id = ?)').bind(id, it.flowerId, it.name, it.qty, id)),
    db.prepare('SELECT o.created_by AS cb, cu.name AS cbn FROM write_offs o LEFT JOIN users cu ON cu.id = o.created_by WHERE o.id = ?').bind(id),
  ]);
  if (!res[0].meta.changes) throw notFound();
  const by = res[res.length - 1].results[0] || {};
  const { date, reason, note, items } = w;
  const key = x => JSON.stringify([x.date, x.reason, x.note, x.items.map(i => [i.name, i.qty])]);
  if (was && key(was) !== key(w)) await writeoffEvent(ctx, 'edit', w);
  return json({ writeoff: { id, date, reason, note, items, cb: by.cb ?? null, cbn: by.cbn ?? null, ub: data.user.id, ubn: data.user.name } });
});

// DELETE /api/writeoffs/:id
export const onRequestDelete = handler(async ctx => {
  const { params, env } = ctx;
  const id = parseId(params.id), db = env.DB;
  const row = await db.prepare('SELECT created_by FROM write_offs WHERE id = ?').bind(id).first();
  if (!row) throw notFound();
  requireDeleteRight(ctx, row.created_by);
  const [gone] = await loadWriteOffs(db, 'WHERE o.id = ?', [id]);
  const [, del] = await db.batch([
    db.prepare('DELETE FROM write_off_items WHERE write_off_id = ?').bind(id),
    db.prepare('DELETE FROM write_offs WHERE id = ?').bind(id),
  ]);
  if (!del.meta.changes) throw notFound();
  if (gone) await writeoffEvent(ctx, 'deleted', gone);
  return json({ ok: true });
});
