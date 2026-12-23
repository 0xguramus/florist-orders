import { handler, json } from '../_lib/db.js';
import { readStock, stockLinks } from '../_lib/stock.js';

// GET /api/stock — რა არის ახლა FlowApp-ის მარაგში: { connected, at, items: [{ id, name, unit, qty }], links: { flowerId: productId } }
// connected: false — ბაზა მიერთებული არ არის და აპი მარაგს საერთოდ არ ახსენებს. FlowApp არ პასუხობს → 503.
export const onRequestGet = handler(async ({ env }) => {
  if (!env.STOCK_DB) return json({ connected: false, items: [], links: {} });
  const [items, fl] = await Promise.all([readStock(env), env.DB.prepare('SELECT id, name, stock_id FROM flowers WHERE active = 1 ORDER BY id').all()]);
  return json({ connected: true, at: new Date().toISOString(), items, links: stockLinks(fl.results, items) });
});
