import { handler, json, readJson, cleanName } from '../../_lib/db.js';
import { parseStockId } from '../../_lib/stock.js';

// GET /api/flowers — active flower list
export const onRequestGet = handler(async ({ env }) => {
  const { results } = await env.DB.prepare('SELECT id, name FROM flowers WHERE active = 1 ORDER BY id').all();
  return json({ flowers: results });
});

// POST /api/flowers {name, stockId?} — add (or re-activate a removed one with the same name). stockId links it to a FlowApp product.
export const onRequestPost = handler(async ({ request, env }) => {
  const body = await readJson(request), name = cleanName(body?.name), stockId = parseStockId(body) || null;
  const db = env.DB;
  const existing = await db.prepare('SELECT id, name, active FROM flowers WHERE lower(name) = lower(?)').bind(name).first();
  if (existing) {
    if (!existing.active || stockId) await db.prepare('UPDATE flowers SET active = 1, stock_id = COALESCE(?, stock_id) WHERE id = ?').bind(stockId, existing.id).run();
    return json({ flower: { id: existing.id, name: existing.name } });
  }
  const flower = await db.prepare('INSERT INTO flowers (name, stock_id) VALUES (?, ?) RETURNING id, name').bind(name, stockId).first();
  return json({ flower }, 201);
});
