// გუნდის ჩატი: ვის რა ჩანს, წაუკითხავები, მოხსენიებები, ფოტოები და წაშლა.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, JPEG } from './helpers/app.js';

const send = (t, who, ch, body, extra = {}) => t.call(who, 'POST', '/api/chat/messages', { body: { ch, body, ...extra } });
const list = (t, who) => t.call(who, 'GET', '/api/chat').then(r => r.body);
const upPhoto = (t, who, id) => t.call(who, 'POST', `/api/chat/messages/${id}/photos?name=a.jpg&type=image%2Fjpeg&w=10&h=10`, { body: JPEG, headers: { 'content-type': 'image/jpeg' } });
const order = (t, status = 'new', extra = {}) => t.db.prepare(`INSERT INTO orders (date, status, shop, assignee_id) VALUES (date('now'), ?, ?, ?) RETURNING id`).bind(status, extra.shop ?? 'mono', extra.assignee ?? null).first('id');

async function setup() {
  const t = await makeApp();
  const owner = await t.user('owner');
  const mono = await t.user('florist', { shop: 'mono', name: 'ნინო' });
  const friends = await t.user('florist', { shop: 'friends', name: 'ანა' });
  const courier = await t.user('courier', { shop: 'both', name: 'გიო' });
  return { t, owner, mono, friends, courier };
}

test('shop channels are visible only to that shop, owner and "both"', async () => {
  const { t, owner, mono, friends, courier } = await setup();
  assert.equal((await send(t, mono, 'mono', 'გამარჯობა')).status, 201);
  assert.equal((await send(t, friends, 'mono', 'x')).status, 403);
  assert.equal((await t.call(friends, 'GET', '/api/chat/messages?ch=mono')).status, 403);
  assert.equal((await t.call(owner, 'GET', '/api/chat/messages?ch=mono')).body.messages.length, 1);
  assert.equal((await t.call(courier, 'GET', '/api/chat/messages?ch=mono')).status, 200); // shop both
  assert.deepEqual((await list(t, friends)).channels.map(c => c.ch), ['all', 'friends']);
  assert.deepEqual((await list(t, owner)).channels.map(c => c.ch), ['all', 'mono', 'friends']);
  assert.equal((await t.call(mono, 'GET', '/api/chat/messages?ch=bogus')).status, 400);
});

test('courier sees an order thread only while the order is ready or shipped', async () => {
  const { t, mono, courier } = await setup();
  const id = await order(t, 'new');
  assert.equal((await send(t, mono, `order:${id}`, 'ვარდები ცოტაა')).status, 201);
  assert.equal((await t.call(courier, 'GET', `/api/chat/messages?ch=order:${id}`)).status, 403);
  assert.equal((await list(t, courier)).threads.length, 0);
  await t.db.prepare(`UPDATE orders SET status = 'ready' WHERE id = ?`).bind(id).run();
  const r = await t.call(courier, 'GET', `/api/chat/messages?ch=order:${id}`);
  assert.equal(r.status, 200);
  assert.equal(r.body.order.id, id);
  assert.equal((await send(t, courier, `order:${id}`, 'მივდივარ')).status, 201);
  assert.equal((await t.call(mono, 'GET', '/api/chat/messages?ch=order:999999')).status, 404);
});

test('unread counts, read marker and order-thread involvement', async () => {
  const { t, owner, mono, friends } = await setup();
  await send(t, owner, 'all', 'დილა მშვიდობისა');
  await send(t, owner, 'all', 'დღეს 5 შეკვეთაა');
  let l = await list(t, mono);
  assert.equal(l.channels.find(c => c.ch === 'all').unread, 2);
  assert.equal(l.unread, 2);
  assert.equal((await list(t, owner)).unread, 0); // საკუთარი არ ითვლება
  const msgs = (await t.call(mono, 'GET', '/api/chat/messages?ch=all')).body.messages;
  assert.equal((await t.call(mono, 'POST', '/api/chat/read', { body: { ch: 'all', lastId: msgs.at(-1).id } })).status, 200);
  // ძველი მნიშვნელობა უკან ვერ აბრუნებს
  await t.call(mono, 'POST', '/api/chat/read', { body: { ch: 'all', lastId: 0 } });
  assert.equal((await list(t, mono)).unread, 0);

  // შეკვეთის საუბარი: friends-ის ფლორისტი არ არის ჩართული → წაუკითხავი არ ემატება; შემსრულებელს ემატება
  const id = await order(t, 'new', { assignee: mono.id });
  await send(t, owner, `order:${id}`, 'ბარათი არ დაგავიწყდეთ');
  l = await list(t, mono);
  const th = l.threads.find(x => x.orderId === id);
  assert.equal(th.involved, true);
  assert.equal(th.unread, 1);
  const lf = await list(t, friends);
  assert.equal(lf.threads.find(x => x.orderId === id).unread, 0);
  assert.equal(lf.unread, 2); // მხოლოდ „მთელი გუნდის“ ორი; შეკვეთის საუბარი არ ემატება
  // დაწერა ჩართავს
  await send(t, friends, `order:${id}`, 'მე დავეხმარები');
  await send(t, owner, `order:${id}`, 'მადლობა');
  assert.equal((await list(t, friends)).threads.find(x => x.orderId === id).unread, 1);
});

