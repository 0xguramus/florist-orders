import { handler, json, readJson, HttpError } from '../../_lib/db.js';
import { hashPassword } from '../../_lib/auth.js';
import { USER_COLS, HAS_PW, NO_PASSWORD, staffOut, cleanUserName, cleanLogin, cleanRole, cleanPassword } from '../../_lib/users.js';

// GET /api/users — თანამშრომლების სია (მხოლოდ მფლობელი)
export const onRequestGet = handler(async ({ env }) => {
  const { results } = await env.DB.prepare(`SELECT ${USER_COLS}, ${HAS_PW} FROM users ORDER BY active DESC, id`).all();
  return json({ users: results.map(staffOut) });
});

// POST /api/users {name, login, password?, role?} — ახალი თანამშრომელი (ნაგულისხმევად ფლორისტი). პაროლის გარეშე ანგარიში იქმნება, მაგრამ შესვლა მხოლოდ პაროლის დაყენების შემდეგ შეიძლება.
export const onRequestPost = handler(async ({ request, env }) => {
  const b = await readJson(request);
  const name = cleanUserName(b.name), login = cleanLogin(b.login), role = cleanRole(b.role ?? 'florist');
  const hash = b.password === undefined || b.password === '' ? NO_PASSWORD : await hashPassword(cleanPassword(b.password));
  let row;
  try {
    row = await env.DB.prepare(`INSERT INTO users (name, login, pw_hash, role) VALUES (?, ?, ?, ?) RETURNING ${USER_COLS}, ${HAS_PW}`).bind(name, login, hash, role).first();
  } catch (e) {
    if (/UNIQUE constraint failed: users\.login/i.test(String(e?.message || e?.cause?.message || e))) throw new HttpError(409, `„${login}“ უკვე დაკავებულია. აირჩიეთ სხვა მომხმარებლის სახელი.`);
    throw e;
  }
  return json({ user: staffOut(row) }, 201);
});
