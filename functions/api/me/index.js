import { handler, json } from '../../_lib/db.js';
import { publicUser } from '../../_lib/users.js';

// GET /api/me — ვინ ვარ (სახელი, როლი, მაღაზია)
export const onRequestGet = handler(async ({ data }) => json({ me: publicUser(data.user) }));
