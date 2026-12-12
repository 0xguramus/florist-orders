import { handler, json } from '../../_lib/db.js';
import { chatOverview } from '../../_lib/chat.js';

// GET /api/chat — არხები და შეკვეთის საუბრები: ბოლო შეტყობინება, ჩემი წაუკითხავი და მოხსენიებები
export const onRequestGet = handler(async ({ env, data }) => json(await chatOverview(env.DB, data.user)));
