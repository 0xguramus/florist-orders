// გუნდის ჩატი: ვის რა ჩანს, წაუკითხავები, მოხსენიებები, ფოტოები და წაშლა.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, JPEG } from './helpers/app.js';

const send = (t, who, ch, body, extra = {}) => t.call(who, 'POST', '/api/chat/messages', { body: { ch, body, ...extra } });
const list = (t, who) => t.call(who, 'GET', '/api/chat').then(r => r.body);
const upPhoto = (t, who, id) => t.call(who, 'POST', `/api/chat/messages/${id}/photos?name=a.jpg&type=image%2Fjpeg&w=10&h=10`, { body: JPEG, headers: { 'content-type': 'image/jpeg' } });
const order = (t, status = 'new', extra = {}) => t.db.prepare(`INSERT INTO orders (date, status, assignee_id) VALUES (date('now'), ?, ?) RETURNING id`).bind(status, extra.assignee ?? null).first('id');

async function setup() {
  const t = await makeApp();
  const owner = await t.user('owner');
  const nino = await t.user('florist', { name: 'ნინო' });
  const ana = await t.user('florist', { name: 'ანა' });
  return { t, owner, nino, ana };
}

test('one team channel and a thread per sale, open to everyone; retired shop channels are gone', async () => {
  const { t, owner, nino, ana } = await setup();
  assert.equal((await send(t, nino, 'all', 'გამარჯობა')).status, 201);
  for (const who of [owner, nino, ana]) assert.deepEqual((await list(t, who)).channels.map(c => c.ch), ['all']);
  for (const ch of ['mono', 'friends', 'bogus']) assert.equal((await send(t, owner, ch, 'x')).status, 400);
  const id = await order(t, 'new');
  assert.equal((await send(t, nino, `order:${id}`, 'ვარდები ცოტაა')).status, 201);
  const r = await t.call(ana, 'GET', `/api/chat/messages?ch=order:${id}`);
  assert.equal(r.status, 200);
  assert.equal(r.body.order.id, id);
  assert.equal((await t.call(nino, 'GET', '/api/chat/messages?ch=order:999999')).status, 404);
});

test('unread counts, read marker and order-thread involvement', async () => {
  const { t, owner, nino, ana } = await setup();
  await send(t, owner, 'all', 'დილა მშვიდობისა');
  await send(t, owner, 'all', 'დღეს 5 შეკვეთაა');
  let l = await list(t, nino);
  assert.equal(l.channels.find(c => c.ch === 'all').unread, 2);
  assert.equal(l.unread, 2);
  assert.equal((await list(t, owner)).unread, 0); // საკუთარი არ ითვლება
  const msgs = (await t.call(nino, 'GET', '/api/chat/messages?ch=all')).body.messages;
  assert.equal((await t.call(nino, 'POST', '/api/chat/read', { body: { ch: 'all', lastId: msgs.at(-1).id } })).status, 200);
  // ძველი მნიშვნელობა უკან ვერ აბრუნებს
  await t.call(nino, 'POST', '/api/chat/read', { body: { ch: 'all', lastId: 0 } });
  assert.equal((await list(t, nino)).unread, 0);

  // გაყიდვის საუბარი: შეტყობინება ყველასთან მიდის, ამიტომ წაუკითხავიც ყველას ეთვლება
  const id = await order(t, 'new', { assignee: nino.id });
  await send(t, owner, `order:${id}`, 'ბარათი არ დაგავიწყდეთ');
  l = await list(t, nino);
  const th = l.threads.find(x => x.orderId === id);
  assert.equal(th.involved, true);
  assert.equal(th.unread, 1);
  const lf = await list(t, ana);
  assert.equal(lf.threads.find(x => x.orderId === id).involved, false);
  assert.equal(lf.threads.find(x => x.orderId === id).unread, 1);
  assert.equal(lf.unread, 3);
  // დაწერა ჩართავს
  await send(t, ana, `order:${id}`, 'მე დავეხმარები');
  await send(t, owner, `order:${id}`, 'მადლობა');
  assert.equal((await list(t, ana)).threads.find(x => x.orderId === id).unread, 1);
});

