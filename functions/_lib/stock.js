// FlowApp — ყვავილების სია და მარაგი, მხოლოდ წასაკითხად. env.STOCK_DB არის FlowApp-ის ბაზა (Cloudflare Pages-ის D1 binding).
// მთელ პროექტში ამ ბაზას მხოლოდ ეს ფაილი ეხება და მხოლოდ ქვემოთ ჩამოთვლილი SELECT-ებით (ამას tests/stock.test.js ამოწმებს).
// ღირებულება, ფასი და მოგება განზრახ არ იკითხება: ფლორისტს მხოლოდ სახელი, რაოდენობა და თაიგულის შემადგენლობა სჭირდება.
import { HttpError, cleanName } from './db.js';

// იგივე პოზიციები, რასაც FlowApp-ის გაყიდვის ფორმა სთავაზობს: აქტიური, მომსახურების გარდა. რაოდენობასაც FlowApp-ივით ვითვლით:
// დარჩენილი პარტიები მინუს გაყიდული, რომელსაც პარტია ჯერ არ ჰქონდა (estimated). რაოდენობები ბაზაში ×10-ია.
export const STOCK_SQL = `SELECT p.id, p.name, p.base_unit AS unit,
  COALESCE((SELECT SUM(b.qty_remaining_x10) FROM batches b WHERE b.product_id = p.id AND b.deleted_at IS NULL), 0)
  - COALESCE((SELECT SUM(a.qty_x10) FROM allocations a WHERE a.product_id = p.id AND a.estimated = 1), 0) AS q10
  FROM products p WHERE p.deleted_at IS NULL AND p.active = 1 AND p.type <> 'service' ORDER BY p.name`;
export const BOUQUET_SQL = `SELECT r.id, r.name, l.product_id AS pid, l.qty_x10 AS q10
  FROM recipes r JOIN recipe_lines l ON l.recipe_id = r.id WHERE r.deleted_at IS NULL ORDER BY r.name, r.id`;

const TIMEOUT = 4000;

export async function readStock(env) {
  let timer;
  const late = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('stock timeout')), TIMEOUT); });
  try {
    const [ps, bs] = await Promise.race([Promise.all([env.STOCK_DB.prepare(STOCK_SQL).all(), env.STOCK_DB.prepare(BOUQUET_SQL).all()]), late]);
    const items = ps.results.map(r => ({ id: String(r.id), name: cleanName(r.name || '?'), unit: r.unit || 'ღერო', qty: Math.max(0, r.q10) / 10 }));
    const known = new Set(items.map(p => p.id)), by = new Map();
    for (const r of bs.results) {
      const b = by.get(r.id) || by.set(r.id, { id: String(r.id), name: cleanName(r.name || '?'), parts: [] }).get(r.id);
      b.parts.push({ pid: String(r.pid), qty: Math.max(1, Math.round(r.q10 / 10)) });
    }
    // თაიგული, რომლის რომელიმე ყვავილიც FlowApp-ში გათიშულია, არ ჩანს
    return { items, bouquets: [...by.values()].filter(b => b.parts.every(x => known.has(x.pid))) };
  } catch (e) {
    console.error('stock', e);
    throw new HttpError(503, 'FlowApp-ის მარაგი ახლა ვერ იკითხება.');
  } finally { clearTimeout(timer); }
}

/* ---------- ჩვენი flowers ცხრილი მიჰყვება FlowApp-ის სიას ----------
   flowers.stock_id = FlowApp-ის პროდუქტის id. FlowApp-ში დამატებული აქაც ემატება, სახელშეცვლილს სახელი ეცვლება, გათიშული სიიდან ქრება.
   ჩვენი ძველი სია (stock_id ცარიელია) და უკვე ჩაწერილი გაყიდვები ხელუხლებელია: ჩანაწერს თავისი სახელი order_items-ში აქვს შენახული.
   აბრუნებს Map-ს: პროდუქტის id → ჩვენი flower id. */
export const flowerRowsStmt = db => db.prepare('SELECT id, name, active, stock_id FROM flowers');
export async function syncFlowers(db, items, known = null) {
  const load = async () => (await flowerRowsStmt(db).all()).results;
  const mapOf = rows => new Map(rows.filter(f => f.stock_id).map(f => [f.stock_id, f.id]));
  const rows = known ?? await load();
  if (!items.length) return mapOf(rows);   // ცარიელი პასუხით სიას არ ვშლით
  const linked = new Map(rows.filter(f => f.stock_id).map(f => [f.stock_id, f])), names = new Map(rows.map(f => [f.name.toLowerCase(), f])), now = new Set(items.map(p => p.id));
  const st = [];
  for (const p of items) {
    const f = linked.get(p.id), same = names.get(p.name.toLowerCase());
    if (f) {
      if (f.name !== p.name && (!same || same === f)) st.push(db.prepare('UPDATE OR IGNORE flowers SET name = ? WHERE id = ?').bind(p.name, f.id));
      if (!f.active) st.push(db.prepare('UPDATE flowers SET active = 1 WHERE id = ?').bind(f.id));
    } else if (same && !same.stock_id) {   // ზუსტად იგივე სახელი უკვე გვქონდა
      st.push(db.prepare('UPDATE flowers SET stock_id = ?, active = 1 WHERE id = ?').bind(p.id, same.id));
      same.stock_id = p.id;
    } else {   // სახელი უნიკალურია: მოსახელე პროდუქტს ნომერი ემატება
      let name = p.name;
      for (let n = 2; names.has(name.toLowerCase()); n++) name = `${p.name} (${n})`;
      names.set(name.toLowerCase(), { name, stock_id: p.id });
      st.push(db.prepare('INSERT OR IGNORE INTO flowers (name, stock_id) VALUES (?, ?)').bind(name, p.id));
    }
  }
  for (const f of linked.values()) if (f.active && !now.has(f.stock_id)) st.push(db.prepare('UPDATE flowers SET active = 0 WHERE id = ?').bind(f.id));
  if (!st.length) return mapOf(rows);
  await db.batch(st);
  return mapOf(await load());
}

// ასარჩევი სია: FlowApp-ის მიერთების შემდეგ მხოლოდ მისი ყვავილები (პირველ წაკითხვამდე — ჩვენი ძველი სია)
export function pickList(env, rows) {
  const fa = env.STOCK_DB ? rows.filter(f => f.stock_id) : [];
  return (fa.length ? fa : rows).map(({ id, name }) => ({ id, name }));
}
export function ownListOnly(env) {
  if (env.STOCK_DB) throw new HttpError(409, 'ყვავილების სია FlowApp-იდან მოდის. დაამატეთ ან შეცვალეთ იქ, აქ თავისით გამოჩნდება.');
}