test('mentions count and are limited to people who see the channel', async () => {
  const { t, owner, mono, friends } = await setup();
  const r = await send(t, owner, 'mono', 'ნინო, ნახე ეს', { mentionIds: [mono.id, friends.id, owner.id, 'x'] });
  assert.equal(r.status, 201);
  assert.deepEqual(r.body.message.mentions, [mono.id]); // friends-ს mono არ ჩანს, საკუთარი თავი არ ითვლება
  const l = await list(t, mono);
  assert.equal(l.mentions, 1);
  // მოხსენიება შეკვეთის საუბარში ჩართავს
  const id = await order(t, 'new');
  await send(t, owner, `order:${id}`, 'ანა, შეხედე', { mentionIds: [friends.id] });
  const th = (await list(t, friends)).threads.find(x => x.orderId === id);
  assert.equal(th.involved, true);
  assert.equal(th.unread, 1);
  assert.equal(th.mentions, 1);
});

test('edit and delete rules; deleted message loses text, photos and mentions', async () => {
  const { t, owner, mono } = await setup();
  const other = await t.user('florist', { shop: 'mono' });
  const m = (await send(t, mono, 'all', 'შეცდომით', { mentionIds: [other.id] })).body.message;
  assert.equal((await t.call(other, 'PATCH', `/api/chat/messages/${m.id}`, { body: { body: 'x' } })).status, 403);
  const e = await t.call(mono, 'PATCH', `/api/chat/messages/${m.id}`, { body: { body: 'გასწორებული' } });
  assert.equal(e.status, 200);
  assert.equal(e.body.message.body, 'გასწორებული');
  assert.ok(e.body.message.editedAt);
  assert.equal((await t.call(mono, 'PATCH', `/api/chat/messages/${m.id}`, { body: { body: '  ' } })).status, 400);
  assert.equal((await upPhoto(t, mono, m.id)).status, 201);
  assert.equal(t.r2.keys('m/').length, 1);
  assert.equal((await t.call(other, 'DELETE', `/api/chat/messages/${m.id}`)).status, 403);
  assert.equal((await t.call(owner, 'DELETE', `/api/chat/messages/${m.id}`)).status, 200);
  assert.equal(t.r2.keys('m/').length, 0);
  const got = (await t.call(mono, 'GET', '/api/chat/messages?ch=all')).body.messages[0];
  assert.equal(got.deleted, true);
  assert.equal(got.body, '');
  assert.equal(await t.db.prepare('SELECT COUNT(*) n FROM chat_mentions').first('n'), 0);
  assert.equal((await t.call(mono, 'PATCH', `/api/chat/messages/${m.id}`, { body: { body: 'კვლავ' } })).status, 404);
});

test('photos: author only, max four, hidden from gallery, served only to those who see the channel', async () => {
  const { t, mono, friends } = await setup();
  const m = (await send(t, mono, 'mono', '', { withPhotos: true })).body.message;
  assert.equal((await send(t, mono, 'mono', '')).status, 400); // ცარიელი ფოტოს გარეშე
  assert.equal((await upPhoto(t, friends, m.id)).status, 403);
  const ids = [];
  for (let i = 0; i < 4; i++) { const r = await upPhoto(t, mono, m.id); assert.equal(r.status, 201); ids.push(r.body.photo.id); }
  assert.equal((await upPhoto(t, mono, m.id)).status, 400);
  assert.equal((await t.call(mono, 'GET', `/api/chat/messages/${m.id}/photos/${ids[0]}`, { json: false })).status, 200);
  assert.equal((await t.call(friends, 'GET', `/api/chat/messages/${m.id}/photos/${ids[0]}`, { json: false })).status, 403);
  assert.equal((await t.call(mono, 'GET', `/api/media/${ids[0]}/file`, { json: false })).status, 404);
  assert.equal((await t.call(mono, 'GET', '/api/media')).body.items.length, 0);
  const msg = (await t.call(mono, 'GET', '/api/chat/messages?ch=mono')).body.messages[0];
  assert.equal(msg.photos.length, 4);
});

test('polling with after/since returns new and changed messages', async () => {
  const { t, owner, mono } = await setup();
  const a = (await send(t, owner, 'all', 'პირველი')).body.message;
  const first = (await t.call(mono, 'GET', '/api/chat/messages?ch=all')).body;
  const since = first.now;
  await new Promise(r => setTimeout(r, 1100));
  await t.call(owner, 'PATCH', `/api/chat/messages/${a.id}`, { body: { body: 'პირველი (შესწორდა)' } });
  const b = (await send(t, owner, 'all', 'მეორე')).body.message;
  const r = (await t.call(mono, 'GET', `/api/chat/messages?ch=all&after=${a.id}&since=${encodeURIComponent(since)}`)).body;
  assert.deepEqual(r.messages.map(m => m.id), [a.id, b.id]);
  assert.equal(r.messages[0].body, 'პირველი (შესწორდა)');
});

test('deleting an order removes its thread and photos; chat authors cannot be deleted', async () => {
  const { t, owner, mono } = await setup();
  const id = await order(t, 'new');
  const m = (await send(t, mono, `order:${id}`, 'ფოტო', { withPhotos: true })).body.message;
  assert.equal((await upPhoto(t, mono, m.id)).status, 201);
  assert.equal((await t.call(owner, 'DELETE', `/api/orders/${id}`)).status, 200);
  assert.equal(await t.db.prepare(`SELECT COUNT(*) n FROM chat_messages WHERE channel = ?`).bind(`order:${id}`).first('n'), 0);
  assert.equal(t.r2.keys('m/').length, 0);
  await send(t, mono, 'all', 'გამარჯობა');
  assert.equal((await t.call(owner, 'DELETE', `/api/users/${mono.id}`)).status, 409);
});