test('mentions count; the author and unknown ids are left out', async () => {
  const { t, owner, nino, ana } = await setup();
  const r = await send(t, owner, 'all', 'ნინო, ნახე ეს', { mentionIds: [nino.id, ana.id, owner.id, 'x'] });
  assert.equal(r.status, 201);
  assert.deepEqual(r.body.message.mentions, [nino.id, ana.id]); // საკუთარი თავი არ ითვლება
  const l = await list(t, nino);
  assert.equal(l.mentions, 1);
  // მოხსენიება შეკვეთის საუბარში ჩართავს
  const id = await order(t, 'new');
  await send(t, owner, `order:${id}`, 'ანა, შეხედე', { mentionIds: [ana.id] });
  const th = (await list(t, ana)).threads.find(x => x.orderId === id);
  assert.equal(th.involved, true);
  assert.equal(th.unread, 1);
  assert.equal(th.mentions, 1);
});

test('edit and delete rules; deleted message loses text, photos and mentions', async () => {
  const { t, owner, nino } = await setup();
  const other = await t.user('florist');
  const m = (await send(t, nino, 'all', 'შეცდომით', { mentionIds: [other.id] })).body.message;
  assert.equal((await t.call(other, 'PATCH', `/api/chat/messages/${m.id}`, { body: { body: 'x' } })).status, 403);
  const e = await t.call(nino, 'PATCH', `/api/chat/messages/${m.id}`, { body: { body: 'გასწორებული' } });
  assert.equal(e.status, 200);
  assert.equal(e.body.message.body, 'გასწორებული');
  assert.ok(e.body.message.editedAt);
  assert.equal((await t.call(nino, 'PATCH', `/api/chat/messages/${m.id}`, { body: { body: '  ' } })).status, 400);
  assert.equal((await upPhoto(t, nino, m.id)).status, 201);
  assert.equal(t.r2.keys('m/').length, 1);
  assert.equal((await t.call(other, 'DELETE', `/api/chat/messages/${m.id}`)).status, 403);
  assert.equal((await t.call(owner, 'DELETE', `/api/chat/messages/${m.id}`)).status, 200);
  assert.equal(t.r2.keys('m/').length, 0);
  const got = (await t.call(nino, 'GET', '/api/chat/messages?ch=all')).body.messages[0];
  assert.equal(got.deleted, true);
  assert.equal(got.body, '');
  assert.equal(await t.db.prepare('SELECT COUNT(*) n FROM chat_mentions').first('n'), 0);
  assert.equal((await t.call(nino, 'PATCH', `/api/chat/messages/${m.id}`, { body: { body: 'კვლავ' } })).status, 404);
});

test('photos: author only, max four, hidden from gallery', async () => {
  const { t, nino, ana } = await setup();
  const m = (await send(t, nino, 'all', '', { withPhotos: true })).body.message;
  assert.equal((await send(t, nino, 'all', '')).status, 400); // ცარიელი ფოტოს გარეშე
  assert.equal((await upPhoto(t, ana, m.id)).status, 403);
  const ids = [];
  for (let i = 0; i < 4; i++) { const r = await upPhoto(t, nino, m.id); assert.equal(r.status, 201); ids.push(r.body.photo.id); }
  assert.equal((await upPhoto(t, nino, m.id)).status, 400);
  assert.equal((await t.call(nino, 'GET', `/api/chat/messages/${m.id}/photos/${ids[0]}`, { json: false })).status, 200);
  assert.equal((await t.call(nino, 'GET', `/api/media/${ids[0]}/file`, { json: false })).status, 404);
  assert.equal((await t.call(nino, 'GET', '/api/media')).body.items.length, 0);
  const msg = (await t.call(nino, 'GET', '/api/chat/messages?ch=all')).body.messages[0];
  assert.equal(msg.photos.length, 4);
});

