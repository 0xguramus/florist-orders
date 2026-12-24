// ტელეფონის შეტყობინებები: დაშიფვრა (RFC 8291-ის მაგალითით), ხელმოწერა, ვის მისდის, როდის წყდება. ნამდვილ push სერვისს ტესტი არ მიმართავს.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp } from './helpers/app.js';
import { encrypt, b64url, unb64, parseSub } from '../functions/_lib/push.js';

const EC = { name: 'ECDH', namedCurve: 'P-256' };
const enc = new TextEncoder();
const jwk = (d, pub) => { const p = unb64(pub); return { kty: 'EC', crv: 'P-256', ...(d ? { d } : {}), x: b64url(p.slice(1, 33)), y: b64url(p.slice(33)) }; };

test('encryption matches the example in RFC 8291', async () => {
  const pub = 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8';
  const keys = { privateKey: await crypto.subtle.importKey('jwk', jwk('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw', pub), EC, false, ['deriveBits']), publicKey: await crypto.subtle.importKey('jwk', jwk(null, pub), EC, true, []) };
  const out = await encrypt('When I grow up, I want to be a watermelon',
    { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' }, { keys, salt: unb64('DGv6ra1nlYgDCS1FRnbzlw') });
  assert.equal(b64url(out), 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
});

// ტელეფონის მხარე: გასაღებები, გამოწერა და მიღებული ტექსტის გაშიფვრა
async function phone(host = 'web.push.apple.com') {
  const kp = await crypto.subtle.generateKey(EC, true, ['deriveBits']), pub = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey)), auth = crypto.getRandomValues(new Uint8Array(16));
  const hk = async (salt, ikm, info, n) => new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']), n * 8));
  return {
    sub: { endpoint: `https://${host}/${crypto.randomUUID()}`, keys: { p256dh: b64url(pub), auth: b64url(auth) } },
    async open(buf) {
      const b = new Uint8Array(buf), salt = b.slice(0, 16), as = b.slice(21, 86);
      const sh = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: await crypto.subtle.importKey('raw', as, EC, false, []) }, kp.privateKey, 256));
      const ikm = await hk(auth, sh, new Uint8Array([...enc.encode('WebPush: info\0'), ...pub, ...as]), 32);
      const key = await crypto.subtle.importKey('raw', await hk(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16), 'AES-GCM', false, ['decrypt']);
      const pt = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: await hk(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12) }, key, b.slice(86)));
      assert.equal(pt.at(-1), 2);
      return JSON.parse(new TextDecoder().decode(pt.slice(0, -1)));
    },
  };
}
let sent, reply; const real = globalThis.fetch;
beforeEach(() => { sent = []; reply = () => new Response('', { status: 201 }); globalThis.fetch = async (url, o) => { sent.push({ url: String(url), ...o }); return reply(String(url)); }; });
afterEach(() => { globalThis.fetch = real; });
async function setup() {
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const t = await makeApp({ VAPID_KEY: JSON.stringify(await crypto.subtle.exportKey('jwk', kp.privateKey)) });
  const owner = await t.user('owner'), florist = await t.user('florist', { name: 'ნინო' }), fid = (await t.db.prepare('SELECT id FROM flowers LIMIT 1').first()).id;
  return { t, kp, owner, florist, sell: async who => { const r = await t.call(who, 'POST', '/api/orders', { body: { date: '2026-12-12', price: 85, status: 'delivered', items: [{ flowerId: fid, qty: 3 }] } }); assert.equal(r.status, 201); await t.settle(); } };
}
const on = async (t, who, p) => { const r = await t.call(who, 'POST', '/api/push', { body: p.sub }); await t.settle(); return r; };

test('turning it on sends one confirmation to that device; a sale then reaches the owner, signed and readable only by the phone', async () => {
  const { t, kp, owner, florist, sell } = await setup();
  const key = (await t.call(owner, 'GET', '/api/push')).body.key, a = await phone(), b = await phone('fcm.googleapis.com');
  assert.equal(key, b64url(await crypto.subtle.exportKey('raw', kp.publicKey)));
  assert.equal((await on(t, owner, a)).status, 201);
  assert.equal((await a.open(sent[0].body)).notification.title, 'შეტყობინებები ჩართულია');
  await on(t, florist, b); assert.equal(sent.length, 2);
  assert.equal((await on(t, owner, a)).status, 200);          // ყოველ გახსნაზე მეორდება, ხელახლა არ ატყობინებს
  assert.equal(sent.length, 2); sent = [];
  await sell(florist);
  assert.equal(sent.length, 1);                                // მხოლოდ მფლობელს, თვითონ გამყიდველს — არა
  const m = sent[0], msg = await a.open(m.body), h = m.headers;
  assert.equal(m.url, a.sub.endpoint);
  assert.equal(msg.web_push, 8030);
  assert.equal(msg.notification.title, 'ახალი გაყიდვა');
  assert.match(msg.notification.body, /^ნინო: 3 × .+ · 85 ₾$/);
  assert.equal(msg.notification.app_badge, '1');
  assert.match(msg.notification.navigate, /^https:\/\/shop\.test\/\?n=order%3A\d+&nid=\d+$/);
  assert.ok(!new TextDecoder().decode(m.body).includes('web_push'));
  assert.deepEqual([h.TTL, h.Urgency, h['Content-Encoding']], ['86400', 'high', 'aes128gcm']);
  const [, tok, k] = /^vapid t=([^,]+), k=(.+)$/.exec(h.Authorization), [hd, pl, sig] = tok.split('.');
  assert.equal(k, key);
  assert.ok(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, kp.publicKey, unb64(sig), enc.encode(`${hd}.${pl}`)));
  const claims = JSON.parse(new TextDecoder().decode(unb64(pl)));
  assert.equal(claims.aud, 'https://web.push.apple.com'); assert.equal(claims.sub, 'https://shop.test');
  assert.ok(claims.exp - Date.now() / 1000 < 86400);
});

