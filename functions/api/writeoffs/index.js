import { handler, json, readJson, loadWriteOffs, validateWriteOff, stamp } from '../../_lib/db.js';
import { writeoffEvent } from '../../_lib/notify.js';

// GET /api/writeoffs — all write-offs with their items
export const onRequestGet = handler(async ({ env }) => json({ writeoffs: await loadWriteOffs(env.DB) }));

// POST /api/writeoffs — create
export const onRequestPost = handler(async ctx => {
  const { request, env, data } = ctx;
  const w = await validateWriteOff(env.DB, await readJson(request));
  const db = env.DB;
  // One batch = one transaction (D1 has a single writer), so MAX(id) is the row just inserted.
  const [ins] = await db.batch([
    db.prepare('INSERT INTO write_offs (date, reason, note, created_by) VALUES (?, ?, ?, ?) RETURNING id').bind(w.date, w.reason, w.note, data.user.id),
    ...w.items.map(it => db.prepare('INSERT INTO write_off_items (write_off_id, flower_id, flower_name, qty) VALUES ((SELECT MAX(id) FROM write_offs), ?, ?, ?)')
      .bind(it.flowerId, it.name, it.qty)),
  ]);
  const { date, reason, note, items } = w;
  await writeoffEvent(ctx, 'new', w);
  return json({ writeoff: { id: ins.results[0].id, date, reason, note, items, ...stamp(data.user, true) } }, 201);
});
