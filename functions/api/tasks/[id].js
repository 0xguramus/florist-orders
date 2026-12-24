import { handler, json, readJson, parseId, TASK_SELECT, HttpError, forbidden } from '../../_lib/db.js';
import { parseTask, resolveTaskAssignee, checkOrderLink, isMgr, canChangeTask, canEditTask, getTaskRow, loadTask, dropPhotos } from '../../_lib/tasks.js';
import { taskOut } from '../../_lib/db.js';
import { taskEvents, taskDeleted, taskNotifDeleteStmt } from '../../_lib/notify.js';

const iso = v => v ? String(v).replace(' ', 'T') + 'Z' : null;

// GET /api/tasks/:id — დავალება + კომენტარები + ფოტოები
export const onRequestGet = handler(async ({ params, env }) => {
  const id = parseId(params.id), db = env.DB;
  const row = await getTaskRow(db, id);
  const [c, p] = await db.batch([
    db.prepare('SELECT c.id, c.user_id, u.name, c.body, c.created_at FROM task_comments c LEFT JOIN users u ON u.id = c.user_id WHERE c.task_id = ? ORDER BY c.id').bind(id),
    db.prepare('SELECT m.id, m.filename, m.mime, m.width, m.height, m.created_by, u.name, m.created_at, tm.comment_id FROM task_media tm JOIN media m ON m.id = tm.media_id LEFT JOIN users u ON u.id = m.created_by WHERE tm.task_id = ? ORDER BY m.id').bind(id),
  ]);
  return json({
    task: taskOut(row),
    comments: c.results.map(r => ({ id: r.id, userId: r.user_id, by: r.name, text: r.body, at: iso(r.created_at) })),
    photos: p.results.map(r => ({ id: r.id, name: r.filename, w: r.width, h: r.height, commentId: r.comment_id, byId: r.created_by, by: r.name, at: iso(r.created_at) })),
  });
});

// PUT /api/tasks/:id — ველების ცვლილება (მხოლოდ ის ველები, რომლებიც მოთხოვნაშია). მფლობელი — ყველაფერი;
// დანარჩენი — მხოლოდ საკუთარი, თავისთვის შექმნილი დავალება და შემსრულებლის შეცვლის გარეშე.
export const onRequestPut = handler(async ctx => {
  const { params, request, env, data } = ctx;
  const id = parseId(params.id), db = env.DB, user = data.user;
  const x = parseTask(await readJson(request));
  if (x.status !== undefined) throw new HttpError(400, 'სტატუსს ცალკე ღილაკები ცვლის.');
  const cur = await getTaskRow(db, id);
  if (!canEditTask(user, cur)) throw forbidden('ამ დავალების რედაქტირება მხოლოდ Boss-ს შეუძლია.');
  if (!isMgr(user) && x.assigneeId !== undefined && x.assigneeId !== cur.assignee_id) throw forbidden('შემსრულებლის შეცვლა მხოლოდ Boss-ს შეუძლია.');
  if (x.assigneeId !== undefined) await resolveTaskAssignee(db, x.assigneeId, cur.assignee_id);
  if (x.orderId !== undefined) await checkOrderLink(db, x.orderId, cur.order_id);
  const n = {
    title: x.title ?? cur.title, description: x.description ?? cur.description,
    assigneeId: x.assigneeId !== undefined ? x.assigneeId : cur.assignee_id,
    dueAt: x.dueAt !== undefined ? x.dueAt : cur.due_at, priority: x.priority ?? cur.priority,
    photoRequired: x.photoRequired !== undefined ? x.photoRequired : cur.photo_required, orderId: x.orderId !== undefined ? x.orderId : cur.order_id,
  };
  await db.prepare(`UPDATE tasks SET title = ?, description = ?, assignee_id = ?, due_at = ?, priority = ?, photo_required = ?, order_id = ?, updated_by = ?, updated_at = datetime('now') WHERE id = ?`)
    .bind(n.title, n.description, n.assigneeId ?? null, n.dueAt ?? null, n.priority, n.photoRequired, n.orderId ?? null, user.id, id).run();
  await taskEvents(ctx, { assigneeId: cur.assignee_id, status: cur.status }, { id, title: n.title, assigneeId: n.assigneeId ?? null, status: cur.status, createdBy: cur.created_by },
    n.title !== cur.title || n.description !== cur.description || (n.dueAt ?? null) !== (cur.due_at ?? null) || n.priority !== cur.priority || Number(n.photoRequired) !== Number(cur.photo_required) || (n.orderId ?? null) !== (cur.order_id ?? null));
  return json({ task: await loadTask(db, id) });
});

