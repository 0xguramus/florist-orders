#!/usr/bin/env node
// სარეზერვო ასლი (.json.gz, აპის „თანამშრომლები → სარეზერვო ასლები“-დან) → SQL ფაილი, რომლითაც ბაზა აღდგება.
//   node scripts/backup-to-sql.mjs flowtracker-daily-2026-12-12.json.gz > restore.sql
// აღდგენა ცარიელ, ახალ D1 ბაზაში (არსებულს არ ეხება), შემდეგ Pages-ში DB binding-ის გადართვა ახალ ბაზაზე:
//   npx wrangler d1 create florist-orders-restore
//   npx wrangler d1 execute florist-orders-restore --remote --file restore.sql
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';

const q = s => `'${String(s).replace(/'/g, "''")}'`;
const ident = s => `"${String(s).replace(/"/g, '""')}"`;
function lit(v) {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NULL';
  if (typeof v === 'boolean') return v ? '1' : '0';
  if (Array.isArray(v)) return `X'${Buffer.from(v).toString('hex')}'`;   // BLOB (D1 აბრუნებს ბაიტების მასივს)
  return q(v);
}
const ifNotExists = sql => sql.replace(/^CREATE\s+(UNIQUE\s+)?(TABLE|INDEX)\s+(?!IF NOT EXISTS)/i, (m, u, k) => `CREATE ${u || ''}${k} IF NOT EXISTS `);

// ცხრილები ისე, რომ ის, რასაც სხვა ცხრილი მიმართავს (REFERENCES), პირველი ჩაიწეროს
function byDeps(tables) {
  const names = new Set(tables.map(t => t.name)), done = new Set(), out = [];
  const deps = t => [...t.sql.matchAll(/REFERENCES\s+"?([A-Za-z0-9_]+)"?/gi)].map(m => m[1]).filter(n => n !== t.name && names.has(n));
  const visit = (t, path = new Set()) => {
    if (done.has(t.name) || path.has(t.name)) return;
    path.add(t.name);
    for (const d of deps(t)) visit(tables.find(x => x.name === d), path);
    done.add(t.name); out.push(t);
  };
  tables.forEach(t => visit(t));
  return out;
}

export function toSql(dump) {
  if (!dump || !String(dump.format || '').startsWith('flowtracker-backup/')) throw new Error('ეს flowtracker-ის სარეზერვო ასლი არ არის.');
  const out = ['PRAGMA defer_foreign_keys = true;'];
  const tables = byDeps(dump.schema.filter(o => o.type === 'table')), indexes = dump.schema.filter(o => o.type === 'index');
  for (const t of tables) out.push(ifNotExists(t.sql) + ';');
  for (const t of tables) {
    const rows = dump.data[t.name] || [];
    if (!rows.length) continue;
    const cols = Object.keys(rows[0]);
    for (const r of rows) out.push(`INSERT INTO ${ident(t.name)} (${cols.map(ident).join(', ')}) VALUES (${cols.map(c => lit(r[c])).join(', ')});`);
  }
  for (const i of indexes) out.push(ifNotExists(i.sql) + ';');
  return out.join('\n') + '\n';
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const file = process.argv[2];
  if (!file) { console.error('გამოყენება: node scripts/backup-to-sql.mjs <ასლი.json.gz> > restore.sql'); process.exit(1); }
  const buf = readFileSync(file);
  const text = (buf[0] === 0x1f && buf[1] === 0x8b ? gunzipSync(buf) : buf).toString('utf8');
  process.stdout.write(toSql(JSON.parse(text)));
}
