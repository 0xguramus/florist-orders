// შეტყობინებები: ყველას ყველაფერი ეცნობება საკუთარი ქმედების გარდა; უფლების საზღვრები; წაკითხვა; წაშლისას გასუფთავება.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, JPEG } from './helpers/app.js';

async function setup() {
  const t = await makeApp();
  const owner = await t.user('owner'), florist = await t.user('florist', { name: 'ნინო' }), other = await t.user('florist', { name: 'ანა' });
  const f = await t.db.prepare('SELECT id, name FROM flowers LIMIT 1').first();
  return { t, owner, florist, other, fid: f.id, flower: f.name };
}
const sale = (fid, extra = {}) => ({ date: '2026-12-12', price: 85, status: 'delivered', items: [{ flowerId: fid, qty: 3 }], ...extra });
const mine = async (t, who) => (await t.call(who, 'GET', '/api/notifications')).body;
const last = async (t, who) => (await mine(t, who)).items[0];
const ok = r => { assert.ok(r.status < 300, `${r.status} ${JSON.stringify(r.body)}`); return r.body; };

test('sales: everyone but the actor hears about new, status, edit, paid and deleted; nothing twice, no client details', async () => {
  const { t, owner, florist, other, fid, flower } = await setup();
  const secret = { customerName: 'გიორგი', customerPhone: '599123456', address: 'რუსთაველის 1' };
  const o = ok(await t.call(florist, 'POST', '/api/orders', { body: sale(fid, { status: 'new', ...secret }) })).order;
  for (const who of [owner, other]) {
    const n = await mine(t, who);
    assert.equal(n.unread, 1);
    assert.deepEqual([n.items[0].kind, n.items[0].title, n.items[0].link, n.items[0].actor], ['order_new', 'ახალი გაყიდვა', `order:${o.id}`, 'ნინო']);
    assert.match(n.items[0].body, new RegExp(`^მოსამზადებელი · 12 დეკ · 3 × ${flower} · 85 ₾$`));
  }
  assert.equal((await mine(t, florist)).unread, 0);      // საკუთარი ქმედება არ ეცნობება
  ok(await t.call(owner, 'PATCH', `/api/orders/${o.id}`, { body: { status: 'assembling' } }));   // ეკრანზე იგივე „მოსამზადებელია“
  assert.equal((await mine(t, florist)).unread, 0);
  ok(await t.call(owner, 'PATCH', `/api/orders/${o.id}`, { body: { status: 'delivered' } }));
  assert.deepEqual([(await last(t, florist)).kind, (await last(t, florist)).title], ['order_status', 'გაყიდვის სტატუსი: გაყიდულია']);
  ok(await t.call(other, 'PUT', `/api/orders/${o.id}`, { body: sale(fid, { ...secret, price: 90 }) }));
  assert.match((await last(t, florist)).body, /ფასი: 85 ₾ → 90 ₾$/);
  const n = (await mine(t, florist)).unread;
  ok(await t.call(other, 'PUT', `/api/orders/${o.id}`, { body: sale(fid, { ...secret, price: 90 }) }));            // არაფერი შეცვლილა
  assert.equal((await mine(t, florist)).unread, n);
  ok(await t.call(owner, 'PATCH', `/api/orders/${o.id}`, { body: { paid: true } }));
  assert.equal((await last(t, florist)).title, 'გაყიდვა: გადახდილია');
  const all = JSON.stringify((await t.db.prepare('SELECT title, body FROM notifications').all()).results);
  assert.ok(!/გიორგი|599123456|რუსთაველის/.test(all));
  ok(await t.call(owner, 'DELETE', `/api/orders/${o.id}`));
  const left = (await mine(t, florist)).items;
  assert.deepEqual(left.map(x => [x.kind, x.link]), [['order_deleted', 'view:orders']]);   // ძველი ბმულები აღარ რჩება
});