test('chat on the phone reads like a message: the sender on top, only the text below; a sale chat also names the sale; the bell is unchanged', async () => {
  const { t, owner, florist } = await setup(), a = await phone(), fid = (await t.db.prepare('SELECT id FROM flowers LIMIT 1').first()).id;
  const order = async number => (await t.call(owner, 'POST', '/api/orders', { body: { date: '2026-12-24', number, price: 85, status: 'delivered', items: [{ flowerId: fid, qty: 3 }] } })).body.order.id;
  const n12 = await order(12), none = await order(null);
  await on(t, owner, a);
  const say = async b => { sent = []; const r = await t.call(florist, 'POST', '/api/chat/messages', { body: b }); assert.equal(r.status, 201); await t.settle(); assert.equal(sent.length, 1); const { title, body } = (await a.open(sent[0].body)).notification; const n = (await t.call(owner, 'GET', '/api/notifications')).body.items[0]; return { push: [title, body], bell: [n.title, n.body, n.actor] }; };
  assert.deepEqual(await say({ ch: 'all', body: 'ვარდები მოვიდა' }), { push: ['ნინო', 'ვარდები მოვიდა'], bell: ['ჩატი: მთელი გუნდი', 'ვარდები მოვიდა', 'ნინო'] });
  assert.deepEqual(await say({ ch: 'all', body: '@Boss ნახე', mentionIds: [owner.id] }), { push: ['ნინო', '@Boss ნახე'], bell: ['მოგიხსენიეს: მთელი გუნდი', '@Boss ნახე', 'ნინო'] });
  assert.deepEqual((await say({ ch: 'all', body: '', withPhotos: true })).push, ['ნინო', '📷 ფოტო']);
  assert.deepEqual(await say({ ch: `order:${n12}`, body: 'ლენტი თეთრი' }), { push: ['ნინო · გაყიდვა №12', 'ლენტი თეთრი'], bell: ['ჩატი: გაყიდვა №12', 'ლენტი თეთრი', 'ნინო'] });
  assert.deepEqual((await say({ ch: `order:${none}`, body: 'მზადაა' })).push, ['ნინო · გაყიდვა, 24 დეკ', 'მზადაა']);
});

test('it stops after turning off, a password change, deactivation, or when the phone is gone; another person on the same phone takes it over', async () => {
  const { t, owner, florist, sell } = await setup(), a = await phone(), count = () => t.db.prepare('SELECT COUNT(*) n FROM push_subs').first('n');
  await on(t, owner, a);
  await t.call(florist, 'DELETE', '/api/push', { body: { endpoint: a.sub.endpoint } }); assert.equal(await count(), 1);   // სხვისას ვერ გამორთავს
  await t.db.prepare('UPDATE users SET session_ver = session_ver + 1 WHERE id = ?').bind(owner.id).run();
  sent = []; await sell(florist); assert.equal(sent.length, 0);
  await t.db.prepare('UPDATE users SET session_ver = session_ver - 1 WHERE id = ?').bind(owner.id).run();
  reply = () => new Response('', { status: 410 }); await sell(florist); assert.equal(await count(), 0);
  reply = () => new Response('', { status: 201 });
  await on(t, owner, a); await on(t, florist, a); assert.equal(await count(), 1);
  sent = []; await sell(florist); assert.equal(sent.length, 0); await sell(owner); assert.equal(sent.length, 1);
  await t.call(florist, 'DELETE', '/api/push', { body: { endpoint: a.sub.endpoint } }); assert.equal(await count(), 0);
});

test('a push service that fails never breaks saving; the bell still gets it', async () => {
  const { t, owner, florist, sell } = await setup();
  await on(t, owner, await phone());
  reply = () => { throw new Error('down'); }; await sell(florist);
  reply = () => new Response('no', { status: 500 }); await sell(florist);
  assert.equal((await t.call(owner, 'GET', '/api/notifications')).body.unread, 2);
  assert.equal(await t.db.prepare('SELECT COUNT(*) n FROM push_subs').first('n'), 1);
});

test('only real push services are accepted; without the key it is simply off; subscriptions stay out of backups', async () => {
  const { t, owner } = await setup(), p = (await phone()).sub;
  for (const endpoint of ['http://web.push.apple.com/x', 'https://example.com/x', 'https://web.push.apple.com.evil.test/x', 'https://evilpush.apple.com/x', 'https://web.push.apple.com:8443/x', 'https://a:b@web.push.apple.com/x', 'x']) assert.equal(parseSub({ ...p, endpoint }), null, endpoint);
  assert.equal((await t.call(owner, 'POST', '/api/push', { body: { ...p, keys: { p256dh: 'AA', auth: 'AA' } } })).status, 400);
  assert.equal((await t.call(null, 'POST', '/api/push', { body: p })).status, 401);
  await on(t, owner, { sub: p });
  const { dumpDb } = await import('../functions/_lib/backup.js');
  assert.ok(!('push_subs' in (await dumpDb(t.db)).data));
  const off = await makeApp(), o2 = await off.user('owner');
  assert.equal((await off.call(o2, 'GET', '/api/push')).body.key, null);
  assert.equal((await off.call(o2, 'POST', '/api/push', { body: p })).status, 503);
});
