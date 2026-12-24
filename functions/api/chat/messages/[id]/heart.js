import { handler, json, readJson, parseId, HttpError } from '../../../../_lib/db.js';
import { openChannel, withExtras, getMessageRow, notFoundMsg } from '../../../../_lib/chat.js';
import { heartEvent, heartOffStmt } from '../../../../_lib/notify.js';

// PUT /api/chat/messages/:id/heart {on} — ჩემი გული შეტყობინებაზე. ვგზავნით სასურველ მდგომარეობას და არა „შეცვალე“-ს,
// ამიტომ განმეორებული ან დაგვიანებული მოთხოვნა არაფერს აფუჭებს. ავტორს ერთხელ ეცნობება, თუნდაც გული მოიხსნას და ისევ დაიდოს.
export const onRequestPut = handler(async ctx => {
  const { params, request, env, data } = ctx;
  const id = parseId(params.id), db = env.DB, user = data.user;
  const row = await getMessageRow(db, id);
  if (row.deleted_at) throw notFoundMsg();
  const info = await openChannel(db, user, row.channel);
  const { on } = await readJson(request);
  if (typeof on !== 'boolean') throw new HttpError(400, 'არასწორი მოთხოვნა.');
  if (on) {
    await db.prepare(`INSERT INTO chat_hearts (message_id, user_id) VALUES (?, ?) ON CONFLICT(message_id, user_id) DO UPDATE SET active = 1, changed_at = datetime('now') WHERE chat_hearts.active = 0`).bind(id, user.id).run();
    if (row.user_id != null && row.user_id !== user.id) {
      const r = await db.prepare(`UPDATE chat_hearts SET notified_at = datetime('now') WHERE message_id = ? AND user_id = ? AND active = 1 AND notified_at IS NULL`).bind(id, user.id).run();
      if (r.meta.changes) await heartEvent(ctx, info, row);
    }
  } else {
    await db.batch([
      db.prepare(`UPDATE chat_hearts SET active = 0, changed_at = datetime('now') WHERE message_id = ? AND user_id = ? AND active = 1`).bind(id, user.id),
      heartOffStmt(db, info.ch, id, user.id),
    ]);
  }
  const [msg] = await withExtras(db, [await getMessageRow(db, id)]);
  return json({ hearts: msg.hearts });
});
