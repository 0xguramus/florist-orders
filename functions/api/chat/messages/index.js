import { handler, json, readJson, HttpError } from '../../../_lib/db.js';
import { openChannel, cleanBody, resolveMentions, msgOut, pageQuery, pageStmts, pageFrom } from '../../../_lib/chat.js';
import { chatEvent } from '../../../_lib/notify.js';

// GET /api/chat/messages?ch=&before=&after=&since= (იხ. pageStmts)
export const onRequestGet = handler(async ({ request, env, data }) => {
  const q = pageQuery(new URL(request.url).searchParams);
  return json(pageFrom(data.user, q, data.pre ?? await env.DB.batch(pageStmts(env.DB, q))));
});

// POST /api/chat/messages {ch, body, mentionIds, withPhotos} — ახალი შეტყობინება. ცარიელი ტექსტი მხოლოდ ფოტოსთან ერთად (withPhotos).
export const onRequestPost = handler(async ctx => {
  const { request, env, data } = ctx;
  const b = await readJson(request), db = env.DB, user = data.user;
  const info = await openChannel(db, user, b.ch);
  const body = cleanBody(b.body);
  if (!body && !b.withPhotos) throw new HttpError(400, 'შეტყობინება ცარიელია.');
  const mentions = await resolveMentions(db, user, info, b.mentionIds);
  // ერთი batch = ერთი ტრანზაქცია, ამიტომ MAX(id) ახლად ჩასმულია
  const ID = '(SELECT MAX(id) FROM chat_messages)';
  const [ins] = await db.batch([
    db.prepare('INSERT INTO chat_messages (channel, user_id, body) VALUES (?, ?, ?) RETURNING id, channel, user_id, body, created_at, edited_at, deleted_at').bind(info.ch, user.id, body),
    ...mentions.map(uid => db.prepare(`INSERT OR IGNORE INTO chat_mentions (message_id, user_id) VALUES (${ID}, ?)`).bind(uid)),
    // ჩემი შეტყობინება ჩემთვის წაკითხულია
    db.prepare(`INSERT INTO chat_reads (user_id, channel, last_id) VALUES (?, ?, ${ID}) ON CONFLICT(user_id, channel) DO UPDATE SET last_id = MAX(chat_reads.last_id, excluded.last_id)`).bind(user.id, info.ch),
  ]);
  const row = ins.results[0], msg = msgOut({ ...row, user_name: user.name }, [], mentions);
  await chatEvent(ctx, info, row.id, mentions, body);
  return json({ message: msg }, 201);
});
