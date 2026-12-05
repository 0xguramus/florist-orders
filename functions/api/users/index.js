import { handler, json, readJson, HttpError } from '../../_lib/db.js';
import { hashPassword } from '../../_lib/auth.js';
import { USER_COLS, publicUser, cleanUserName, cleanLogin, cleanRole, cleanShop, cleanPassword } from '../../_lib/users.js';

const full = u => ({ ...publicUser(u), createdAt: String(u.created_at).replace(' ', 'T') + 'Z' });

// GET /api/users — თანამშრომლების სია (მხოლოდ მფლობელი)
export const onRequestGet = handler(async ({ env }) => {
  const { results } = await env.DB.prepare(`SELECT ${USER_COLS} FROM users ORDER BY active DESC, id`).all();
  return json({ users: results.map(full) });
});

// POST /api/users {name, login, password, role, shop} — ახალი თანამშრომელი
export const onRequestPost = handler(async ({ request, env }) => {
  const b = await readJson(request);
  const name = cleanUserName(b.name), login = cleanLogin(b.login), role = cleanRole(b.role), shop = cleanShop(b.shop), password = cleanPassword(b.password);
  const hash = await hashPassword(password);
  let row;
  try {
    row = await env.DB.prepare(`INSERT INTO users (name, login, pw_hash, role, shop) VALUES (?, ?, ?, ?, ?) RETURNING ${USER_COLS}`).bind(name, login, hash, role, shop).first();
  } catch (e) {
    if (/UNIQUE constraint failed: users\.login/i.test(String(e?.message || e?.cause?.message || e))) throw new HttpError(409, `„${login}“ უკვე დაკავებულია. აირჩიეთ სხვა მომხმარებლის სახელი.`);
    throw e;
  }
  return json({ user: full(row) }, 201);
});
