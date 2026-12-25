-- florist-orders D1 schema. The app also creates these automatically on the
-- first request (functions/_lib/db.js), so running this file is optional:
--   npx wrangler d1 execute <DB_NAME> --remote --file=schema.sql
CREATE TABLE IF NOT EXISTS flowers (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT    NOT NULL UNIQUE,
  active     INTEGER NOT NULL DEFAULT 1,          -- 0 = removed from the list, kept for old orders
  stock_id   TEXT,                                -- FlowApp product id; NULL = from our own list before FlowApp was connected
  created_at TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS orders (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  number     INTEGER NOT NULL UNIQUE,             -- shop order number, entered by hand
  date       TEXT    NOT NULL,                    -- YYYY-MM-DD
  price      REAL,                                -- GEL, optional
  note       TEXT    NOT NULL DEFAULT '',
  created_at TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_orders_date ON orders(date);

CREATE TABLE IF NOT EXISTS order_items (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id    INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  flower_id   INTEGER REFERENCES flowers(id),
  flower_name TEXT    NOT NULL,                   -- name snapshot
  qty         INTEGER NOT NULL CHECK (qty > 0)
);
CREATE INDEX IF NOT EXISTS idx_items_order  ON order_items(order_id);
CREATE INDEX IF NOT EXISTS idx_items_flower ON order_items(flower_id);

CREATE TABLE IF NOT EXISTS write_offs (            -- ჩამოწერა: wasted / damaged flowers
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  date       TEXT    NOT NULL,                    -- YYYY-MM-DD
  reason     TEXT    NOT NULL DEFAULT 'other' CHECK (reason IN ('dried','damaged','other')),
  note       TEXT    NOT NULL DEFAULT '',
  created_at TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_write_offs_date ON write_offs(date);

CREATE TABLE IF NOT EXISTS write_off_items (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  write_off_id INTEGER NOT NULL REFERENCES write_offs(id) ON DELETE CASCADE,
  flower_id    INTEGER REFERENCES flowers(id),
  flower_name  TEXT    NOT NULL,                  -- name snapshot
  qty          INTEGER NOT NULL CHECK (qty > 0)
);
CREATE INDEX IF NOT EXISTS idx_wo_items_wo     ON write_off_items(write_off_id);
CREATE INDEX IF NOT EXISTS idx_wo_items_flower ON write_off_items(flower_id);

CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE IF NOT EXISTS login_failures (
  ip TEXT NOT NULL,
  ts INTEGER NOT NULL                              -- unix ms
);
CREATE INDEX IF NOT EXISTS idx_login_failures ON login_failures(ip, ts);

-- v5: საცავი (ფოტო/ვიდეო); ფაილები R2-შია (MEDIA), აქ მხოლოდ მეტამონაცემები
CREATE TABLE IF NOT EXISTS media (id INTEGER PRIMARY KEY AUTOINCREMENT, r2_key TEXT NOT NULL UNIQUE, thumb_key TEXT, filename TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL DEFAULT 0, kind TEXT NOT NULL CHECK (kind IN ('photo','video')), note TEXT NOT NULL DEFAULT '', width INTEGER, height INTEGER, duration REAL, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE INDEX IF NOT EXISTS idx_media_kind ON media(kind, id);

-- v6: staff accounts. login is stored lowercase; session_ver is bumped on deactivation / password change (invalidates sessions).
CREATE TABLE IF NOT EXISTS users (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT    NOT NULL,
  login       TEXT    NOT NULL UNIQUE,
  pw_hash     TEXT    NOT NULL,                    -- pbkdf2-sha256$<iterations>$<salt>$<hash>
  role        TEXT    NOT NULL CHECK (role IN ('owner','manager','florist','courier')),
  shop        TEXT    NOT NULL DEFAULT 'both' CHECK (shop IN ('mono','friends','both')),
  active      INTEGER NOT NULL DEFAULT 1,
  session_ver INTEGER NOT NULL DEFAULT 1,
  created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT    NOT NULL DEFAULT (datetime('now'))
);
-- v6: attribution (nullable; old rows stay NULL). Added by the app via ALTER TABLE ... ADD COLUMN:
--   orders.created_by / orders.updated_by, write_offs.created_by / write_offs.updated_by,
--   media.created_by / media.updated_by   (INTEGER REFERENCES users(id))
-- v7 (order board): orders.status TEXT NOT NULL DEFAULT 'delivered' (new|assembling|ready|shipped|delivered|cancelled),
--   orders.assignee_id INTEGER REFERENCES users(id), orders.due_at TEXT (ISO UTC), orders.shop TEXT (mono|friends|NULL).
--   Added by the app via guarded ALTER TABLE; existing orders therefore read as 'delivered'.
CREATE TABLE IF NOT EXISTS order_history (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  kind     TEXT NOT NULL,                       -- status | assignee | due | shop
  old_val  TEXT, new_val TEXT,
  user_id  INTEGER REFERENCES users(id),
  at       TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_order_history_order ON order_history(order_id, id);
-- v8 (tasks): tasks / task_comments / task_media; photos live in the existing media table + R2 bucket MEDIA.
CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
  assignee_id INTEGER REFERENCES users(id),                          -- NULL = anyone in the shop
  shop TEXT CHECK (shop IN ('mono','friends')),
  due_at TEXT,                                                       -- ISO UTC
  priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('normal','important','urgent')),
  status TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo','doing','done')),
  photo_required INTEGER NOT NULL DEFAULT 0,
  order_id INTEGER REFERENCES orders(id) ON DELETE SET NULL,
  created_by INTEGER REFERENCES users(id), updated_by INTEGER REFERENCES users(id),
  completed_by INTEGER REFERENCES users(id), completed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status, due_at);
CREATE INDEX IF NOT EXISTS idx_tasks_assignee ON tasks(assignee_id);
CREATE INDEX IF NOT EXISTS idx_tasks_order ON tasks(order_id);
CREATE TABLE IF NOT EXISTS task_comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id),
  body TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_task_comments_task ON task_comments(task_id, id);
CREATE TABLE IF NOT EXISTS task_media (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  comment_id INTEGER REFERENCES task_comments(id) ON DELETE CASCADE,  -- NULL = attached to the task itself
  media_id INTEGER NOT NULL UNIQUE REFERENCES media(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_task_media_task ON task_media(task_id);

-- ===== phase 4: checklists (schema v9) =====
CREATE TABLE IF NOT EXISTS checklist_templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  shop TEXT NOT NULL DEFAULT 'both' CHECK (shop IN ('mono','friends','both')),
  weekdays TEXT NOT NULL DEFAULT '0123456',                          -- digits, 0 = Sunday
  start_time TEXT, due_time TEXT,                                    -- HH:MM Tbilisi, optional
  roles TEXT NOT NULL DEFAULT 'owner,manager,florist',
  active INTEGER NOT NULL DEFAULT 1, sort INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER REFERENCES users(id), updated_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS checklist_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  template_id INTEGER NOT NULL REFERENCES checklist_templates(id) ON DELETE CASCADE,
  position INTEGER NOT NULL, text TEXT NOT NULL, photo_required INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_checklist_items_tpl ON checklist_items(template_id, position);
CREATE TABLE IF NOT EXISTS checklist_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  template_id INTEGER REFERENCES checklist_templates(id) ON DELETE SET NULL,
  date TEXT NOT NULL, shop TEXT NOT NULL CHECK (shop IN ('mono','friends')),
  name TEXT NOT NULL, start_time TEXT, due_time TEXT, roles TEXT NOT NULL,   -- snapshot of the template
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (template_id, date, shop)
);
CREATE INDEX IF NOT EXISTS idx_checklist_runs_date ON checklist_runs(date);
CREATE TABLE IF NOT EXISTS checklist_run_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER NOT NULL REFERENCES checklist_runs(id) ON DELETE CASCADE,
  position INTEGER NOT NULL, text TEXT NOT NULL, photo_required INTEGER NOT NULL DEFAULT 0,
  checked INTEGER NOT NULL DEFAULT 0, checked_by INTEGER REFERENCES users(id), checked_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_checklist_run_items_run ON checklist_run_items(run_id, position);
CREATE TABLE IF NOT EXISTS checklist_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER NOT NULL REFERENCES checklist_runs(id) ON DELETE CASCADE,
  item_id INTEGER NOT NULL REFERENCES checklist_run_items(id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK (action IN ('check','uncheck')),
  user_id INTEGER REFERENCES users(id), at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_checklist_log_run ON checklist_log(run_id, id);
CREATE TABLE IF NOT EXISTS checklist_media (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER NOT NULL REFERENCES checklist_run_items(id) ON DELETE CASCADE,
  media_id INTEGER NOT NULL UNIQUE REFERENCES media(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_checklist_media_item ON checklist_media(item_id);

-- ===== phase 5: shift schedule (schema v10) =====
CREATE TABLE IF NOT EXISTS shift_presets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL, start_time TEXT NOT NULL, end_time TEXT NOT NULL,
  sort INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER REFERENCES users(id), updated_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS shifts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  shop TEXT NOT NULL CHECK (shop IN ('mono','friends')),
  date TEXT NOT NULL, start_time TEXT NOT NULL, end_time TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_by INTEGER REFERENCES users(id), updated_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_shifts_date ON shifts(date, shop);
CREATE INDEX IF NOT EXISTS idx_shifts_user ON shifts(user_id, date);

-- ===== florists' points (schema v18; also checklist_run_items.spot INTEGER NOT NULL DEFAULT 0; settings in meta, key 'points') =====
CREATE TABLE IF NOT EXISTS bouquet_photos (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id), date TEXT NOT NULL, name TEXT NOT NULL,
  media_id INTEGER NOT NULL UNIQUE REFERENCES media(id) ON DELETE CASCADE, hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_bouquet_photos_date ON bouquet_photos(date, user_id);
CREATE TABLE IF NOT EXISTS point_marks (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL CHECK (kind IN ('list','photo','task','shift')), ref INTEGER NOT NULL, mark TEXT NOT NULL CHECK (mark IN ('void','ok')),
  date TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '', created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE (user_id, kind, ref)
);
CREATE INDEX IF NOT EXISTS idx_point_marks_date ON point_marks(date);
CREATE TABLE IF NOT EXISTS point_months (
  month TEXT NOT NULL, user_id INTEGER NOT NULL REFERENCES users(id),
  lists INTEGER NOT NULL, photos INTEGER NOT NULL, tasks INTEGER NOT NULL, points INTEGER NOT NULL, price INTEGER NOT NULL, amount INTEGER NOT NULL,
  approved_by INTEGER REFERENCES users(id), approved_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY (month, user_id)
);
