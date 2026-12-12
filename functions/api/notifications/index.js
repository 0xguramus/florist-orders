import { handler, json, HttpError } from '../../_lib/db.js';
import { NOTIF_PAGE, KEEP_READ_DAYS, KEEP_ANY_DAYS, notifOut } from '../../_lib/notify.js';

// GET /api/notifications[?before=<id>] — ჩემი შეტყობინებები (ახალი პირველი) + წაუკითხავების რაოდენობა.
// პირველ გვერდზე ძველი შეტყობინებებიც სუფთავდება (წაკითხული — 60 დღის მერე, ნებისმიერი — 120 დღის მერე).
export const onRequestGet = handler(async ({ request, env, data }) => {
  const db = env.DB, user = data.user;
  const raw = new URL(request.url).searchParams.get('before');
  let before = null;
  if (raw != null && raw !== '') {
    before = Number(raw);
    if (!Number.isInteger(before) || before < 1) throw new HttpError(400, 'არასწორი მოთხოვნა.');
  }
  if (before == null) {
    await db.prepare(`DELETE FROM notifications WHERE user_id = ? AND ((read_at IS NOT NULL AND created_at < datetime('now', ?)) OR created_at < datetime('now', ?))`)
      .bind(user.id, `-${KEEP_READ_DAYS} days`, `-${KEEP_ANY_DAYS} days`).run();
  }
  const [list, cnt] = await db.batch([
    db.prepare(`SELECT n.id, n.kind, n.title, n.body, n.link, n.created_at, n.read_at, a.name AS actor_name FROM notifications n LEFT JOIN users a ON a.id = n.actor_id
      WHERE n.user_id = ? AND (? IS NULL OR n.id < ?) ORDER BY n.id DESC LIMIT ?`).bind(user.id, before, before, NOTIF_PAGE + 1),
    db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL').bind(user.id),
  ]);
  const rows = list.results;
  return json({ items: rows.slice(0, NOTIF_PAGE).map(notifOut), more: rows.length > NOTIF_PAGE, unread: cnt.results[0].n });
});
