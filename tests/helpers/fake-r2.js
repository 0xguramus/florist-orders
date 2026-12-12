// R2-ის მსგავსი მეხსიერების საცავი ტესტებისთვის: put / get (range) / head / delete / list.
const toBytes = async v => {
  if (v == null) return new Uint8Array();
  if (typeof v === 'string') return new TextEncoder().encode(v);
  if (v instanceof Uint8Array) return v;
  if (v instanceof ArrayBuffer) return new Uint8Array(v);
  if (typeof v.getReader === 'function') return new Uint8Array(await new Response(v).arrayBuffer());
  if (v instanceof Blob) return new Uint8Array(await v.arrayBuffer());
  throw new TypeError('unsupported body');
};

const objOf = (key, o, bytes = o.bytes) => ({
  key, size: o.bytes.length, uploaded: o.uploaded, httpEtag: `"${key.length}-${o.bytes.length}"`,
  httpMetadata: o.httpMetadata || {}, customMetadata: o.customMetadata || {},
  body: new Response(bytes).body,
  arrayBuffer: async () => bytes.slice().buffer, text: async () => new TextDecoder().decode(bytes),
});

export class FakeR2 {
  constructor() { this.store = new Map(); }
  async put(key, value, opts = {}) {
    this.store.set(key, { bytes: await toBytes(value), httpMetadata: opts.httpMetadata, customMetadata: opts.customMetadata, uploaded: new Date() });
    return { key, size: this.store.get(key).bytes.length, httpEtag: `"${key.length}"` };
  }
  async get(key, opts = {}) {
    const o = this.store.get(key);
    if (!o) return null;
    const r = opts.range;
    return objOf(key, o, r ? o.bytes.slice(r.offset, r.offset + r.length) : o.bytes);
  }
  async head(key) { const o = this.store.get(key); return o ? objOf(key, o) : null; }
  async delete(keys) { for (const k of [].concat(keys)) this.store.delete(k); }
  async list({ prefix = '', limit = 1000, cursor } = {}) {
    const all = [...this.store.keys()].filter(k => k.startsWith(prefix)).sort();
    const start = cursor ? Number(cursor) : 0, page = all.slice(start, start + limit);
    const truncated = start + limit < all.length;
    return { objects: page.map(k => objOf(k, this.store.get(k))), truncated, cursor: truncated ? String(start + limit) : undefined };
  }
  keys(prefix = '') { return [...this.store.keys()].filter(k => k.startsWith(prefix)); }
}