test('sales: the person it is assigned to sees a personal title, and only once', async () => {
  const { t, owner, florist, other, fid } = await setup();
  const o = ok(await t.call(florist, 'POST', '/api/orders', { body: sale(fid, { number: 901, status: 'new' }) })).order;
  ok(await t.call(owner, 'PUT', `/api/orders/${o.id}`, { body: sale(fid, { number: 901, assigneeId: florist.id }) }));
  const n = (await mine(t, florist)).items;
  assert.deepEqual(n.map(x => [x.kind, x.title]), [['order_assigned', 'გაყიდვა №901 თქვენ მოგენიჭათ']]);
  assert.equal((await last(t, other)).title, 'გაყიდვა №901: გაყიდულია');
});

test('write-offs: new, changed, deleted', async () => {
  const { t, owner, florist, fid, flower } = await setup();
  const w = { date: '2026-12-12', reason: 'dried', note: '', items: [{ flowerId: fid, qty: 4 }] };
  const id = ok(await t.call(florist, 'POST', '/api/writeoffs', { body: w })).writeoff.id;
  assert.deepEqual([(await last(t, owner)).title, (await last(t, owner)).body, (await last(t, owner)).link], ['ახალი ჩამოწერა', `4 × ${flower} · გამხმარი`, 'view:writeoff']);
  ok(await t.call(florist, 'PUT', `/api/writeoffs/${id}`, { body: w }));
  assert.equal((await mine(t, owner)).unread, 1);
  ok(await t.call(florist, 'PUT', `/api/writeoffs/${id}`, { body: { ...w, reason: 'damaged' } }));
  assert.equal((await last(t, owner)).title, 'ჩამოწერა შეიცვალა');
  ok(await t.call(florist, 'DELETE', `/api/writeoffs/${id}`));
  assert.equal((await last(t, owner)).title, 'ჩამოწერა წაიშალა');
  assert.equal((await mine(t, florist)).unread, 0);
});

test('shifts: own, for someone else, changed, deleted; repeating and copying a week send one message', async () => {
  const { t, owner, florist, other } = await setup();
  const s = { userId: florist.id, date: '2026-12-25', start: '09:00', end: '15:00', note: '' };
  let sh = ok(await t.call(florist, 'POST', '/api/shifts', { body: s })).shift;
  assert.deepEqual([(await last(t, owner)).title, (await last(t, owner)).body, (await last(t, owner)).link], ['ახალი ცვლა', 'პარასკევი, 25 დეკ, 09:00–15:00', 'shift:2026-12-25']);
  assert.equal((await mine(t, florist)).unread, 0);
  ok(await t.call(owner, 'PUT', `/api/shifts/${sh.id}`, { body: s }));                    // იგივე
  assert.equal((await mine(t, florist)).unread, 0);
  ok(await t.call(owner, 'PUT', `/api/shifts/${sh.id}`, { body: { ...s, end: '18:00' } }));
  assert.deepEqual([(await last(t, florist)).title, (await last(t, florist)).body], ['თქვენი ცვლა შეიცვალა', 'პარასკევი, 25 დეკ, 09:00–15:00 → 09:00–18:00']);
  assert.equal((await last(t, other)).title, 'ცვლა შეიცვალა: ნინო');
  ok(await t.call(florist, 'DELETE', `/api/shifts/${sh.id}`));
  assert.equal((await last(t, owner)).title, 'ცვლა წაიშალა');
  const before = (await mine(t, owner)).unread;
  ok(await t.call(florist, 'POST', '/api/shifts/repeat', { body: { ...s, from: '2026-12-28', to: '2027-01-03', weekdays: [1, 2, 3] } }));
  assert.equal((await mine(t, owner)).unread, before + 1);
  assert.deepEqual([(await last(t, owner)).title, (await last(t, owner)).body], ['3 ახალი ცვლა', '28 დეკ – 30 დეკ, 09:00–15:00']);
  ok(await t.call(owner, 'POST', '/api/shifts', { body: { ...s, userId: other.id, date: '2026-12-31' } }));
  const f0 = (await mine(t, florist)).unread;
  ok(await t.call(owner, 'POST', '/api/shifts/copy-week', { body: { from: '2026-12-28', to: '2027-01-04', preview: true } }));
  assert.equal((await mine(t, florist)).unread, f0);
  ok(await t.call(owner, 'POST', '/api/shifts/copy-week', { body: { from: '2026-12-28', to: '2027-01-04' } }));
  assert.equal((await mine(t, florist)).unread, f0 + 1);
  assert.equal((await last(t, florist)).title, 'თქვენი 3 ახალი ცვლა');
  assert.equal((await last(t, other)).title, 'თქვენი ახალი ცვლა');
});

