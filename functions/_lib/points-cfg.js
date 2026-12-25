// ქულების პარამეტრები: meta ცხრილის ერთი ჩანაწერი (key = 'points'). სანამ არ არსებობს, ქულები გამორთულია და აპი ძველებურად მუშაობს.
// { start: 'YYYY-MM-DD', prices: [{ from: 'YYYY-MM', tetri: 50 }] }
export const TRIAL_DAYS = 14;                 // პირველი დღეები თანხის გარეშე
export const DEFAULT_PRICE = 50;              // თეთრი
const plus = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);

export const cfgStmt = db => db.prepare(`SELECT value FROM meta WHERE key = 'points'`);
export function parseCfg(value) {
  try {
    const c = JSON.parse(value || 'null');
    return c?.start ? { start: c.start, trialEnd: plus(c.start, TRIAL_DAYS - 1), payFrom: plus(c.start, TRIAL_DAYS), prices: c.prices } : null;
  } catch { return null; }
}
export const loadCfg = async db => parseCfg(await cfgStmt(db).first('value'));
export const saveCfg = (db, { start, prices }) => db.prepare(`INSERT INTO meta (key, value) VALUES ('points', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).bind(JSON.stringify({ start, prices })).run();
export const countsOn = (cfg, date) => !!cfg && date >= cfg.start;
// თვის ფასი: ბოლო, რომელიც ამ თვემდე ან ამ თვიდან მოქმედებს
export const priceOf = (cfg, month) => cfg.prices.filter(p => p.from <= month).at(-1)?.tetri ?? cfg.prices[0].tetri;
