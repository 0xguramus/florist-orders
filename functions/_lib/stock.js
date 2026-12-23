// FlowApp-ის მარაგი — მხოლოდ წასაკითხად. env.STOCK_DB არის FlowApp-ის ბაზა (Cloudflare Pages-ის D1 binding).
// მთელ პროექტში ამ ბაზას მხოლოდ ეს ფაილი ეხება და მხოლოდ ერთი SELECT-ით (ამას tests/stock.test.js ამოწმებს).
// ღირებულება, ფასი და მოგება განზრახ არ იკითხება: ფლორისტს მხოლოდ სახელი და რაოდენობა სჭირდება.
import { HttpError } from './db.js';

// ისევე, როგორც FlowApp ითვლის: დარჩენილი პარტიები მინუს გაყიდული, რომელსაც პარტია ჯერ არ ჰქონდა (estimated). რაოდენობები ბაზაში ×10-ია.
export const STOCK_SQL = `SELECT p.id, p.name, p.base_unit AS unit,
  COALESCE((SELECT SUM(b.qty_remaining_x10) FROM batches b WHERE b.product_id = p.id AND b.deleted_at IS NULL), 0)
  - COALESCE((SELECT SUM(a.qty_x10) FROM allocations a WHERE a.product_id = p.id AND a.estimated = 1), 0) AS q10
  FROM products p WHERE p.deleted_at IS NULL AND p.active = 1 AND p.type IN ('flower', 'greenery') ORDER BY p.name`;

const TIMEOUT = 4000;

export async function readStock(env) {
  let timer;
  const late = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('stock timeout')), TIMEOUT); });
  try {
    const { results } = await Promise.race([env.STOCK_DB.prepare(STOCK_SQL).all(), late]);
    return results.map(r => ({ id: String(r.id), name: r.name, unit: r.unit || 'ღერო', qty: Math.max(0, r.q10) / 10 }));
  } catch (e) {
    console.error('stock', e);
    throw new HttpError(503, 'FlowApp-ის მარაგი ახლა ვერ იკითხება.');
  } finally { clearTimeout(timer); }
}

/* ---------- რომელი ყვავილი რომელ პროდუქტს შეესაბამება ----------
   flowers.stock_id: პროდუქტის id — მფლობელმა მიაბა; '' — მფლობელმა მოხსნა; NULL — სახელით ემთხვევა.
   სახელით მხოლოდ ცალსახა დამთხვევა ითვლება: ერთი ყვავილი და ერთი პროდუქტი. საეჭვო დაუკავშირებელი რჩება. */
const WORDS = { red: 'წითელი', white: 'თეთრი', pink: 'ვარდისფერი', blue: 'ლურჯი', yellow: 'ყვითელი', orange: 'ნარინჯისფერი', purple: 'იისფერი',
  spray: 'სპრეი', austin: 'ოსტინის', jumelia: 'ჯუმელია', chrysanthemum: 'ქრიზანთემა', eustoma: 'ეუსტომა', gypsophila: 'გიფსოფილა', 'გიპსოფილა': 'გიფსოფილა',
  lily: 'ლილია', lilies: 'ლილია', matthiola: 'მატიოლა', sunflower: 'მზესუმზირა', sunflowers: 'მზესუმზირა', tulip: 'ტიტა', tulips: 'ტიტა', 'ტულიფანი': 'ტიტა',
  eucalyptus: 'ევკალიპტი', 'ევკალიფტი': 'ევკალიპტი', hydrangea: 'ჰორტენზია', peony: 'პეონი', peonies: 'პეონი' };
const FLAGS = { '🇪🇨': ' ეკვადორი ', '🇦🇲': ' სომხეთი ', '🇳🇱': ' ჰოლანდია ', '🇰🇪': ' კენია ', '🇬🇪': ' საქართველო ' };
const COUNTRIES = new Set(Object.values(FLAGS).map(s => s.trim()));
function key(name) {
  let s = String(name ?? '');
  for (const [f, w] of Object.entries(FLAGS)) s = s.replaceAll(f, w);
  const w = s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(x => x && x !== 'ვარდი' && x !== 'rose' && x !== 'roses').map(x => WORDS[x] || x);
  return { base: w.filter(x => !COUNTRIES.has(x)).sort().join(' '), land: w.filter(x => COUNTRIES.has(x)).sort().join(' ') };
}

// → { [flowerId]: productId }
export function stockLinks(flowers, items) {
  const links = {}, byId = new Set(items.map(p => p.id));
  for (const f of flowers) if (f.stock_id && byId.has(f.stock_id)) links[f.id] = f.stock_id;
  const fs = flowers.filter(f => f.stock_id == null).map(f => ({ id: f.id, ...key(f.name) })).filter(f => f.base);
  const ps = items.map(p => ({ id: p.id, ...key(p.name) })).filter(p => p.base);
  const match = fits => {
    const taken = new Set(Object.values(links)), free = fs.filter(f => !(f.id in links));
    for (const f of free) {
      const c = ps.filter(p => fits(f, p));
      if (c.length === 1 && !taken.has(c[0].id) && free.filter(x => fits(x, c[0])).length === 1) links[f.id] = c[0].id;
    }
  };
  match((f, p) => f.base === p.base && f.land === p.land);                         // ჯერ ზუსტად: სახელი და ქვეყანა
  match((f, p) => f.base === p.base && (f.land === p.land || !f.land || !p.land));   // მერე: ქვეყანა ერთ-ერთს არ უწერია
  return links;
}

// მოთხოვნიდან: undefined — არ არის; '' — მოხსნა; სხვა — პროდუქტის id
export function parseStockId(b) {
  if (!b || !Object.prototype.hasOwnProperty.call(b, 'stockId')) return undefined;
  const v = b.stockId == null ? '' : String(b.stockId);
  if (!/^[A-Za-z0-9_-]{0,64}$/.test(v)) throw new HttpError(400, 'FlowApp-ის პროდუქტი არასწორია.');
  return v;
}