// PATCH /api/tasks/:id {status?, assigneeId?} — სწრაფი ცვლილება.
// სტატუსი: მფლობელი ნებისმიერზე; სხვა — თავისზე ან თავისუფალზე. „მუშავდება“ შეუსაბამებელზე დავალებას ავტომატურად აიღებს.
// „შესრულებულია“: თუ დავალებას ფოტო სჭირდება და არცერთი არ არის, სერვერი უარს ამბობს (409) — ყველა როლისთვის.
export const onRequestPatch = handler(async ctx => {
  const { params, request, env, data } = ctx;
  const id = parseId(params.id), db = env.DB, user = data.user;
  const x = parseTask(await readJson(request));
  const keys = Object.keys(x).filter(k => k === 'status' || k === 'assigneeId');
  if (!keys.length || Object.keys(x).length !== keys.length) throw new HttpError(400, 'არაფერია შესაცვლელი.');
  const cur = await getTaskRow(db, id);
  if (!canChangeTask(user, cur)) throw forbidden('ამ დავალების შეცვლა მხოლოდ შემსრულებელს ან Boss-ს შეუძლია.');
  let assigneeId = cur.assignee_id;
  if (x.assigneeId !== undefined) {
    if (isMgr(user)) { await resolveTaskAssignee(db, x.assigneeId, cur.assignee_id); assigneeId = x.assigneeId; }
    else if (x.assigneeId === user.id && (cur.assignee_id == null || cur.assignee_id === user.id)) assigneeId = user.id;     // „ავიღებ“
    else if (x.assigneeId === null && cur.assignee_id === user.id) assigneeId = null;                                        // „მოვიხსენი“
    else throw forbidden('შემსრულებლად მხოლოდ საკუთარი თავის დანიშვნა ან მოხსნა შეგიძლიათ.');
  }
  let status = cur.status;
  if (x.status !== undefined) {
    status = x.status;
    if (status === 'doing' && assigneeId == null && !isMgr(user) && x.assigneeId === undefined) assigneeId = user.id;
  }
  const done = status === 'done';
  const wasDone = cur.status === 'done';
  const res = await db.prepare(`UPDATE tasks SET status = ?1, assignee_id = ?2, completed_by = ?3, completed_at = ?4, updated_by = ?5, updated_at = datetime('now') WHERE id = ?6
      AND (?7 = 0 OR photo_required = 0 OR EXISTS (SELECT 1 FROM task_media WHERE task_id = ?6))`)
    .bind(status, assigneeId ?? null, done ? (wasDone ? cur.completed_by : user.id) : null, done ? (wasDone ? cur.completed_at : new Date().toISOString().slice(0, 19).replace('T', ' ')) : null, user.id, id, done && !wasDone ? 1 : 0).run();
  if (!res.meta.changes) {
    const still = await db.prepare('SELECT id FROM tasks WHERE id = ?').bind(id).first();
    if (!still) throw new HttpError(404, 'დავალება ვერ მოიძებნა. შესაძლოა უკვე წაშლილია.');
    throw new HttpError(409, 'ამ დავალებას ფოტო სჭირდება. ჯერ ატვირთეთ ფოტო, შემდეგ მონიშნეთ შესრულებულად.');
  }
  await taskEvents(ctx, { assigneeId: cur.assignee_id, status: cur.status }, { id, title: cur.title, assigneeId: assigneeId ?? null, status, createdBy: cur.created_by });
  return json({ task: await loadTask(db, id) });
});

// DELETE /api/tasks/:id — მფლობელი ნებისმიერი; სხვა — მხოლოდ თავისივე შექმნილი. ფოტოებიც იშლება (R2-იდანაც).
export const onRequestDelete = handler(async ctx => {
  const { params, env, data } = ctx;
  const id = parseId(params.id), db = env.DB, user = data.user;
  const cur = await db.prepare('SELECT id, title, created_by FROM tasks WHERE id = ?').bind(id).first();
  if (!cur) throw new HttpError(404, 'დავალება ვერ მოიძებნა. შესაძლოა უკვე წაშლილია.');
  if (data.scope === 'own' && cur.created_by !== user.id) throw forbidden('სხვის მიერ შექმნილი დავალების წაშლა მხოლოდ Boss-ს შეუძლია.');
  await dropPhotos(env, db, 'task_id = ?', [id]);
  const [, del] = await db.batch([taskNotifDeleteStmt(db, id), db.prepare('DELETE FROM tasks WHERE id = ?').bind(id)]);
  if (!del.meta.changes) throw new HttpError(404, 'დავალება ვერ მოიძებნა. შესაძლოა უკვე წაშლილია.');
  await taskDeleted(ctx, cur.title);
  return json({ ok: true });
});
