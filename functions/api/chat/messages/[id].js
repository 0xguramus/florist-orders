import { handler, json, readJson, parseId, HttpError, forbidden } from '../../../_lib/db.js';
import { openChannel, cleanBody, withExtras, getMessageRow, dropMessagePhotos, notFoundMsg } from '../../../_lib/chat.js';
import { chatUpdateStmt, chatDeleteStmt } from '../../../_lib/notify.js';

const isMgr = u => u.role === 'owner';

// PATCH /api/chat/messages/:id {body} — მხოლოდ საკუთარი შეტყობინება
export const onRequestPatch = handler(async ({ params, request, env, data }) => {
  const id = parseId(params.id), db = env.DB, user = data.user;
  const row = await getMessageRow(db, id);
  if (row.deleted_at) throw notFoundMsg();
  await openChannel(db, user, row.channel);
  if (row.user_id !== user.id) throw forbidden('მხოლოდ საკუთარ შეტყობინებას შეცვლით.');
  const b = await readJson(request);
  const body = cleanBody(b.body);
  if (!body) {
    const n = await db.prepare('SELECT COUNT(*) n FROM chat_media WHERE message_id = ?').bind(id).first('n');
    if (!n) throw new HttpError(400, 'შეტყობინება ცარიელია. წასაშლელად გამოიყენეთ „წაშლა“.');
  }
  await db.batch([
    db.prepare(`UPDATE chat_messages SET body = ?, edited_at = datetime('now') WHERE id = ? AND deleted_at IS NULL`).bind(body, id),
    chatUpdateStmt(db, row.channel, id, body),
  ]);
  const [msg] = await withExtras(db, [await getMessageRow(db, id)]);
  return json({ message: msg });
});

// DELETE /api/chat/messages/:id — ავტორი ან მფლობელი. ტექსტი და ფოტოები იშლება, ადგილი რჩება („წაშლილია“).
export const onRequestDelete = handler(async ({ params, env, data }) => {
  const id = parseId(params.id), db = env.DB, user = data.user;
  const row = await getMessageRow(db, id);
  if (row.deleted_at) return json({ ok: true });
  await openChannel(db, user, row.channel);
  if (row.user_id !== user.id && !isMgr(user)) throw forbidden('სხვის შეტყობინებას მხოლოდ Boss წაშლის.');
  await dropMessagePhotos(env, db, 'm.id = ?', [id]);
  await db.batch([
    db.prepare(`UPDATE chat_messages SET body = '', deleted_at = datetime('now') WHERE id = ?`).bind(id),
    db.prepare('DELETE FROM chat_mentions WHERE message_id = ?').bind(id),
    db.prepare('DELETE FROM chat_hearts WHERE message_id = ?').bind(id),
    chatDeleteStmt(db, row.channel, id),
  ]);
  return json({ ok: true });
});
