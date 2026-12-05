import { handler, json, parseId, HttpError } from '../../../_lib/db.js';
import { COURIER_FROM } from '../../../_lib/orders.js';

// GET /api/orders/:id/history — ვინ, როდის და რა შეცვალა (ახლიდან ძველისკენ). კურიერისთვის მხოლოდ ხილულ შეკვეთებზე.
export const onRequestGet = handler(async ({ params, env, data }) => {
  const id = parseId(params.id), db = env.DB;
  const o = await db.prepare('SELECT status FROM orders WHERE id = ?').bind(id).first();
  if (!o || (data.user.role === 'courier' && !COURIER_FROM.includes(o.status))) throw new HttpError(404, 'შეკვეთა ვერ მოიძებნა. შესაძლოა უკვე წაშლილია.');
  const { results } = await db.prepare(`SELECT h.id, h.kind, h.old_val, h.new_val, h.user_id, u.name AS user_name, h.at FROM order_history h LEFT JOIN users u ON u.id = h.user_id WHERE h.order_id = ? ORDER BY h.id DESC LIMIT 200`).bind(id).all();
  return json({ history: results.map(r => ({ id: r.id, kind: r.kind, from: r.old_val, to: r.new_val, by: r.user_name ?? null, byId: r.user_id ?? null, at: String(r.at).replace(' ', 'T') + 'Z' })) });
});