test('tasks: new, status, edit, comment, photos merged, deleted', async () => {
  const { t, owner, florist, other } = await setup();
  const task = ok(await t.call(owner, 'POST', '/api/tasks', { body: { title: 'ვიტრინის მოწყობა', assigneeId: florist.id } })).task;
  assert.deepEqual([(await last(t, florist)).kind, (await last(t, florist)).title, (await last(t, florist)).body], ['task_assigned', 'ახალი დავალება მოგენიჭათ', 'ვიტრინის მოწყობა']);
  assert.equal((await last(t, other)).title, 'ახალი დავალება: ნინო');
  ok(await t.call(owner, 'PUT', `/api/tasks/${task.id}`, { body: { priority: 'normal' } }));
  assert.equal((await mine(t, other)).unread, 1);
  ok(await t.call(owner, 'PUT', `/api/tasks/${task.id}`, { body: { priority: 'urgent' } }));
  assert.equal((await last(t, other)).title, 'დავალება შეიცვალა');
  ok(await t.call(owner, 'POST', `/api/tasks/${task.id}/comments`, { body: { text: 'ვარდები უკანა მაცივარშია' } }));
  for (const who of [florist, other]) assert.equal((await last(t, who)).kind, 'task_comment');
  for (let i = 0; i < 3; i++) ok(await t.call(florist, 'POST', `/api/tasks/${task.id}/photos?name=a.jpg&type=image/jpeg`, { body: JPEG, headers: { 'content-type': 'image/jpeg', 'content-length': String(JPEG.length) } }));
  assert.equal((await mine(t, owner)).items.filter(x => x.kind === 'task_photo').length, 1);
  ok(await t.call(florist, 'PATCH', `/api/tasks/${task.id}`, { body: { status: 'done' } }));
  assert.equal((await last(t, owner)).title, 'თქვენი დავალება შესრულდა');
  assert.equal((await last(t, other)).title, 'დავალება შესრულდა');
  ok(await t.call(owner, 'DELETE', `/api/tasks/${task.id}`));
  assert.deepEqual((await mine(t, florist)).items.map(x => x.kind), ['task_deleted']);
});

test('chat: every message; mention gets its own title; edit, delete and reading the chat update the bell', async () => {
  const { t, owner, florist, other, fid } = await setup();
  const say = async (who, body, extra = {}) => ok(await t.call(who, 'POST', '/api/chat/messages', { body: { ch: 'all', body, ...extra } })).message;
  const m = await say(owner, '@ნინო დილით მოდი ადრე', { mentionIds: [florist.id] });
  assert.deepEqual([(await last(t, florist)).kind, (await last(t, florist)).title], ['mention', 'მოგიხსენიეს: მთელი გუნდი']);
  assert.deepEqual([(await last(t, other)).kind, (await last(t, other)).title, (await last(t, other)).link], ['chat', 'ჩატი: მთელი გუნდი', `chat:all@${m.id}`]);
  ok(await t.call(owner, 'PATCH', `/api/chat/messages/${m.id}`, { body: { body: '@ნინო 9-ზე მოდი' } }));
  assert.equal((await last(t, other)).body, '@ნინო 9-ზე მოდი');
  const m2 = await say(owner, 'კარგი');
  const o = ok(await t.call(owner, 'POST', '/api/orders', { body: sale(fid, { number: 701 }) })).order;
  ok(await t.call(owner, 'POST', '/api/chat/messages', { body: { ch: `order:${o.id}`, body: 'ნახე' } }));
  assert.equal((await last(t, other)).title, 'ჩატი: გაყიდვა №701');
  assert.equal((await mine(t, other)).unread, 4);
  ok(await t.call(other, 'POST', '/api/chat/read', { body: { ch: 'all', lastId: m.id } }));
  assert.equal((await mine(t, other)).unread, 3);         // მხოლოდ წაკითხულ შეტყობინებამდე
  ok(await t.call(other, 'POST', '/api/chat/read', { body: { ch: 'all', lastId: m2.id } }));
  assert.equal((await mine(t, other)).unread, 2);
  assert.equal((await mine(t, florist)).unread, 4);       // სხვისი არ მოინიშნა
  ok(await t.call(owner, 'DELETE', `/api/chat/messages/${m.id}`));
  assert.ok(!(await mine(t, florist)).items.some(x => x.link === `chat:all@${m.id}`));
});

