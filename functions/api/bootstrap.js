import { handler, json, loadAll } from '../_lib/db.js';
import { publicUser } from '../_lib/users.js';

// GET /api/bootstrap — current user + flowers + orders + write-offs in one request / one D1 batch (no write-offs for couriers)
export const onRequestGet = handler(async ({ env, data }) => json({ me: publicUser(data.user), ...await loadAll(env.DB, data.user.role) }));