test('polling with after/since returns new and changed messages', async () => {
  const { t, owner, nino } = await setup();
  const a = (await send(t, owner, 'all', 'პირველი')).body.message;
  const first = (await t.call(nino, 'GET', '/api/chat/messages?ch=all')).body;
  const since = first.now;
  await new Promise(r => setTimeout(r, 1100));
  await t.call(owner, 'PATCH', `/api/chat/messages/${a.id}`, { body: { body: 'პირველი (შესწორდა)' } });
  const b = (await send(t, owner, 'all', 'მეორე')).body.message;
  const r = (await t.call(nino, 'GET', `/api/chat/messages?ch=all&after=${a.id}&since=${encodeURIComponent(since)}`)).body;
  assert.deepEqual(r.messages.map(m => m.id), [a.id, b.id]);
  assert.equal(r.messages[0].body, 'პირველი (შესწორდა)');
});

test('deleting an order removes its thread and photos; chat authors cannot be deleted', async () => {
  const { t, owner, nino } = await setup();
  const id = await order(t, 'new');
  const m = (await send(t, nino, `order:${id}`, 'ფოტო', { withPhotos: true })).body.message;
  assert.equal((await upPhoto(t, nino, m.id)).status, 201);
  assert.equal((await t.call(owner, 'DELETE', `/api/orders/${id}`)).status, 200);
  assert.equal(await t.db.prepare(`SELECT COUNT(*) n FROM chat_messages WHERE channel = ?`).bind(`order:${id}`).first('n'), 0);
  assert.equal(t.r2.keys('m/').length, 0);
  await send(t, nino, 'all', 'გამარჯობა');
  assert.equal((await t.call(owner, 'DELETE', `/api/users/${nino.id}`)).status, 409);
});

test('a photo uploaded after the message was already polled still reaches the others', async () => {
  const { t, owner, nino } = await setup();
  const m = (await send(t, owner, 'all', 'ნახეთ', { withPhotos: true })).body.message;
  const get = q => t.call(nino, 'GET', `/api/chat/messages?ch=all${q}`).then(r => r.body);
  const first = await get('');
  assert.deepEqual(first.messages[0].photos, []);
  assert.equal((await upPhoto(t, owner, m.id)).status, 201);
  const next = await get(`&after=${m.id}&since=${encodeURIComponent(first.now)}`);
  assert.equal(next.messages.length, 1);
  assert.equal(next.messages[0].photos.length, 1);
  await new Promise(r => setTimeout(r, 1100));
  const later = await get(`&after=${m.id}&since=${encodeURIComponent((await get('')).now)}`);
  assert.deepEqual(later.messages, []);   // ერთხელ მოსული აღარ მეორდება
});

test('"seen": everyone gets the others\' read position, never beyond the last message, nothing for people switched off', async () => {
  const { t, owner, nino, ana } = await setup();
  const m1 = (await send(t, owner, 'all', 'ერთი')).body.message, m2 = (await send(t, owner, 'all', 'ორი')).body.message;
  const seen = async (who, ch = 'all') => (await t.call(who, 'GET', `/api/chat/messages?ch=${ch}`)).body.seen;
  const read = (who, lastId, ch = 'all') => t.call(who, 'POST', '/api/chat/read', { body: { ch, lastId } });
  assert.deepEqual(await seen(owner), []);
  await seen(nino); assert.deepEqual(await seen(owner), []);   // ჩამოტვირთვა ნახვად არ ითვლება
  await read(nino, m1.id); assert.deepEqual(await seen(owner), [{ id: nino.id, lastId: m1.id }]);
  await read(ana, 999999); assert.deepEqual((await seen(owner)).find(s => s.id === ana.id), { id: ana.id, lastId: m2.id });
  assert.ok((await seen(nino)).some(s => s.id === owner.id));   // ფლორისტიც ხედავს, ნახა თუ არა Boss-მა
  assert.ok(!(await seen(nino)).some(s => s.id === nino.id));
  const m3 = (await send(t, owner, 'all', 'სამი')).body.message;
  assert.ok((await seen(owner)).every(s => s.lastId < m3.id));
  const id = await order(t), o = (await send(t, nino, `order:${id}`, 'ლენტი?')).body.message;   // საუბრები ერთმანეთში არ ირევა
  assert.deepEqual(await seen(nino, `order:${id}`), []);
  await read(owner, o.id, `order:${id}`); assert.deepEqual(await seen(nino, `order:${id}`), [{ id: owner.id, lastId: o.id }]);
  await t.db.prepare('UPDATE users SET active = 0 WHERE id = ?').bind(ana.id).run();
  assert.ok(!(await seen(owner)).some(s => s.id === ana.id));
});

