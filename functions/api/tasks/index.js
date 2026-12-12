import { handler, json, readJson, TASK_SELECT, TASK_RECENT, taskOut, HttpError, forbidden } from '../../_lib/db.js';
import { taskEvents } from '../../_lib/notify.js';
import { parseTask, cleanTitle, resolveTaskAssignee, checkOrderLink, isMgr, loadTask } from '../../_lib/tasks.js';

// GET /api/tasks[?all=1] — ღია + ბოლო 30 დღის შესრულებული (all=1 — ყველა). ყველა თანამშრომელი ხედავს ყველა დავალებას; შეცვლის უფლებები PATCH/PUT/DELETE-შია.
export const onRequestGet = handler(async ({ request, env }) => {
  const all = new URL(request.url).searchParams.has('all');
  const { results } = await env.DB.prepare(`${TASK_SELECT} ${all ? '' : TASK_RECENT} ORDER BY t.id DESC`).all();
  return json({ tasks: results.map(taskOut) });
});

// POST /api/tasks — მფლობელი/მენეჯერი: ნებისმიერი შემსრულებელი (ან არავინ = „ნებისმიერი მაღაზიაში“). დანარჩენი: მხოლოდ საკუთარი თავისთვის.
export const onRequestPost = handler(async ({ request, env, data }) => {
  const db = env.DB, user = data.user;
  const x = parseTask(await readJson(request));
  const title = cleanTitle(x.title);
  let assigneeId = x.assigneeId;
  if (!isMgr(user)) {
    if (assigneeId !== undefined && assigneeId !== user.id) throw forbidden('დავალებას მხოლოდ საკუთარი თავისთვის შექმნით. სხვას მენეჯერი ან მფლობელი მიაბამს.');
    assigneeId = user.id;
  } else if (assigneeId === undefined) assigneeId = null;
  const asg = await resolveTaskAssignee(db, assigneeId, null);
  await checkOrderLink(db, user, x.orderId ?? null, null);
  const shop = x.shop !== undefined ? x.shop : (!isMgr(user) && user.shop !== 'both' ? user.shop : null);
  const row = await db.prepare(`INSERT INTO tasks (title, description, assignee_id, shop, due_at, priority, status, photo_required, order_id, created_by) VALUES (?, ?, ?, ?, ?, ?, 'todo', ?, ?, ?) RETURNING id`)
    .bind(title, x.description ?? '', asg?.id ?? null, shop ?? null, x.dueAt ?? null, x.priority ?? 'normal', x.photoRequired ?? 0, x.orderId ?? null, user.id).first();
  await taskEvents(db, user, null, { id: row.id, title, assigneeId: asg?.id ?? null, status: 'todo', createdBy: user.id });
  return json({ task: await loadTask(db, row.id) }, 201);
});
