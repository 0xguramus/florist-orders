import { handler, json, HttpError } from '../../_lib/db.js';
import { NOTIF_PAGE, notifOut, notifStmts, notifCleanup } from '../../_lib/notify.js';

// GET /api/notifications[?before=<id>] — ჩემი შეტყობინებები (ახალი პირველი) + წაუკითხავების რაოდენობა.
// ვადაგასული (წაკითხული — 60 დღის მერე, ნებისმიერი — 120 დღის მერე) აღარ ჩანს და ფონზე იშლება.
export const onRequestGet = handler(async ctx => {
  const { request, env, data } = ctx, db = env.DB, user = data.user;
  const raw = new URL(request.url).searchParams.get('before');
  let before = null;
  if (raw != null && raw !== '') {
    before = Number(raw);
    if (!Number.isInteger(before) || before < 1) throw new HttpError(400, 'არასწორი მოთხოვნა.');
  }
  const [list, cnt] = data.pre ?? await db.batch(notifStmts(db, user.id, before));
  const job = before == null ? notifCleanup(db, user.id) : null;
  if (job) { if (ctx.waitUntil) ctx.waitUntil(job); else await job; }
  const rows = list.results;
  return json({ items: rows.slice(0, NOTIF_PAGE).map(notifOut), more: rows.length > NOTIF_PAGE, unread: cnt.results[0].n });
});
