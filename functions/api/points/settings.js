import { handler, json, readJson, HttpError } from '../../_lib/db.js';
import { loadCfg, saveCfg, priceOf, DEFAULT_PRICE } from '../../_lib/points-cfg.js';
import { isDate, dayDiff, tbilisiToday, monthOf, nextMonth } from '../../_lib/points.js';
import { pointsStarted } from '../../_lib/notify.js';

// PUT /api/points/settings { start?: 'YYYY-MM-DD' | null, tetri?: 50 } — მხოლოდ მფლობელი.
// start: ჩართვა; დაწყებამდე შეიძლება შეცვლა ან გაუქმება (null), მერე — აღარ.
// tetri: სანამ თანხა არ ითვლება, ფასი მაშინვე იცვლება; მერე ახალი ფასი მხოლოდ მომდევნო თვიდან მოქმედებს.
export const onRequestPut = handler(async ctx => {
  const { request, env } = ctx, b = await readJson(request), db = env.DB, today = tbilisiToday();
  let cfg = await loadCfg(db), started = false;
  if ('start' in b) {
    if (cfg && today >= cfg.start) throw new HttpError(409, 'ქულების დათვლა უკვე დაწყებულია, ამიტომ დღე აღარ იცვლება.');
    if (b.start === null) { await db.prepare(`DELETE FROM meta WHERE key = 'points'`).run(); return json({ ok: true }); }
    if (!isDate(b.start) || dayDiff(b.start, today) < 0 || dayDiff(b.start, today) > 90) throw new HttpError(400, 'აირჩიეთ დღე: დღევანდელი ან მომავალი, 90 დღის ფარგლებში.');
    cfg = { start: b.start, prices: [{ from: monthOf(b.start), tetri: cfg ? priceOf(cfg, monthOf(cfg.start)) : DEFAULT_PRICE }] };
    started = true;
  }
  if (!cfg) throw new HttpError(409, 'ქულები ჯერ ჩართული არ არის.');
  if ('tetri' in b) {
    const t = Number(b.tetri);
    if (!Number.isInteger(t) || t < 1 || t > 1000) throw new HttpError(400, 'ფასი უნდა იყოს 1-დან 1000 თეთრამდე.');
    if (started || today < cfg.payFrom) cfg.prices = [{ from: monthOf(cfg.start), tetri: t }];
    else { const from = nextMonth(monthOf(today)); cfg.prices = [...cfg.prices.filter(p => p.from < from), { from, tetri: t }]; }
  }
  await saveCfg(db, cfg);
  if (started) await pointsStarted(ctx, cfg.start);
  return json({ ok: true });
});
