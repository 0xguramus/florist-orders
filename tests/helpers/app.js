// ტესტის „სერვერი“: Pages Functions-ის ფაილური მარშრუტიზაცია + _middleware.js, ყალბ D1/R2-ზე.
// const t = await makeApp(); const owner = await t.user('owner'); const r = await t.call(owner, 'GET', '/api/media');
import { readdirSync, statSync, copyFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { backup } from 'node:sqlite';
import { join, relative, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { FakeD1 } from './fake-d1.js';
import { FakeR2 } from './fake-r2.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'functions');
const ORIGIN = 'https://shop.test';
const SECRET = 'test-secret-test-secret-test-secret';

function walk(dir) {
  return readdirSync(dir).flatMap(n => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : /\.js$/.test(n) && !n.startsWith('_') ? [p] : [];
  });
}

let ROUTES = null;
async function routes() {
  if (ROUTES) return ROUTES;
  const files = walk(join(ROOT, 'api'));
  ROUTES = await Promise.all(files.map(async f => {
    const segs = relative(ROOT, f).replace(/\.js$/, '').split('/');
    if (segs.at(-1) === 'index') segs.pop();
    const names = [];
    const re = new RegExp('^/' + segs.map(s => {
      const m = /^\[(.+)\]$/.exec(s);
      if (m) { names.push(m[1]); return '([^/]+)'; }
      return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }).join('/') + '$');
    const dyn = segs.filter(s => s.startsWith('[')).length;
    return { re, names, dyn, mod: await import(pathToFileURL(f).href) };
  }));
  ROUTES.sort((a, b) => a.dyn - b.dyn);
  return ROUTES;
}

const METHOD = { GET: 'onRequestGet', POST: 'onRequestPost', PUT: 'onRequestPut', PATCH: 'onRequestPatch', DELETE: 'onRequestDelete', HEAD: 'onRequestHead' };

// ensureSchema ერთხელ მუშაობს პროცესზე (მოდულის მეხსიერება), ამიტომ პირველი ბაზის მზა სქემას ფაილად ვინახავთ და ყოველ ახალ აპს მისი ასლით ვიწყებთ.
let TEMPLATE = null, N = 0;
const TMP = mkdtempSync(join(tmpdir(), 'fo-test-'));

export async function makeApp(envExtra = {}) {
  let db;
  if (TEMPLATE) { const p = join(TMP, `db${++N}.sqlite`); copyFileSync(TEMPLATE, p); db = new FakeD1(p); }
  else db = new FakeD1();
  const env = { DB: db, MEDIA: new FakeR2(), SESSION_SECRET: SECRET, APP_PASSWORD: 'owner-pass-123', ...envExtra };
  const { onRequest } = await import(pathToFileURL(join(ROOT, '_middleware.js')).href);
  const { makeToken, COOKIE } = await import(pathToFileURL(join(ROOT, '_lib', 'auth.js')).href);
  const { ensureSchema } = await import(pathToFileURL(join(ROOT, '_lib', 'db.js')).href);
  const rs = await routes();
  const pending = [];

  async function raw(request) {
    const url = new URL(request.url);
    const ctx = {
      request, env, data: {}, params: {},
      waitUntil: p => { pending.push(Promise.resolve(p).catch(() => {})); },
      next: async () => {
        const r = rs.find(x => x.re.test(url.pathname));
        if (!r) return new Response('not found', { status: 404 });
        const m = r.re.exec(url.pathname);
        r.names.forEach((n, i) => { ctx.params[n] = decodeURIComponent(m[i + 1]); });
        const fn = r.mod[METHOD[request.method]] || r.mod.onRequest;
        if (!fn) return new Response('method not allowed', { status: 405 });
        return fn(ctx);
      },
    };
    return onRequest(ctx);
  }

  await ensureSchema(env);
  if (!TEMPLATE) { TEMPLATE = join(TMP, 'template.sqlite'); await backup(db.sql, TEMPLATE); }
  const t = {
    env, db: env.DB, r2: env.MEDIA,
    // მომხმარებლის შექმნა პირდაპირ ბაზაში; აბრუნებს { id, role, cookie }
    async user(role = 'florist', { name } = {}) {
      let u;
      if (role === 'owner') u = await env.DB.prepare(`SELECT id, session_ver FROM users WHERE role = 'owner' LIMIT 1`).first();
      else {
        const login = `${role}${Math.random().toString(36).slice(2, 8)}`;
        u = await env.DB.prepare(`INSERT INTO users (name, login, pw_hash, role) VALUES (?, ?, 'x', ?) RETURNING id, session_ver`).bind(name || login, login, role).first();
      }
      return { id: u.id, role, cookie: `${COOKIE}=${await makeToken(SECRET, u.id, u.session_ver)}` };
    },
    // who=null → სესიის გარეშე
    async call(who, method, path, { body, headers = {}, json: asJson = true } = {}) {
      const h = { origin: ORIGIN, ...headers };
      if (who) h.cookie = who.cookie;
      let b = body;
      if (body !== undefined && !(body instanceof Uint8Array) && !(body instanceof ArrayBuffer) && typeof body !== 'string') { b = JSON.stringify(body); h['content-type'] ??= 'application/json'; }
      const res = await raw(new Request(ORIGIN + path, { method, headers: h, body: b }));
      await t.settle();   // ფონური სამუშაო (შეტყობინებები) დასრულდეს, რომ ტესტმა შედეგი ნახოს
      const out = { status: res.status, headers: res.headers, res };
      const type = res.headers.get('content-type') || '';
      if (asJson && type.includes('application/json')) out.body = await res.json();
      return out;
    },
    raw,
    settle: async () => { while (pending.length) await pending.shift(); },
  };
  return t;
}

// პატარა ფოტოს ატვირთვა გალერეაში (POST /api/media) — აბრუნებს item-ს
export const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, 0xff, 0xd9]);
