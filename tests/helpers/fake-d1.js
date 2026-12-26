// D1-ის მსგავსი ადაპტერი Node-ის ჩაშენებულ node:sqlite-ზე (ტესტებისთვის; პაკეტები არ სჭირდება).
// მხარდაჭერილია: prepare().bind().first(col?) / all() / run() / raw(), db.batch([...]) ტრანზაქციით, db.exec().
import { DatabaseSync } from 'node:sqlite';

const norm = v => {
  if (v === undefined) throw new TypeError('D1_TYPE_ERROR: undefined is not a supported bind value');
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v instanceof ArrayBuffer) return new Uint8Array(v);
  return v;
};

class Stmt {
  constructor(db, sql, binds = []) { this.db = db; this.sql = sql; this.binds = binds; }
  bind(...v) { return new Stmt(this.db, this.sql, v.map(norm)); }
  _exec() {
    const s = this.db.sql.prepare(this.sql);
    if (s.columns().length) {   // SELECT ან RETURNING
      const rows = s.all(...this.binds).map(r => ({ ...r }));
      const ch = this.db.sql.prepare('SELECT changes() c, last_insert_rowid() id').get();
      const write = !/^\s*(SELECT|WITH|PRAGMA)\b/i.test(this.sql);
      return { results: rows, meta: { changes: write ? Number(ch.c) : 0, last_row_id: Number(ch.id) } };
    }
    const r = s.run(...this.binds);
    return { results: [], meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
  }
  async first(col) {
    const r = this._exec().results[0];
    if (!r) return null;
    return col === undefined ? r : (col in r ? r[col] : (() => { throw new Error(`D1_COLUMN_NOTFOUND: ${col}`); })());
  }
  async all() { return { success: true, ...this._exec() }; }
  async run() { return { success: true, ...this._exec() }; }
  async raw() { return this._exec().results.map(r => Object.values(r)); }
}

export class FakeD1 {
  constructor(path = ':memory:') { this.sql = new DatabaseSync(path); this.sql.exec('PRAGMA foreign_keys = ON'); }
  // ნამდვილი D1 ერთ UNION-ში მაქსიმუმ 5 SELECT-ს იღებს („too many terms in compound SELECT“); node:sqlite 500-ს უშვებს და შეცდომას დამალავდა
  prepare(q) { if ((q.match(/\bUNION\b/gi) || []).length > 4) throw new Error('D1_ERROR: too many terms in compound SELECT: SQLITE_ERROR'); return new Stmt(this, q); }
  async batch(stmts) {
    this.sql.exec('BEGIN');
    try { const out = stmts.map(s => ({ success: true, ...s._exec() })); this.sql.exec('COMMIT'); return out; }
    catch (e) { this.sql.exec('ROLLBACK'); throw e; }
  }
  async exec(q) { this.sql.exec(q); return { count: 1 }; }
}
