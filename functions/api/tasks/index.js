import { handler, json, readJson, TASK_SELECT, TASK_RECENT, taskOut, HttpError, forbidden } from '../../_lib/db.js';
import { taskEvents } from '../../_lib/notify.js';
import { parseTask, cleanTitle, resolveTaskAssignee, checkOrderLink, isMgr, loadTask } from '../../_lib/tasks.js';

// GET /api/tasks[?all=1] — ღია + ბოლო 30 დღის შესრულებული (all=1 — ყველა). ყველა თანამშრომელი ხედავს ყველა დავალებას; შეცვლის უფლებები PATCH/PUT/DELETE-შია.
export const onRequestGet = handler(async ({ request, env }) => {
  const all = new URL(request.url).searchParams.has('all');
  const { results } = await env.DB.prepare(`${TASK_SELECT} ${all ? '' : TASK_RECENT} ORDER BY t.id DESC`).all();
  return json({ tasks: results.map(taskOut) });
});

// POST /api/tasks — მფლობელი: ნებისმიერი შემსრულებელი (ან არავინ = ნებისმიერი). ფლორისტი: საკუთარი თავისთვის ან მფლობელისთვის.
export const onRequestPost = handler(async ctx => {
  const { request, env, data } = ctx;
  const db = env.DB, user = data.user;
  const x = parseTask(await readJson(request));
  const title = cleanTitle(x.title);
  let assigneeId = x.assigneeId;
  if (assigneeId === undefined) assigneeId = isMgr(user) ? null : user.id;
  const asg = await resolveTaskAssignee(db, assigneeId, null);
  if (!isMgr(user) && asg?.id !== user.id && asg?.role !== 'owner') throw forbidden('დავალება შეგიძლიათ მისცეთ საკუთარ თავს ან Boss-ს. სხვას Boss მიაბამს.');
  await checkOrderLink(db, x.orderId ?? null, null);
  const row = await db.prepare(`INSERT INTO tasks (title, description, assignee_id, due_at, priority, status, photo_required, order_id, created_by) VALUES (?, ?, ?, ?, ?, 'todo', ?, ?, ?) RETURNING id`)
    .bind(title, x.description ?? '', asg?.id ?? null, x.dueAt ?? null, x.priority ?? 'normal', x.photoRequired ?? 0, x.orderId ?? null, user.id).first();
  await taskEvents(ctx, null, { id: row.id, title, assigneeId: asg?.id ?? null, status: 'todo', createdBy: user.id });
  return json({ task: await loadTask(db, row.id) }, 201);
});