test('checklist: one message when the last item is ticked; the owner-only one stays with the owner', async () => {
  const { t, owner, florist, other } = await setup();
  await t.db.prepare('UPDATE checklist_items SET photo_required = 0').run();
  const [run] = ok(await t.call(florist, 'GET', '/api/checklists')).runs;
  for (const i of run.items) { assert.equal((await mine(t, owner)).unread, 0); ok(await t.call(florist, 'PATCH', `/api/checklists/items/${i.id}`, { body: { checked: true } })); }
  assert.deepEqual([(await last(t, owner)).title, (await last(t, owner)).link], ['ჩეკლისტი შესრულდა', `checklist:${run.id}`]);
  assert.equal((await mine(t, other)).unread, 1);
  const run2 = ok(await t.call(owner, 'GET', '/api/checklists')).runs[1];
  await t.db.prepare(`UPDATE checklist_runs SET roles = 'owner' WHERE id = ?`).bind(run2.id).run();
  for (const i of run2.items) ok(await t.call(owner, 'PATCH', `/api/checklists/items/${i.id}`, { body: { checked: true } }));
  assert.equal((await mine(t, other)).unread, 1);
  assert.equal((await mine(t, florist)).unread, 0);
});

test('storage: several uploads in a row make one message', async () => {
  const { t, owner, florist, other } = await setup();
  for (let i = 0; i < 3; i++) ok(await t.call(florist, 'POST', '/api/media?name=a.jpg&type=image/jpeg', { body: JPEG, headers: { 'content-type': 'image/jpeg', 'content-length': String(JPEG.length) } }));
  for (const who of [owner, other]) assert.deepEqual((await mine(t, who)).items.map(x => x.title), ['ახალი ფოტო საცავში']);
});

test('people who were turned off and retired roles get nothing', async () => {
  const { t, owner, florist, other, fid } = await setup();
  const courier = await t.user('courier');
  await t.db.prepare('UPDATE users SET active = 0 WHERE id = ?').bind(other.id).run();
  ok(await t.call(owner, 'POST', '/api/orders', { body: sale(fid) }));
  const { results } = await t.db.prepare('SELECT DISTINCT user_id FROM notifications').all();
  assert.deepEqual(results.map(r => r.user_id), [florist.id]);
  assert.ok(courier.id);
});

test('mark read: only my own, by ids or all', async () => {
  const { t, owner, florist, other, fid } = await setup();
  for (let i = 0; i < 2; i++) ok(await t.call(owner, 'POST', '/api/orders', { body: sale(fid) }));
  const items = (await mine(t, florist)).items, otherId = (await mine(t, other)).items[0].id;
  const r = await t.call(florist, 'POST', '/api/notifications/read', { body: { ids: [items[0].id, otherId] } });
  assert.equal(r.body.unread, 1);
  assert.equal((await mine(t, other)).unread, 2);
  assert.equal((await t.call(florist, 'POST', '/api/notifications/read', { body: { all: true } })).body.unread, 0);
  assert.equal((await t.call(florist, 'POST', '/api/notifications/read', { body: {} })).status, 400);
  assert.equal((await t.call(null, 'GET', '/api/notifications')).status, 401);
});
