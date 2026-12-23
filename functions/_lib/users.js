// მომხმარებლების საერთო ფუნქციები: ვალიდაცია, პაროლის წესები, ღია ფორმა (pw_hash არასოდეს გადის გარეთ).
import { HttpError } from './db.js';
import { ROLES } from './perm.js';

export const MIN_PASSWORD = 8, MAX_PASSWORD = 200;
// ძველი (ერთპაროლიანი) ვერსიის შესვლის გვერდი ფარულ ველში „florist“-ს აგზავნიდა და ბრაუზერის/iPhone-ის შენახული პაროლი ამ სახელზეა.
// ამიტომ „florist“ ყოველთვის მფლობელის ანგარიშზე გადადის და ახალ მომხმარებელს ვერ დაერქმევა.
export const LEGACY_LOGIN = 'florist';

export const publicUser = u => ({ id: u.id, name: u.name, login: u.login, role: u.role, active: !!u.active });
export const USER_COLS = 'id, name, login, role, active, session_ver, created_at';
// ანგარიში შეიძლება პაროლის გარეშეც შეიქმნას: სანამ მფლობელი პაროლს არ დაუყენებს, ამ სახელით ვერავინ შევა (verifyPassword ასეთ ჩანაწერს ყოველთვის უარყოფს).
export const NO_PASSWORD = 'none';
export const HAS_PW = `(pw_hash != '${NO_PASSWORD}') AS has_pw`;
export const staffOut = u => ({ ...publicUser(u), hasPassword: !!u.has_pw, createdAt: String(u.created_at).replace(' ', 'T') + 'Z' });

export function cleanUserName(v) {
  const name = String(v ?? '').trim().replace(/\s+/g, ' ');
  if (!name) throw new HttpError(400, 'ჩაწერეთ თანამშრომლის სახელი.');
  if (name.length > 60) throw new HttpError(400, 'სახელი ძალიან გრძელია (მაქსიმუმ 60 სიმბოლო).');
  return name;
}
export const normLogin = v => String(v ?? '').trim().toLowerCase();
export function cleanLogin(v) {
  const login = normLogin(v);
  if (!/^[a-z0-9][a-z0-9._-]{2,31}$/.test(login)) throw new HttpError(400, 'მომხმარებლის სახელი 3–32 სიმბოლოსგან უნდა შედგებოდეს: ლათინური ასოები, ციფრები, წერტილი, ტირე ან ქვედა ტირე.');
  if (login === LEGACY_LOGIN) throw new HttpError(400, 'ეს სახელი დაცულია. აირჩიეთ სხვა.');
  return login;
}
export function cleanRole(v) {
  if (!ROLES.includes(v)) throw new HttpError(400, 'აირჩიეთ როლი.');
  return v;
}
export function cleanPassword(v) {
  const pw = String(v ?? '');
  if (pw.length < MIN_PASSWORD) throw new HttpError(400, `პაროლი მინიმუმ ${MIN_PASSWORD} სიმბოლოსგან უნდა შედგებოდეს.`);
  if (pw.length > MAX_PASSWORD) throw new HttpError(400, 'პაროლი ძალიან გრძელია.');
  return pw;
}

// ფიქსირებული ფანჯრის ზღვრები: ჩავარდნები ინახება login_failures ცხრილში; გასაღები — IP („1.2.3.4“) ან ლოგინი („u:name“)
export const FAIL_WINDOW_MS = 15 * 60 * 1000, MAX_FAILS_IP = 10, MAX_FAILS_USER = 30;
export const userKey = login => 'u:' + String(login).slice(0, 64);
