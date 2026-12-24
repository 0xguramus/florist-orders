// ბაზის სარეზერვო ასლები: მთელი D1 ერთ gzip-ით შეკუმშულ JSON-ში, იმავე R2 საცავში (binding MEDIA), backup/ საქაღალდეში.
// ყოველდღიური ასლი თავისით კეთდება: თბილისის დღის პირველივე შესვლაზე (ცალკე Worker ან cron არ სჭირდება).
// ინახება: 30 დღიური, 12 თვიური (თვის 1-ლი რიცხვის ასლი), 10 ხელით შექმნილი. აღდგენა: scripts/backup-to-sql.mjs (იხ. README).
import { HttpError } from './db.js';

export const FORMAT = 'flowtracker-backup/1';
export const KEY_RE = /^backup\/(daily|monthly|manual)\/[0-9T-]{7,17}\.json\.gz$/;
export const KEEP = { 'backup/daily/': 30, 'backup/monthly/': 12, 'backup/manual/': 10 };
const SKIP = /^(sqlite_|_cf_|d1_)/;   // სისტემური ცხრილები
const SKIP_DATA = new Set(['login_failures', 'push_subs']);   // დროებითი მონაცემები და მოწყობილობების გამოწერები: სტრუქტურა ინახება, შიგთავსი — არა

export const tbilisiNow = (now = Date.now()) => new Date(now + 4 * 3600e3).toISOString();   // თბილისი = UTC+4 (ზაფხულის დრო არ აქვს)

export async function dumpDb(db) {
  const objs = (await db.prepare(`SELECT type, name, tbl_name, sql FROM sqlite_master WHERE sql IS NOT NULL AND type IN ('table', 'index') ORDER BY type DESC, name`).all())
    .results.filter(o => !SKIP.test(o.name));
  const tables = objs.filter(o => o.type === 'table' && !SKIP_DATA.has(o.name));
  // ერთი batch = ერთი თანმიმდევრული სურათი (ყველა SELECT ერთ ტრანზაქციაში)
  const res = tables.length ? await db.batch(tables.map(t => db.prepare(`SELECT * FROM "${t.name.replace(/"/g, '""')}"`))) : [];
  const data = {}, counts = {};
  tables.forEach((t, i) => { data[t.name] = res[i].results || []; counts[t.name] = data[t.name].length; });
  return { format: FORMAT, created_at: new Date().toISOString(), schema: objs.map(o => ({ type: o.type, name: o.name, sql: o.sql })), counts, data };
}

export async function gzip(str) {
  const s = new Blob([str]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(s).arrayBuffer());
}

async function listAll(bucket, prefix) {
  const out = [];
  let cursor;
  do {
    const r = await bucket.list({ prefix, cursor, include: ['customMetadata'] });
    out.push(...r.objects);
    cursor = r.truncated ? r.cursor : undefined;
  } while (cursor);
  return out;
}

export async function prune(bucket) {
  const removed = [];
  for (const [prefix, n] of Object.entries(KEEP)) {
    const old = (await listAll(bucket, prefix)).map(o => o.key).sort().reverse().slice(n);
    if (old.length) { await bucket.delete(old); removed.push(...old); }
  }
  return removed;
}

const setStatus = (db, status) => db.prepare(`INSERT INTO meta (key, value) VALUES ('backup_status', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).bind(JSON.stringify(status)).run();

// kind: 'daily' (თავისით) | 'manual' (მფლობელის ღილაკი). აბრუნებს სტატუსს; შეცდომას არ ისვრის — სტატუსში წერს.
export async function runBackup(env, kind = 'daily', now = Date.now()) {
  if (!env.MEDIA) throw new HttpError(503, 'საცავი ჯერ არ არის მიერთებული (R2 binding „MEDIA“).');
  const t = tbilisiNow(now), day = t.slice(0, 10);
  const status = { at: new Date(now).toISOString(), kind, ok: false };
  try {
    const dump = await dumpDb(env.DB);
    const body = await gzip(JSON.stringify(dump));
    const rows = Object.values(dump.counts).reduce((a, b) => a + b, 0);
    const keys = kind === 'manual'
      ? [`backup/manual/${t.slice(0, 19).replace(/:/g, '')}.json.gz`]
      : [`backup/daily/${day}.json.gz`, ...(day.endsWith('-01') ? [`backup/monthly/${day.slice(0, 7)}.json.gz`] : [])];
    const opts = { httpMetadata: { contentType: 'application/gzip' }, customMetadata: { rows: String(rows), kind } };
    for (const k of keys) await env.MEDIA.put(k, body, opts);
    const pruned = await prune(env.MEDIA);
    Object.assign(status, { ok: true, key: keys[0], size: body.length, rows, pruned: pruned.length });
  } catch (e) {
    console.error(e);
    status.error = String(e?.message || e).slice(0, 200);
  }
  await setStatus(env.DB, status).catch(() => {});
  return status;
}

// დღეში ერთხელ: პირველი შემსვლელი „იკავებს“ დღეს meta-ში (პირობითი UPDATE — ორი ერთდროული მოთხოვნიდან მხოლოდ ერთი გაიმარჯვებს),
// და ასლი ფონზე კეთდება (waitUntil), პასუხს არ აყოვნებს. memo — რომ იმავე isolate-ში ყოველ მოთხოვნაზე ბაზას არ მივმართოთ.
let claimedDay = null;
export async function maybeDailyBackup(env, now = Date.now()) {
  if (!env.MEDIA) return null;
  const day = tbilisiNow(now).slice(0, 10);
  if (claimedDay === day) return null;
  const r = await env.DB.prepare(`INSERT INTO meta (key, value) VALUES ('backup_day', ?1) ON CONFLICT(key) DO UPDATE SET value = excluded.value WHERE meta.value < excluded.value`).bind(day).run();
  claimedDay = day;
  if (!r.meta.changes) return null;
  return runBackup(env, 'daily', now);
}
export const _resetMemo = () => { claimedDay = null; };   // ტესტებისთვის

export async function listBackups(env) {
  const objs = env.MEDIA ? (await Promise.all(Object.keys(KEEP).map(p => listAll(env.MEDIA, p)))).flat() : [];
  const items = objs.map(o => ({ key: o.key, kind: o.key.split('/')[1], size: o.size, rows: Number(o.customMetadata?.rows) || null, at: new Date(o.uploaded).toISOString() }))
    .sort((a, b) => b.at.localeCompare(a.at) || b.key.localeCompare(a.key));
  const raw = await env.DB.prepare(`SELECT value FROM meta WHERE key = 'backup_status'`).first('value');
  let status = null;
  try { status = raw ? JSON.parse(raw) : null; } catch { /* ძველი/დაზიანებული ჩანაწერი */ }
  return { status, items };
}
