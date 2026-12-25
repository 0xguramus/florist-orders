// ბაზა ტელეფონისგან შორსაა, ამიტომ დროს თითო მიმართვა (მისვლა-მოსვლა) ხარჯავს და არა თვითონ კითხვა.
// ხშირ GET მოთხოვნებზე middleware მომხმარებლის შემოწმებას და საჭირო SELECT-ებს ერთ batch-ში აგზავნის; handler შედეგს data.pre-ში იღებს.
// აქ მხოლოდ SELECT შეიძლება: ეს სია შემოწმების დასრულებამდე სრულდება. თუ მომხმარებელს უფლება არ აქვს, შედეგი იყრება და პასუხში არ ხვდება.
// (db, uid, url, data) → SELECT-ების სია ან null. uid ხელმოწერილი ქუქიდანაა. შეცდომა (მაგ. არასწორი პარამეტრი) → handler ჩვეულებრივი გზით უპასუხებს.
import { allStmts } from './db.js';
import { dayStmts, tbilisiToday } from './checklists.js';
import { rangeStmt, presetsStmt, parseRange } from './shifts.js';
import { overviewStmts, pageQuery, pageStmts } from './chat.js';
import { notifStmts } from './notify.js';
import { flowerRowsStmt } from './stock.js';
import { monthStmts, isMonth, monthOf } from './points.js';
import { cfgStmt } from './points-cfg.js';

export const bootstrapStmts = (db, date) => [...allStmts(db), ...dayStmts(db, date), cfgStmt(db), rangeStmt(db, date, date)];
export const shiftsStmts = (db, from, to) => [rangeStmt(db, from, to), presetsStmt(db)];

const LIST = {
  '/api/bootstrap': (db, uid, url, data) => bootstrapStmts(db, data.preDate = tbilisiToday()),
  '/api/chat': (db, uid) => overviewStmts(db, uid),
  '/api/chat/messages': (db, uid, url) => pageStmts(db, pageQuery(url.searchParams)),
  '/api/notifications': (db, uid, url) => url.searchParams.get('before') ? null : notifStmts(db, uid),
  '/api/shifts': (db, uid, url) => { const { from, to } = parseRange(url.href); return shiftsStmts(db, from, to); },
  '/api/points': (db, uid, url) => { const m = url.searchParams.get('month') || monthOf(tbilisiToday()); return isMonth(m) ? monthStmts(db, m) : null; },
  '/api/stock': db => [flowerRowsStmt(db)],
};
export function preload(env, method, url, uid, data) {
  const f = method === 'GET' && Object.hasOwn(LIST, url.pathname) ? LIST[url.pathname] : null;
  try { return f?.(env.DB, uid, url, data) || []; } catch { return []; }
}
