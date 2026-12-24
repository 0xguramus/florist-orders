import { handler, json } from '../_lib/db.js';
import { readStock, syncFlowers } from '../_lib/stock.js';

// GET /api/stock — FlowApp-ის ყვავილები, მარაგი და თაიგულები; ამავე დროს ჩვენს სიას FlowApp-ისას უსწორებს.
// { connected, at, items: [{ flowerId, name, unit, qty }], bouquets: [{ id, name, items: [{ flowerId, qty }] }] }
// connected: false — ბაზა მიერთებული არ არის, აპი თავისი სიით მუშაობს. FlowApp არ პასუხობს → 503.
export const onRequestGet = handler(async ({ env, data }) => {
  if (!env.STOCK_DB) return json({ connected: false, items: [], bouquets: [] });
  const { items, bouquets } = await readStock(env), ids = await syncFlowers(env.DB, items, data.pre?.[0].results);
  return json({ connected: true, at: new Date().toISOString(),
    items: items.filter(p => ids.has(p.id)).map(({ id, name, unit, qty }) => ({ flowerId: ids.get(id), name, unit, qty })),
    bouquets: bouquets.filter(b => b.parts.every(x => ids.has(x.pid))).map(b => ({ id: b.id, name: b.name, items: b.parts.map(x => ({ flowerId: ids.get(x.pid), qty: x.qty })) })) });
});
