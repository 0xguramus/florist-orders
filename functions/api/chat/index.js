import { handler, json } from '../../_lib/db.js';
import { overviewStmts, overviewFrom } from '../../_lib/chat.js';

// GET /api/chat — არხები და შეკვეთის საუბრები: ბოლო შეტყობინება, ჩემი წაუკითხავი და მოხსენიებები
export const onRequestGet = handler(async ({ env, data }) => json(overviewFrom(data.user, data.pre ?? await env.DB.batch(overviewStmts(env.DB, data.user.id)))));
