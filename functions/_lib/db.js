// Shared helpers: schema bootstrap, JSON responses, order loading.
import { hashPassword } from './auth.js';
export const DEFAULT_FLOWERS = ['ვარდი წითელი', 'ვარდი თეთრი', 'ტულიფანი', 'ქრიზანთემა', 'ევკალიფტი', 'გიპსოფილა', 'ლისიანთუსი'];

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS flowers (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS orders (id INTEGER PRIMARY KEY AUTOINCREMENT, number INTEGER UNIQUE, date TEXT NOT NULL, price REAL, note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE INDEX IF NOT EXISTS idx_orders_date ON orders(date)`,
  `CREATE TABLE IF NOT EXISTS order_items (id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE, flower_id INTEGER REFERENCES flowers(id), flower_name TEXT NOT NULL, qty INTEGER NOT NULL CHECK (qty > 0))`,
  `CREATE INDEX IF NOT EXISTS idx_items_order ON order_items(order_id)`,
  `CREATE INDEX IF NOT EXISTS idx_items_flower ON order_items(flower_id)`,
  `CREATE TABLE IF NOT EXISTS write_offs (id INTEGER PRIMARY KEY AUTOINCREMENT, date TEXT NOT NULL, reason TEXT NOT NULL DEFAULT 'other' CHECK (reason IN ('dried','damaged','other')), note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE INDEX IF NOT EXISTS idx_write_offs_date ON write_offs(date)`,
  `CREATE TABLE IF NOT EXISTS write_off_items (id INTEGER PRIMARY KEY AUTOINCREMENT, write_off_id INTEGER NOT NULL REFERENCES write_offs(id) ON DELETE CASCADE, flower_id INTEGER REFERENCES flowers(id), flower_name TEXT NOT NULL, qty INTEGER NOT NULL CHECK (qty > 0))`,
  `CREATE INDEX IF NOT EXISTS idx_wo_items_wo ON write_off_items(write_off_id)`,
  `CREATE INDEX IF NOT EXISTS idx_wo_items_flower ON write_off_items(flower_id)`,
  `CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)`,
  `CREATE TABLE IF NOT EXISTS login_failures (ip TEXT NOT NULL, ts INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_login_failures ON login_failures(ip, ts)`,
  // v5: საცავი (ფოტო/ვიდეო). ფაილები R2-შია (binding MEDIA), აქ მხოლოდ მეტამონაცემებია.
  `CREATE TABLE IF NOT EXISTS media (id INTEGER PRIMARY KEY AUTOINCREMENT, r2_key TEXT NOT NULL UNIQUE, thumb_key TEXT, filename TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL DEFAULT 0, kind TEXT NOT NULL CHECK (kind IN ('photo','video')), note TEXT NOT NULL DEFAULT '', width INTEGER, height INTEGER, duration REAL, created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE INDEX IF NOT EXISTS idx_media_kind ON media(kind, id)`,
  // v6: თანამშრომლების ანგარიშები. login ყოველთვის პატარა ასოებითაა; session_ver იზრდება დეაქტივაციისა და პაროლის შეცვლისას (ძველი სესიები წყდება).
  // shop სვეტები (users, orders, tasks, checklist_*, shifts, automations) და role-ის „manager“/„courier“ მნიშვნელობები ძველი, ორმაღაზიიანი ვერსიიდანაა.
  // ერთი მაღაზიის ვერსია მათ არ კითხულობს; სქემა უცვლელია, რომ ძველი მონაცემები ადგილზე დარჩეს (იხ. _lib/shop.js).
  // v7: შეკვეთების დაფა. ისტორია: ვინ, როდის და რა შეცვალა (kind: status | assignee | due | shop; old_val/new_val — ტექსტი, შემსრულებელი სახელით).
  `CREATE TABLE IF NOT EXISTS order_history (id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE, kind TEXT NOT NULL, old_val TEXT, new_val TEXT, user_id INTEGER REFERENCES users(id), at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE INDEX IF NOT EXISTS idx_order_history_order ON order_history(order_id, id)`,
  // v8: დავალებები. ბმული შეკვეთაზე — ON DELETE SET NULL (შეკვეთის წაშლა დავალებას არ შლის). ფოტოები media ცხრილშია (R2), task_media მათ მიაბამს დავალებას/კომენტარს.
  `CREATE TABLE IF NOT EXISTS tasks (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', assignee_id INTEGER REFERENCES users(id), shop TEXT CHECK (shop IN ('mono','friends')), due_at TEXT, priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('normal','important','urgent')), status TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo','doing','done')), photo_required INTEGER NOT NULL DEFAULT 0, order_id INTEGER REFERENCES orders(id) ON DELETE SET NULL, created_by INTEGER REFERENCES users(id), updated_by INTEGER REFERENCES users(id), completed_by INTEGER REFERENCES users(id), completed_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status, due_at)`,
  `CREATE INDEX IF NOT EXISTS idx_tasks_assignee ON tasks(assignee_id)`,
  `CREATE INDEX IF NOT EXISTS idx_tasks_order ON tasks(order_id)`,
  `CREATE TABLE IF NOT EXISTS task_comments (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE, user_id INTEGER REFERENCES users(id), body TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE INDEX IF NOT EXISTS idx_task_comments_task ON task_comments(task_id, id)`,
  `CREATE TABLE IF NOT EXISTS task_media (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE, comment_id INTEGER REFERENCES task_comments(id) ON DELETE CASCADE, media_id INTEGER NOT NULL UNIQUE REFERENCES media(id) ON DELETE CASCADE)`,
  `CREATE INDEX IF NOT EXISTS idx_task_media_task ON task_media(task_id)`,
  // v9: ჩეკლისტები. შაბლონი (checklist_templates + checklist_items) იძლევა დღის ეგზემპლარს (checklist_runs) — ის შექმნისას შაბლონის ასლს იღებს (სახელი, ვადა, პუნქტები),
  // ამიტომ შაბლონის შემდგომი ცვლილება გასულ დღეებს არ ეხება. ეგზემპლარი შეიქმნება „ზარმაცად“: პირველივე ნახვისას, თარიღისა და მაღაზიის მიხედვით (UNIQUE).
  // weekdays — ციფრები 0–6 (0 = კვირა); roles — მძიმით გამოყოფილი როლები. checklist_log ინახავს ყოველ მონიშვნას და მოხსნას (ვინ, როდის).
  `CREATE TABLE IF NOT EXISTS checklist_templates (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, shop TEXT NOT NULL DEFAULT 'both' CHECK (shop IN ('mono','friends','both')), weekdays TEXT NOT NULL DEFAULT '0123456', start_time TEXT, due_time TEXT, roles TEXT NOT NULL DEFAULT 'owner,manager,florist', active INTEGER NOT NULL DEFAULT 1, sort INTEGER NOT NULL DEFAULT 0, created_by INTEGER REFERENCES users(id), updated_by INTEGER REFERENCES users(id), created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS checklist_items (id INTEGER PRIMARY KEY AUTOINCREMENT, template_id INTEGER NOT NULL REFERENCES checklist_templates(id) ON DELETE CASCADE, position INTEGER NOT NULL, text TEXT NOT NULL, photo_required INTEGER NOT NULL DEFAULT 0)`,
  `CREATE INDEX IF NOT EXISTS idx_checklist_items_tpl ON checklist_items(template_id, position)`,
  `CREATE TABLE IF NOT EXISTS checklist_runs (id INTEGER PRIMARY KEY AUTOINCREMENT, template_id INTEGER REFERENCES checklist_templates(id) ON DELETE SET NULL, date TEXT NOT NULL, shop TEXT NOT NULL CHECK (shop IN ('mono','friends')), name TEXT NOT NULL, start_time TEXT, due_time TEXT, roles TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE (template_id, date, shop))`,
  `CREATE INDEX IF NOT EXISTS idx_checklist_runs_date ON checklist_runs(date)`,
  `CREATE TABLE IF NOT EXISTS checklist_run_items (id INTEGER PRIMARY KEY AUTOINCREMENT, run_id INTEGER NOT NULL REFERENCES checklist_runs(id) ON DELETE CASCADE, position INTEGER NOT NULL, text TEXT NOT NULL, photo_required INTEGER NOT NULL DEFAULT 0, checked INTEGER NOT NULL DEFAULT 0, checked_by INTEGER REFERENCES users(id), checked_at TEXT)`,
  `CREATE INDEX IF NOT EXISTS idx_checklist_run_items_run ON checklist_run_items(run_id, position)`,
  `CREATE TABLE IF NOT EXISTS checklist_log (id INTEGER PRIMARY KEY AUTOINCREMENT, run_id INTEGER NOT NULL REFERENCES checklist_runs(id) ON DELETE CASCADE, item_id INTEGER NOT NULL REFERENCES checklist_run_items(id) ON DELETE CASCADE, action TEXT NOT NULL CHECK (action IN ('check','uncheck')), user_id INTEGER REFERENCES users(id), at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE INDEX IF NOT EXISTS idx_checklist_log_run ON checklist_log(run_id, id)`,
  `CREATE TABLE IF NOT EXISTS checklist_media (id INTEGER PRIMARY KEY AUTOINCREMENT, item_id INTEGER NOT NULL REFERENCES checklist_run_items(id) ON DELETE CASCADE, media_id INTEGER NOT NULL UNIQUE REFERENCES media(id) ON DELETE CASCADE)`,
  `CREATE INDEX IF NOT EXISTS idx_checklist_media_item ON checklist_media(item_id)`,
  // v10: ცვლების განრიგი. ცვლა ერთ მაღაზიაში, ერთ დღეს (დასრულება დაწყებაზე გვიან უნდა იყოს). მზა ცვლები — რედაქტირებადი შაბლონები (დილა/საღამო/სრული დღე).
  `CREATE TABLE IF NOT EXISTS shift_presets (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, start_time TEXT NOT NULL, end_time TEXT NOT NULL, sort INTEGER NOT NULL DEFAULT 0, created_by INTEGER REFERENCES users(id), updated_by INTEGER REFERENCES users(id), created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS shifts (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id), shop TEXT NOT NULL CHECK (shop IN ('mono','friends')), date TEXT NOT NULL, start_time TEXT NOT NULL, end_time TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', created_by INTEGER REFERENCES users(id), updated_by INTEGER REFERENCES users(id), created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE INDEX IF NOT EXISTS idx_shifts_date ON shifts(date, shop)`,
  `CREATE INDEX IF NOT EXISTS idx_shifts_user ON shifts(user_id, date)`,
  `CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, login TEXT NOT NULL UNIQUE, pw_hash TEXT NOT NULL, role TEXT NOT NULL CHECK (role IN ('owner','manager','florist','courier')), shop TEXT NOT NULL DEFAULT 'both' CHECK (shop IN ('mono','friends','both')), active INTEGER NOT NULL DEFAULT 1, session_ver INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  // v11: გუნდის ჩატი. channel: 'all' | 'mono' | 'friends' | 'order:<id>'. წაშლა რბილია (deleted_at), რომ საუბრის რიგი არ დაირღვეს.
  `CREATE TABLE IF NOT EXISTS chat_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, channel TEXT NOT NULL, user_id INTEGER REFERENCES users(id), body TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now')), edited_at TEXT, deleted_at TEXT)`,
  `CREATE INDEX IF NOT EXISTS idx_chat_ch ON chat_messages(channel, id)`,
  `CREATE TABLE IF NOT EXISTS chat_media (id INTEGER PRIMARY KEY AUTOINCREMENT, message_id INTEGER NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE, media_id INTEGER NOT NULL UNIQUE REFERENCES media(id) ON DELETE CASCADE)`,
  `CREATE INDEX IF NOT EXISTS idx_chat_media_msg ON chat_media(message_id)`,
  `CREATE TABLE IF NOT EXISTS chat_mentions (message_id INTEGER NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE, user_id INTEGER NOT NULL REFERENCES users(id), PRIMARY KEY (message_id, user_id))`,
  `CREATE INDEX IF NOT EXISTS idx_chat_mentions_user ON chat_mentions(user_id, message_id)`,
  `CREATE TABLE IF NOT EXISTS chat_reads (user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, channel TEXT NOT NULL, last_id INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (user_id, channel))`,
  // v13: შეტყობინებები (ზარი). link: 'order:<id>' | 'task:<id>' | 'chat:<არხი>@<შეტყობინება>'. read_at — როდის წაიკითხა.
  `CREATE TABLE IF NOT EXISTS notifications (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', link TEXT NOT NULL, actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')), read_at TEXT)`,
  `CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, id)`,
  `CREATE INDEX IF NOT EXISTS idx_notifications_link ON notifications(link)`,
  // v16: ტელეფონის შეტყობინებები (Web Push). ერთი მწკრივი = ერთი მოწყობილობა; session_ver — გათიშვა ან პაროლის შეცვლა გამოწერასაც წყვეტს.
  `CREATE TABLE IF NOT EXISTS push_subs (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, endpoint TEXT NOT NULL UNIQUE, p256dh TEXT NOT NULL, auth TEXT NOT NULL, session_ver INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')), seen_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE INDEX IF NOT EXISTS idx_push_subs_user ON push_subs(user_id)`,
  // v17: გულები ჩატში. ერთი მწკრივი = ერთი ადამიანი ერთ შეტყობინებაზე, ამიტომ ორჯერ ვერ დაითვლება. active = 0 — მოხსნა (მწკრივი რჩება: changed_at-ით დანარჩენებიც იგებენ, notified_at-ით ავტორს მეორედ აღარ ეცნობება)
  `CREATE TABLE IF NOT EXISTS chat_hearts (message_id INTEGER NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, active INTEGER NOT NULL DEFAULT 1, changed_at TEXT NOT NULL DEFAULT (datetime('now')), notified_at TEXT, PRIMARY KEY (message_id, user_id))`,
  `CREATE INDEX IF NOT EXISTS idx_chat_hearts_changed ON chat_hearts(changed_at)`,
  // v18: ფლორისტების ქულები (იხ. _lib/points.js). ქულა ცალკე არ იწერება: ჩეკლისტის, დავალების, ფოტოსა და ცვლის ჩანაწერებიდან ითვლება.
  // აქ მხოლოდ ისაა, რაც სხვაგან არ არსებობს: თაიგულის ფოტო, Boss-ის გადაწყვეტილება (void — ქულის მოხსნა, ok — დაგვიანებით ჩაწერილი ცვლის დადასტურება) და დამტკიცებული თვე.
  `CREATE TABLE IF NOT EXISTS bouquet_photos (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id), date TEXT NOT NULL, name TEXT NOT NULL, media_id INTEGER NOT NULL UNIQUE REFERENCES media(id) ON DELETE CASCADE, hash TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE INDEX IF NOT EXISTS idx_bouquet_photos_date ON bouquet_photos(date, user_id)`,
  `CREATE TABLE IF NOT EXISTS point_marks (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id), kind TEXT NOT NULL CHECK (kind IN ('list','photo','task','shift')), ref INTEGER NOT NULL, mark TEXT NOT NULL CHECK (mark IN ('void','ok')), date TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '', created_by INTEGER REFERENCES users(id), created_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE (user_id, kind, ref))`,
  `CREATE INDEX IF NOT EXISTS idx_point_marks_date ON point_marks(date)`,
  `CREATE TABLE IF NOT EXISTS point_months (month TEXT NOT NULL, user_id INTEGER NOT NULL REFERENCES users(id), lists INTEGER NOT NULL, photos INTEGER NOT NULL, tasks INTEGER NOT NULL, points INTEGER NOT NULL, price INTEGER NOT NULL, amount INTEGER NOT NULL, approved_by INTEGER REFERENCES users(id), approved_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY (month, user_id))`,
  // v14: ავტომატიზაციები. trigger: order_created | order_status (status-ით); action: assign | notify | task. automation_fired — რომელ შეკვეთაზე უკვე შესრულდა.
  `CREATE TABLE IF NOT EXISTS automations (id INTEGER PRIMARY KEY AUTOINCREMENT, trigger TEXT NOT NULL CHECK (trigger IN ('order_created','order_status')), status TEXT, shop TEXT CHECK (shop IN ('mono','friends')), delivery TEXT CHECK (delivery IN ('delivery','pickup')), action TEXT NOT NULL CHECK (action IN ('assign','notify','task')), user_id INTEGER REFERENCES users(id), task_title TEXT NOT NULL DEFAULT '', task_due_min INTEGER, active INTEGER NOT NULL DEFAULT 1, created_by INTEGER REFERENCES users(id), updated_by INTEGER REFERENCES users(id), created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS automation_fired (automation_id INTEGER NOT NULL REFERENCES automations(id) ON DELETE CASCADE, order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE, at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY (automation_id, order_id))`,
  `CREATE INDEX IF NOT EXISTS idx_automation_fired_order ON automation_fired(order_id)`,
];

// v6: ავტორის მიბმა (nullable: ძველი ჩანაწერები NULL-ად რჩება). ALTER ADD COLUMN განმეორებადი არ არის, ამიტომ სვეტის არსებობას ვამოწმებთ.
const U = 'INTEGER REFERENCES users(id)';
// v7: შეკვეთის სტატუსი (ძველი შეკვეთები DEFAULT-ით ავტომატურად „delivered“ ხდება — ისინი გაყიდულად იყო ჩაწერილი; ხაზები არ იცვლება),
// შემსრულებელი, ვადა/მზადების დრო (ISO UTC) და მაღაზია (mono | friends | NULL).
const COLUMNS = [['orders', 'created_by', U], ['orders', 'updated_by', U], ['write_offs', 'created_by', U], ['write_offs', 'updated_by', U], ['media', 'created_by', U], ['media', 'updated_by', U],
  ['orders', 'status', `TEXT NOT NULL DEFAULT 'delivered'`], ['orders', 'assignee_id', U], ['orders', 'due_at', 'TEXT'], ['orders', 'shop', 'TEXT'],
  // v12: შეკვეთის სრული ბარათი — მომხმარებელი, მიმღები, მიტანა/თვითგატანა, მისამართი, მიტანის ფანჯრის დასასრული, გადახდა (NULL = უცნობი, ძველი შეკვეთები), ბარათის ტექსტი
  ['orders', 'customer_name', `TEXT NOT NULL DEFAULT ''`], ['orders', 'customer_phone', `TEXT NOT NULL DEFAULT ''`], ['orders', 'recipient_name', `TEXT NOT NULL DEFAULT ''`],
  ['orders', 'recipient_phone', `TEXT NOT NULL DEFAULT ''`], ['orders', 'delivery', 'TEXT'], ['orders', 'address', `TEXT NOT NULL DEFAULT ''`], ['orders', 'due_end', 'TEXT'],
  ['orders', 'paid', 'INTEGER'], ['orders', 'card_text', `TEXT NOT NULL DEFAULT ''`],
  // v15: ყვავილის შესაბამისი პროდუქტი FlowApp-ში (იხ. _lib/stock.js)
  ['flowers', 'stock_id', 'TEXT'],
  // v18: spot = 1 — პუნქტი, რომელსაც ამ დღეს ფოტო შემთხვევითი არჩევით სთხოვეს (ქულები)
  ['checklist_run_items', 'spot', 'INTEGER NOT NULL DEFAULT 0']];
async function addColumns(db) {
  for (const [table, col, def] of COLUMNS) {
    const has = await db.prepare(`SELECT 1 FROM pragma_table_info('${table}') WHERE name = ?`).bind(col).first();
    if (has) continue;
    try { await db.prepare(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`).run(); }
    catch (e) { if (!/duplicate column/i.test(String(e?.message || e?.cause?.message || e))) throw e; } // მეორე isolate-მა უკვე დაამატა
  }
}

// v6: პირველი (და ერთადერთი) მფლობელის ანგარიში მიმდინარე APP_PASSWORD-ით, რომ არავინ დარჩეს გარეთ. მხოლოდ ცარიელ users ცხრილში.
export const OWNER_LOGIN = 'owner', OWNER_NAME = 'Boss';
async function seedOwner(db, env) {
  const n = await db.prepare('SELECT COUNT(*) AS n FROM users').first('n');
  if (n > 0) return;
  if (!env.APP_PASSWORD) throw new HttpError(503, 'საიტი ჯერ არ არის კონფიგურირებული (APP_PASSWORD).');
  const hash = await hashPassword(env.APP_PASSWORD);
  await db.prepare(`INSERT INTO users (name, login, pw_hash, role, shop) SELECT ?, ?, ?, 'owner', 'both' WHERE NOT EXISTS (SELECT 1 FROM users)`).bind(OWNER_NAME, OWNER_LOGIN, hash).run();
}

// v9: ნაგულისხმევი ჩეკლისტები (ერთხელ; შემდეგ რედაქტირებადია და წაშლილი აღარ დაბრუნდება). ორივე მაღაზიისთვის, მხოლოდ თანამშრომლებისთვის (კურიერისთვის არა).
const DEFAULT_CHECKLISTS = [
  { name: 'გახსნა', due: '10:00', items: [['შუქი და კონდიციონერი'], ['ვიტრინის შემოწმება'], ['ყვავილების წყლის გამოცვლა'], ['მაცივრის ტემპერატურა', 1], ['სალაროს გახსნა'], ['Wolt/Glovo ტაბლეტის ჩართვა']] },
  { name: 'დახურვა', due: '21:00', items: [['ჩამოწერების ჩაწერა'], ['სალაროს დახურვა'], ['დასუფთავება'], ['მაცივარი დახურულია'], ['შუქი და კარი ჩაკეტილია', 1]] },
];
async function seedChecklists(db) {
  // ყველაფერი ერთ batch-ში; ყოველი ჩასმა იცავს meta-ს გასაღები (ბოლოს ისმება), ამიტომ ორი isolate-ის შეჯიბრში დუბლიკატები არ გაჩნდება
  const NOT_SEEDED = `NOT EXISTS (SELECT 1 FROM meta WHERE key = 'checklists_seeded')`;
  const stmts = [];
  DEFAULT_CHECKLISTS.forEach((t, k) => {
    stmts.push(db.prepare(`INSERT INTO checklist_templates (name, shop, weekdays, due_time, roles, sort) SELECT ?, 'both', '0123456', ?, 'owner,manager,florist', ? WHERE ${NOT_SEEDED}`).bind(t.name, t.due, k + 1));
    t.items.forEach(([text, photo], i) => stmts.push(db.prepare(`INSERT INTO checklist_items (template_id, position, text, photo_required) SELECT (SELECT MAX(id) FROM checklist_templates), ?, ?, ? WHERE ${NOT_SEEDED}`).bind(i + 1, text, photo ? 1 : 0)));
  });
  stmts.push(db.prepare(`INSERT OR IGNORE INTO meta (key, value) VALUES ('checklists_seeded', datetime('now'))`));
  await db.batch(stmts);
}


const DEFAULT_SHIFT_PRESETS = [
  { name: 'დილის ცვლა', start: '09:00', end: '15:00' },
  { name: 'საღამოს ცვლა', start: '15:00', end: '21:00' },
  { name: 'სრული დღე', start: '09:00', end: '21:00' },
];
async function seedShiftPresets(db) {
  const NOT_SEEDED = `NOT EXISTS (SELECT 1 FROM meta WHERE key = 'shift_presets_seeded')`;
  const stmts = DEFAULT_SHIFT_PRESETS.map((p, k) => db.prepare(`INSERT INTO shift_presets (name, start_time, end_time, sort) SELECT ?, ?, ?, ? WHERE ${NOT_SEEDED}`).bind(p.name, p.start, p.end, k + 1));
  stmts.push(db.prepare(`INSERT OR IGNORE INTO meta (key, value) VALUES ('shift_presets_seeded', datetime('now'))`));
  await db.batch(stmts);
}

// Bump when SCHEMA changes: a fresh isolate then does one cheap read instead of ~17 DDL writes.
export const SCHEMA_VERSION = '18';

let ready = false;   // ამ isolate-ზე სქემა უკვე შემოწმებულია
let job = null;      // მიმდინარე განახლება: { p, at }
const JOB_MS = 10000;
// ვერსიის შემოწმება სხვა მოთხოვნასთან ერთად, ერთ batch-ში (იხ. _middleware.js), რომ ბაზამდე ცალკე გზა არ დასჭირდეს
export const schemaKnown = () => ready;
export const schemaVersionStmt = db => db.prepare(`SELECT value FROM meta WHERE key = 'schema_version'`);
export function noteSchema(version) { if (version === SCHEMA_VERSION) ready = true; return ready; }
// ერთ isolate-ზე განახლებას ერთი მოთხოვნა აკეთებს, დანარჩენები მის დასრულებას ელოდებიან. თუ ის მოთხოვნა შუაში გაწყდა (ტელეფონმა კავშირი დახურა),
// მისი promise აღარასოდეს სრულდება. ამიტომ (1) waitUntil მას ბოლომდე აცოცხლებს და (2) სხვა JOB_MS-ზე დიდხანს არ ელოდება: თვითონ ამოწმებს და აგრძელებს.
// განახლების ყოველი ნაბიჯი მეორედ გაშვებისასაც უსაფრთხოა (IF NOT EXISTS, OR IGNORE, სვეტის არსებობის შემოწმება).
export async function ensureSchema(env, waitUntil, wait = JOB_MS) {
  if (!env.DB) throw new HttpError(500, 'ბაზა არ არის მიერთებული (D1 binding „DB“).');
  while (!ready) {
    if (!job || Date.now() - job.at >= wait) {
      const mine = job = { at: Date.now(), p: migrate(env).then(() => { ready = true; }).finally(() => { if (job === mine) job = null; }) };
      waitUntil?.(mine.p.catch(() => {}));
      await mine.p;
      return;
    }
    let t; const late = new Promise(r => { t = setTimeout(r, Math.max(1, wait - (Date.now() - job.at))); });
    try { await Promise.race([job.p, late]); } finally { clearTimeout(t); }
  }
}
async function migrate(env) {
  const db = env.DB;
  const cur = await db.prepare(`SELECT value FROM meta WHERE key = 'schema_version'`).first('value').catch(() => null); // meta may not exist yet
  if (cur === SCHEMA_VERSION) return;
  await migrateOrdersNumberNullable(db);
  // Idempotent: CREATE ... IF NOT EXISTS never drops data.
  await db.batch(SCHEMA.map(s => db.prepare(s)));
  await addColumns(db);
  await db.batch([`CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status, date)`, `CREATE INDEX IF NOT EXISTS idx_orders_assignee ON orders(assignee_id)`].map(q => db.prepare(q)));
  await seedOwner(db, env);
  // Seed the default flower list exactly once (an emptied list stays empty).
  const r = await db.prepare(`INSERT OR IGNORE INTO meta (key, value) VALUES ('flowers_seeded', datetime('now'))`).run();
  if (r.meta.changes) {
    await db.batch(DEFAULT_FLOWERS.map(n => db.prepare('INSERT OR IGNORE INTO flowers (name) VALUES (?)').bind(n)));
  }
  await seedChecklists(db);
  await seedShiftPresets(db);
  await db.prepare(`INSERT INTO meta (key, value) VALUES ('schema_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).bind(SCHEMA_VERSION).run();
}

// v4: orders.number becomes optional (NULL allowed; SQLite UNIQUE still blocks duplicate non-empty numbers).
// SQLite can't drop NOT NULL in place, so rebuild orders + order_items in ONE transaction, copying every row.
// order_items is rebuilt first pointing at orders_new, so dropping the old orders table cascades nothing.
async function migrateOrdersNumberNullable(db) {
  const sql = await db.prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'orders'`).first('sql').catch(() => null);
  if (!sql || !/number\s+INTEGER\s+NOT\s+NULL/i.test(sql)) return;
  const [o, i] = await db.batch([db.prepare('SELECT COUNT(*) c FROM orders'), db.prepare('SELECT COUNT(*) c FROM order_items')]);
  await db.batch([
    `PRAGMA defer_foreign_keys = true`,
    `CREATE TABLE orders_new (id INTEGER PRIMARY KEY AUTOINCREMENT, number INTEGER UNIQUE, date TEXT NOT NULL, price REAL, note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')))`,
    `INSERT INTO orders_new (id, number, date, price, note, created_at, updated_at) SELECT id, number, date, price, note, created_at, updated_at FROM orders`,
    `CREATE TABLE order_items_new (id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL REFERENCES orders_new(id) ON DELETE CASCADE, flower_id INTEGER REFERENCES flowers(id), flower_name TEXT NOT NULL, qty INTEGER NOT NULL CHECK (qty > 0))`,
    `INSERT INTO order_items_new (id, order_id, flower_id, flower_name, qty) SELECT id, order_id, flower_id, flower_name, qty FROM order_items`,
    `DROP TABLE order_items`,
    `DROP TABLE orders`,
    `ALTER TABLE orders_new RENAME TO orders`,
    `ALTER TABLE order_items_new RENAME TO order_items`,
    `CREATE INDEX IF NOT EXISTS idx_orders_date ON orders(date)`,
    `CREATE INDEX IF NOT EXISTS idx_items_order ON order_items(order_id)`,
    `CREATE INDEX IF NOT EXISTS idx_items_flower ON order_items(flower_id)`,
  ].map(q => db.prepare(q)));
  const [o2, i2] = await db.batch([db.prepare('SELECT COUNT(*) c FROM orders'), db.prepare('SELECT COUNT(*) c FROM order_items')]);
  if (o2.results[0].c !== o.results[0].c || i2.results[0].c !== i.results[0].c) console.error('orders migration row count mismatch', o.results, i.results, o2.results, i2.results);
}

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export const forbidden = (msg = 'ამ მოქმედების უფლება არ გაქვთ.') => new HttpError(403, msg);
// florist-ს მხოლოდ საკუთარი ჩანაწერის წაშლა შეუძლია (middleware-ი აძლევს scope = 'own'); ძველი ჩანაწერები (created_by NULL) მასზე არ ვრცელდება
export function requireDeleteRight({ data }, createdBy) {
  if (data.scope === 'own' && createdBy !== data.user.id) throw forbidden('სხვის მიერ დამატებული ჩანაწერის წაშლა მხოლოდ Boss-ს შეუძლია.');
}

export const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers } });

// Wraps a handler: ensures schema, converts errors to Georgian JSON errors.
export const handler = fn => async ctx => {
  try {
    await ensureSchema(ctx.env, ctx.waitUntil && (p => ctx.waitUntil(p)));
    return await fn(ctx);
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status);
    console.error(e);
    return json({ error: 'სერვერის შეცდომა. სცადეთ თავიდან.' }, 500);
  }
};

export async function readJson(request) {
  try { return await request.json(); } catch { throw new HttpError(400, 'არასწორი მოთხოვნა.'); }
}

export function parseId(v) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) throw new HttpError(404, 'ჩანაწერი ვერ მოიძებნა.');
  return n;
}

// ავტორი: cb/ub — მომხმარებლის id, cbn/ubn — სახელი (ძველ ჩანაწერებზე null)
const ORDER_SELECT = `SELECT o.id, o.number, o.date, o.price, o.note, o.status, o.assignee_id, au.name AS assignee_name, o.due_at,
  o.customer_name, o.customer_phone, o.recipient_name, o.recipient_phone, o.delivery, o.address, o.due_end, o.paid, o.card_text,
  o.created_by, cu.name AS created_by_name, o.updated_by, uu.name AS updated_by_name
  FROM orders o LEFT JOIN users cu ON cu.id = o.created_by LEFT JOIN users uu ON uu.id = o.updated_by LEFT JOIN users au ON au.id = o.assignee_id`;
// გაყიდვის პასუხი: სტატუსი, შემსრულებელი, ვადა + ავტორი
export const orderOut = ({ assignee_id, assignee_name, due_at, customer_name, customer_phone, recipient_name, recipient_phone, delivery, address, due_end, paid, card_text, ...r }) =>
  ({ ...attrib(r), assigneeId: assignee_id ?? null, assigneeName: assignee_name ?? null, dueAt: due_at ?? null,
    customerName: customer_name ?? '', customerPhone: customer_phone ?? '', recipientName: recipient_name ?? '', recipientPhone: recipient_phone ?? '',
    delivery: delivery ?? null, address: address ?? '', dueEnd: due_end ?? null, paid: paid == null ? null : !!paid, cardText: card_text ?? '' });
// დავალებები (v8). status: todo | doing | done; priority: normal | important | urgent. დრო: due_at — ISO UTC; completed_at/created_at — D1 datetime (UTC) → ISO.
export const TASK_SELECT = `SELECT t.id, t.title, t.description, t.assignee_id, au.name AS assignee_name, t.due_at, t.priority, t.status, t.photo_required,
  t.order_id, o.number AS order_number, t.created_by, cu.name AS created_by_name, t.completed_by, xu.name AS completed_by_name, t.completed_at, t.created_at, t.updated_at,
  (SELECT COUNT(*) FROM task_comments c WHERE c.task_id = t.id) AS comment_count, (SELECT COUNT(*) FROM task_media m WHERE m.task_id = t.id) AS photo_count
  FROM tasks t LEFT JOIN users au ON au.id = t.assignee_id LEFT JOIN users cu ON cu.id = t.created_by LEFT JOIN users xu ON xu.id = t.completed_by LEFT JOIN orders o ON o.id = t.order_id`;
const isoZ = v => v ? String(v).replace(' ', 'T') + 'Z' : null;
export const taskOut = r => ({
  id: r.id, title: r.title, description: r.description, assigneeId: r.assignee_id ?? null, assigneeName: r.assignee_name ?? null,
  dueAt: r.due_at ?? null, priority: r.priority, status: r.status, photoRequired: !!r.photo_required, orderId: r.order_id ?? null, orderNumber: r.order_number ?? null,
  cb: r.created_by ?? null, cbn: r.created_by_name ?? null, doneBy: r.completed_by ?? null, doneByName: r.completed_by_name ?? null, doneAt: isoZ(r.completed_at),
  comments: r.comment_count ?? 0, photos: r.photo_count ?? 0, at: isoZ(r.created_at), upd: isoZ(r.updated_at),
});
// ღია დავალებები + ბოლო 30 დღეში შესრულებულები (ძველი შესრულებულები ბრაუზერს არ ეგზავნება)
export const TASK_RECENT = `WHERE t.status != 'done' OR t.completed_at >= datetime('now', '-30 days')`;
const WRITEOFF_SELECT = `SELECT o.id, o.date, o.reason, o.note, o.created_by, cu.name AS created_by_name, o.updated_by, uu.name AS updated_by_name
  FROM write_offs o LEFT JOIN users cu ON cu.id = o.created_by LEFT JOIN users uu ON uu.id = o.updated_by`;
export const attrib = ({ created_by, created_by_name, updated_by, updated_by_name, ...r }) =>
  ({ ...r, cb: created_by ?? null, cbn: created_by_name ?? null, ub: updated_by ?? null, ubn: updated_by_name ?? null });
// POST/PUT პასუხებისთვის: ავტორი უკვე ცნობილია, ბაზიდან ხელახლა წაკითხვა არ სჭირდება
export const stamp = (user, created) => created
  ? { cb: user.id, cbn: user.name, ub: null, ubn: null }
  : { ub: user.id, ubn: user.name };

// ორივე SELECT ერთ batch-ში მიდის. where იყენებს მხოლოდ o-ს (orders) სვეტებს
export const orderStmts = (db, where = '', binds = []) => [
  db.prepare(`${ORDER_SELECT} ${where} ORDER BY o.date DESC, o.number DESC, o.id DESC`).bind(...binds),
  db.prepare(`SELECT order_id, flower_id, flower_name, qty FROM order_items ${where && `WHERE order_id IN (SELECT o.id FROM orders o ${where})`} ORDER BY id`).bind(...binds),
];
export function ordersFrom([orderRes, itemRes]) {
  const orders = orderRes.results.map(orderOut), byOrder = new Map(orders.map(o => [o.id, (o.items = [], o)]));
  for (const it of itemRes.results) byOrder.get(it.order_id)?.items.push({ flowerId: it.flower_id, name: it.flower_name, qty: it.qty });
  return orders;
}
export const loadOrders = async (db, where, binds) => ordersFrom(await db.batch(orderStmts(db, where, binds)));

// Validates an order payload. Flower names come from the DB later: nameItems(o.items, rows of flowersStmt)
export function parseOrder(body) {
  // Number is optional: empty/missing → NULL (several orders may have no number).
  const raw = body?.number;
  let number = null;
  if (raw !== null && raw !== undefined && String(raw).trim() !== '') {
    number = Number(raw);
    if (!Number.isInteger(number) || number < 1 || number > 1e12) throw new HttpError(400, 'ნომერი არასწორია.');
  }
  const date = validDate(body?.date);
  let price = body?.price;
  if (price === '' || price === undefined) price = null;
  if (price !== null) {
    price = Math.round(Number(price) * 100) / 100;
    if (!Number.isFinite(price) || price < 0) throw new HttpError(400, 'ფასი არასწორია.');
  }
  const note = String(body?.note ?? '').trim().slice(0, 500);
  const items = parseItems(body?.items, 'ძალიან ბევრი ყვავილია ერთ გაყიდვაში.');
  return { number, date, price, note, items };
}

export function validDate(v) {
  const date = String(v || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || isNaN(Date.parse(date + 'T00:00:00Z'))) throw new HttpError(400, 'მიუთითეთ სწორი თარიღი.');
  return date;
}

// Validates [{flowerId, qty}], merges duplicates, resolves names from the DB.
export function parseItems(rawItems, tooMany = 'ძალიან ბევრი ყვავილია ერთ ჩანაწერში.') {
  const raw = Array.isArray(rawItems) ? rawItems : [];
  const merged = new Map();
  for (const it of raw) {
    const fid = Number(it?.flowerId), qty = Number(it?.qty);
    if (!Number.isInteger(fid) || fid < 1 || !Number.isInteger(qty) || qty < 1 || qty > 100000) throw new HttpError(400, 'ყვავილი ან რაოდენობა არასწორია.');
    merged.set(fid, (merged.get(fid) || 0) + qty);
  }
  if (!merged.size) throw new HttpError(400, 'დაამატეთ ერთი ყვავილი მაინც.');
  if (merged.size > 90) throw new HttpError(400, tooMany);
  return [...merged].map(([flowerId, qty]) => ({ flowerId, qty }));
}
export const flowersStmt = (db, items) => db.prepare(`SELECT id, name FROM flowers WHERE id IN (${items.map(() => '?').join(',')})`).bind(...items.map(i => i.flowerId));
export function nameItems(items, rows) {
  const names = new Map(rows.map(r => [r.id, r.name]));
  if (items.some(i => !names.has(i.flowerId))) throw new HttpError(400, 'ერთ-ერთი ყვავილი სიაში აღარ არსებობს. განაახლეთ გვერდი.');
  return items.map(i => ({ flowerId: i.flowerId, name: names.get(i.flowerId), qty: i.qty }));
}
async function validItems(db, rawItems) {
  const items = parseItems(rawItems);
  return nameItems(items, (await flowersStmt(db, items).all()).results);
}

export const WRITE_OFF_REASONS = ['dried', 'damaged', 'other'];

export async function validateWriteOff(db, body) {
  const date = validDate(body?.date);
  const reason = String(body?.reason || '');
  if (!WRITE_OFF_REASONS.includes(reason)) throw new HttpError(400, 'მიუთითეთ ჩამოწერის მიზეზი.');
  const note = String(body?.note ?? '').trim().slice(0, 500);
  const items = await validItems(db, body?.items);
  return { date, reason, note, items };
}

export async function loadWriteOffs(db, where = '', binds = []) {
  const { results } = await db.prepare(`${WRITEOFF_SELECT} ${where} ORDER BY o.date DESC, o.id DESC`).bind(...binds).all();
  const rows = results.map(attrib);
  if (!rows.length) return [];
  const ids = rows.map(o => o.id);
  const items = [];
  for (let i = 0; i < ids.length; i += 90) {
    const chunk = ids.slice(i, i + 90);
    const { results } = await db.prepare(`SELECT write_off_id, flower_id, flower_name, qty FROM write_off_items WHERE write_off_id IN (${chunk.map(() => '?').join(',')}) ORDER BY id`).bind(...chunk).all();
    items.push(...results);
  }
  const byId = new Map(rows.map(o => [o.id, (o.items = [], o)]));
  for (const it of items) byId.get(it.write_off_id)?.items.push({ flowerId: it.flower_id, name: it.flower_name, qty: it.qty });
  return rows;
}

export const isUniqueNumberError = e => /UNIQUE constraint failed: orders\.number/i.test(String(e?.message || e?.cause?.message || e));
export const duplicateNumber = n => new HttpError(409, `№${n} უკვე არსებობს. ჩაწერეთ სხვა ნომერი.`);

export function cleanName(v) {
  const name = String(v ?? '').trim().replace(/\s+/g, ' ').slice(0, 80);
  if (!name) throw new HttpError(400, 'ჩაწერეთ ყვავილის სახელი.');
  return name;
}

// Everything the app needs, in ONE D1 round trip.
export const ALL_COUNT = 7;
export const allStmts = db => [
  db.prepare('SELECT id, name, stock_id FROM flowers WHERE active = 1 ORDER BY id'),
  db.prepare(`${ORDER_SELECT} ORDER BY o.date DESC, o.number DESC, o.id DESC`),
  db.prepare('SELECT order_id, flower_id, flower_name, qty FROM order_items ORDER BY id'),
  db.prepare(`${WRITEOFF_SELECT} ORDER BY o.date DESC, o.id DESC`),
  db.prepare('SELECT write_off_id, flower_id, flower_name, qty FROM write_off_items ORDER BY id'),
  db.prepare(`${TASK_SELECT} ${TASK_RECENT} ORDER BY t.id DESC`),
  db.prepare('SELECT id, name, role FROM users WHERE active = 1 ORDER BY name'),   // შემსრულებლის არჩევა და ავატარები
];
export function allFrom([fl, or, oi, wo, wi, tk, team]) {
  const attach = (rows, items, key) => {
    const by = new Map(rows.map(r => [r.id, (r.items = [], r)]));
    for (const it of items) by.get(it[key])?.items.push({ flowerId: it.flower_id, name: it.flower_name, qty: it.qty });
    return rows;
  };
  return {
    flowers: fl.results,
    orders: attach(or.results.map(orderOut), oi.results, 'order_id'),
    writeoffs: attach(wo.results.map(attrib), wi.results, 'write_off_id'),
    tasks: tk.results.map(taskOut),
    team: team.results,
  };
}
