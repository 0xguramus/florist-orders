import { handler, json, readJson, parseId, HttpError } from '../../_lib/db.js';
import { hashPassword } from '../../_lib/auth.js';
import { USER_COLS, publicUser, cleanUserName, cleanLogin, cleanRole, cleanShop, cleanPassword } from '../../_lib/users.js';

const notFound = () => new HttpError(404, 'თანამშრომელი ვერ მოიძებნა.');
const full = u => ({ ...publicUser(u), createdAt: String(u.created_at).replace(' ', 'T') + 'Z' });

// უკანასკნელი აქტიური მფლობელი არ უნდა დარჩეს მართვის გარეშე
async function otherActiveOwners(db, id) {
  return db.prepare(`SELECT COUNT(*) AS n FROM users WHERE role = 'owner' AND active = 1 AND id != ?`).bind(id).first('n');
}

// PUT /api/users/:id {name?, login?, role?, shop?, active?, password?}
// active=false ან პაროლის შეცვლა session_ver-ს ზრდის: ამ ადამიანის ყველა ღია სესია მაშინვე წყდება.
export const onRequestPut = handler(async ({ params, request, env, data }) => {
  const id = parseId(params.id), db = env.DB, me = data.user, self = id === me.id;
  const b = await readJson(request);
  const cur = await db.prepare(`SELECT ${USER_COLS} FROM users WHERE id = ?`).bind(id).first();
  if (!cur) throw notFound();

  const sets = [], binds = [];
  let bump = false;
  const set = (col, v) => { sets.push(`${col} = ?`); binds.push(v); };

  if (b.name !== undefined) set('name', cleanUserName(b.name));
  if (b.login !== undefined) { const login = cleanLogin(b.login); if (login !== cur.login) set('login', login); }
  if (b.shop !== undefined) set('shop', cleanShop(b.shop));
  if (b.role !== undefined) {
    const role = cleanRole(b.role);
    if (role !== cur.role) {
      if (self) throw new HttpError(400, 'საკუთარ როლს ვერ შეცვლით.');
      if (cur.role === 'owner' && cur.active && !(await otherActiveOwners(db, id))) throw new HttpError(400, 'უკანასკნელი მფლობელის როლს ვერ შეცვლით.');
      set('role', role);
    }
  }
  if (b.active !== undefined) {
    const active = b.active ? 1 : 0;
    if (active !== cur.active) {
      if (!active) {
        if (self) throw new HttpError(400, 'საკუთარ თავს ვერ გათიშავთ.');
        if (cur.role === 'owner' && !(await otherActiveOwners(db, id))) throw new HttpError(400, 'უკანასკნელ მფლობელს ვერ გათიშავთ.');
        bump = true;
      }
      set('active', active);
    }
  }
  if (b.password !== undefined && b.password !== '') {
    if (self) throw new HttpError(400, 'საკუთარი პაროლის შესაცვლელად გამოიყენეთ „პაროლის შეცვლა“.');
    set('pw_hash', await hashPassword(cleanPassword(b.password)));
    bump = true;
  }
  if (!sets.length) return json({ user: full(cur) });
  if (bump) sets.push('session_ver = session_ver + 1');
  sets.push(`updated_at = datetime('now')`);
  let row;
  try {
    row = await db.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ? RETURNING ${USER_COLS}`).bind(...binds, id).first();
  } catch (e) {
    if (/UNIQUE constraint failed: users\.login/i.test(String(e?.message || e?.cause?.message || e))) throw new HttpError(409, 'ეს მომხმარებლის სახელი უკვე დაკავებულია.');
    throw e;
  }
  return json({ user: full(row) });
});

// DELETE /api/users/:id — მხოლოდ თუ ადამიანს ჩანაწერი არასოდეს დაუმატებია (სხვა შემთხვევაში დეაქტივაციაა საჭირო, რომ ისტორიაში სახელი დარჩეს)
export const onRequestDelete = handler(async ({ params, env, data }) => {
  const id = parseId(params.id), db = env.DB;
  if (id === data.user.id) throw new HttpError(400, 'საკუთარ თავს ვერ წაშლით.');
  const cur = await db.prepare('SELECT id, role, active FROM users WHERE id = ?').bind(id).first();
  if (!cur) throw notFound();
  if (cur.role === 'owner' && cur.active && !(await otherActiveOwners(db, id))) throw new HttpError(400, 'უკანასკნელ მფლობელს ვერ წაშლით.');
  const used = await db.prepare(`SELECT (SELECT COUNT(*) FROM orders WHERE created_by = ?1 OR updated_by = ?1) + (SELECT COUNT(*) FROM write_offs WHERE created_by = ?1 OR updated_by = ?1) + (SELECT COUNT(*) FROM media WHERE created_by = ?1 OR updated_by = ?1) + (SELECT COUNT(*) FROM orders WHERE assignee_id = ?1) + (SELECT COUNT(*) FROM order_history WHERE user_id = ?1) + (SELECT COUNT(*) FROM tasks WHERE created_by = ?1 OR updated_by = ?1 OR completed_by = ?1 OR assignee_id = ?1) + (SELECT COUNT(*) FROM task_comments WHERE user_id = ?1) + (SELECT COUNT(*) FROM checklist_run_items WHERE checked_by = ?1) + (SELECT COUNT(*) FROM checklist_log WHERE user_id = ?1) + (SELECT COUNT(*) FROM checklist_templates WHERE created_by = ?1 OR updated_by = ?1) + (SELECT COUNT(*) FROM shifts WHERE user_id = ?1 OR created_by = ?1 OR updated_by = ?1) + (SELECT COUNT(*) FROM shift_presets WHERE created_by = ?1 OR updated_by = ?1) + (SELECT COUNT(*) FROM chat_messages WHERE user_id = ?1) + (SELECT COUNT(*) FROM chat_mentions WHERE user_id = ?1) + (SELECT COUNT(*) FROM automations WHERE user_id = ?1 OR created_by = ?1 OR updated_by = ?1) AS n`).bind(id).first('n');
  if (used > 0) throw new HttpError(409, 'ამ თანამშრომელს ჩანაწერები აქვს, ამიტომ წაშლა შეუძლებელია. გააუქმეთ მისი წვდომა დეაქტივაციით.');
  await db.prepare('DELETE FROM users WHERE id = ?').bind(id).run();
  return json({ ok: true });
});
