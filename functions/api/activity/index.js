import { handler, json, HttpError } from '../../_lib/db.js';
import { loadActivity, dayRange } from '../../_lib/activity.js';

// GET /api/activity?day=YYYY-MM-DD[&user=<id>] — ერთი დღის (თბილისის დროით) აქტივობა, ახალი პირველი. მხოლოდ მფლობელი/მენეჯერი.
export const onRequestGet = handler(async ({ request, env }) => {
  const q = new URL(request.url).searchParams;
  const { day } = dayRange(q.get('day') || undefined);
  let user = null;
  if (q.get('user')) {
    user = Number(q.get('user'));
    if (!Number.isInteger(user) || user < 1) throw new HttpError(400, 'არასწორი მოთხოვნა.');
  }
  return json({ day, ...(await loadActivity(env.DB, day, user)) });
});