test('hearts: one per person, idempotent, polled by the others, only the author hears about it and only once', async () => {
  const { t, owner, nino, ana } = await setup();
  const m = (await send(t, nino, 'all', 'ვარდები მოვიდა')).body.message;
  const heart = (who, on, id = m.id) => t.call(who, 'PUT', `/api/chat/messages/${id}/heart`, { body: { on } });
  const bell = async who => (await t.db.prepare("SELECT title, body, actor_id, link FROM notifications WHERE user_id = ? AND kind = 'heart'").bind(who.id).all()).results;
  assert.deepEqual(m.hearts, []);
  const first = (await t.call(ana, 'GET', '/api/chat/messages?ch=all')).body;
  for (let i = 0; i < 3; i++) assert.deepEqual((await heart(owner, true)).body.hearts.map(h => h.id), [owner.id]);   // განმეორება არ ითვლება
  assert.equal((await heart(ana, true)).body.hearts.length, 2);
  const poll = (await t.call(ana, 'GET', `/api/chat/messages?ch=all&after=${m.id}&since=${encodeURIComponent(first.now)}`)).body.messages;
  assert.deepEqual(poll[0].hearts.map(h => h.name).sort(), [owner.name ?? 'Boss', 'ანა'].sort());
  assert.equal((await bell(nino)).length, 2);
  assert.equal((await bell(nino))[0].body, '„ვარდები მოვიდა“'); assert.equal((await bell(nino))[0].link, `chat:all@${m.id}`);
  assert.equal((await bell(owner)).length + (await bell(ana)).length, 0);   // მხოლოდ ავტორს
  // მოხსნა და ისევ დადება: მეორედ აღარ ეცნობება
  assert.deepEqual((await heart(ana, false)).body.hearts.map(h => h.id), [owner.id]);
  assert.deepEqual((await heart(ana, false)).body.hearts.map(h => h.id), [owner.id]);
  assert.equal((await bell(nino)).length, 1);
  await heart(ana, true); assert.equal((await bell(nino)).length, 1);
  // საკუთარი გული შეიძლება, მაგრამ შეტყობინება არ მოდის
  assert.equal((await heart(nino, true)).body.hearts.length, 3); assert.equal((await bell(nino)).length, 1);
  // რედაქტირება გულის ამბავს არ ცვლის; წაშლა ყველაფერს შლის
  await t.call(nino, 'PATCH', `/api/chat/messages/${m.id}`, { body: { body: 'სხვა ტექსტი' } });
  assert.equal((await bell(nino))[0].body, '„ვარდები მოვიდა“');
  assert.equal((await heart(owner, 'yes')).status, 400); assert.equal((await heart(owner, true, 99999)).status, 404);
  await t.call(nino, 'DELETE', `/api/chat/messages/${m.id}`);
  assert.equal((await heart(owner, true)).status, 404);
  assert.equal(await t.db.prepare('SELECT COUNT(*) n FROM chat_hearts').first('n'), 0); assert.equal((await bell(nino)).length, 0);
});
