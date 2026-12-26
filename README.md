# FLOWTRACKER (florist-orders)

Sales log for one flower shop with staff accounts and roles. Cloudflare Pages + Pages Functions + D1 (+ R2 for the media storage).

- `public/` — static site (output directory)
- `functions/_middleware.js` — protects everything except `/login`, `/fonts/*`, `/api/login`, `/api/logout`; checks the session against the DB (user exists, active, session version) and enforces role permissions (`functions/_lib/perm.js`) on every `/api` call
- `functions/api/` — `orders` (GET, POST, PUT/DELETE `/:id`), `flowers` (GET, POST, PUT/DELETE `/:id`), `writeoffs` (ჩამოწერა: GET, POST, GET/PUT/DELETE `/:id`), `bootstrap` (GET: flowers + orders + write-offs in one D1 batch), `login`, `logout`, `me` (GET current user, POST `me/password`), `users` (owner only: GET, POST, PUT/DELETE `/:id`), `backups` (owner only: GET, POST, `/file`), `media` (საცავი: list, upload, `multipart/*` for large files, `/:id/file` with Range, `/:id/thumb`, PATCH note, DELETE)
- `schema.sql` — reference schema; tables are created automatically on the first request

## Current version: one shop, sales, two roles
This section describes the app as it works now. The phase and part sections further down are the development history: they still explain the tables and endpoints, but wherever they mention two shops, managers, couriers or the Kanban board, this section wins.

- **One shop.** Nothing on the screen or in the API mentions a shop. The `shop` columns stay in the database untouched, so older rows keep their value; they are no longer read. New shifts and checklist runs, whose `shop` column is NOT NULL, get the constant from `functions/_lib/shop.js`. A checklist has one run per day; an unticked run left over from the second shop is hidden, a ticked one still shows. A `shop` sent by an old cached client is ignored.
- **Two roles**: `owner` and `florist`. `manager` and `courier` remain only in the old CHECK constraint; such accounts cannot be created and have no rights.
- **Sales („გაყიდვები“).** The table is still called `orders` and the address `/api/orders`. The six stored statuses are shown as three: მოსამზადებელი (`new`, `assembling`, `ready`, `shipped`), გაყიდულია (`delivered`), გაუქმებულია (`cancelled`). An ordinary sale is saved as `delivered` at once. A pre-order („წინასწარი შეკვეთა“) is saved as `new` with a due time and waits under „მოსამზადებელი“ until somebody presses „გაიყიდა“; sold before its day, it moves to today. Only `delivered` rows count in the summary and the day overview.
- **Accounts without a password.** The owner can add a florist with a name and a username only (`pw_hash = 'none'`). Nobody can sign in to such an account until the owner sets a password on „თანამშრომლები“ with „პაროლის დაყენება“.
- **Chat** has one channel, „მთელი გუნდი“, and one conversation per sale. Messages in the former shop channels stay in the database.
- **Automations**: when a sale is recorded or its state changes, notify somebody or create a task.
- The simplification itself changed no schema; the stock link below added one nullable column (v15).

### Florists' points (schema v18)
- **Off until the owner turns it on** („მეტი“ → „ქულები“: first day and price). While `meta.points` is missing, florists see nothing new and checklists are created exactly as before.
- **Rules** (constants in `functions/_lib/points.js`): at most 10 a day. 6 for the checklists of the shift finished on time (3+3 when the shift has two), shared by everybody whose shift covers the deadline (or ends up to 60 minutes before it); a late list gives 1. 2 for a bouquet photo, two a day. Outside the ten: 5 for a task from the owner done by its deadline, 1 if late. Sales, write-offs, chat and tasks people give themselves give nothing, and nothing is ever negative.
- **Nothing is stored per point.** `compute()` derives every point from the existing rows on each read, so an unticked item or a deleted photo corrects itself. Stored: `bouquet_photos`, `point_marks` (`void` = taken back with a reason, `ok` = a late-entered shift confirmed) and `point_months` (approved totals, frozen).
- **Against gaming**: each new list asks for one photo of an item picked at random (`checklist_run_items.spot`); the owner can take a point back for 3 days; a shift a florist writes or changes after its day counts only after the owner confirms it; the same photo file is refused twice; a list ticked only by the owner gives nothing.
- **Money**: the first 14 days are a trial, shown but never paid, and are not carried over. After that points × price of the month. A new price applies from the next month. The owner approves a month once it is over; the app never pays anything.
- **Visibility**: a florist gets only their own data from `GET /api/points`. Points news goes to that florist or to the owner, never to the other florist (the one exception to "everybody hears everything").

### Flowers and stock from FlowApp (read only, schema v15)
- **FlowApp owns the flower list.** The sale and write-off forms offer exactly what FlowApp's own sale form offers: active positions except services, under FlowApp's names, in-stock first with quantities. Whatever is added, renamed or switched off there follows here by itself; there is nothing to map.
- **How**: `GET /api/stock` reads FlowApp and `syncFlowers()` brings our `flowers` table in line. `flowers.stock_id` = FlowApp product id. Rows without it are our own list from before; they stay in the database for old records but are no longer offered. Adding, renaming and deleting flowers here answers 409 while FlowApp is connected.
- **Old records keep the name they were saved with** (`order_items.flower_name`, `write_off_items.flower_name`).
- **Bouquets** are listed last in the sale form. Picking one adds its flowers as ordinary rows and puts the bouquet's name in the note.
- **Where it comes from**: a second D1 binding, `STOCK_DB`, pointing at FlowApp's database (Pages project settings, **production only**; no secret). `functions/_lib/stock.js` is the only file that reads it, with two fixed `SELECT`s; `tests/stock.test.js` checks that. D1 has no read-only bindings, so keep it that way: nothing here may write to FlowApp. Costs and prices are not read at all.
- **Same number as FlowApp**: live batches (`qty_remaining_x10`) minus allocations marked `estimated`. If FlowApp changes how it computes stock, change `STOCK_SQL` too. A sale recorded here does **not** reduce FlowApp's stock.
- **Freshness**: no cache. The forms ask when they open and once a minute while they stay open, and the sale form shows the time. A sale that asks for more than there is gets a warning, never a block; pre-orders and edits get none.
- **FlowApp down** (error or no answer in 4 s → 503): the forms keep the last list and numbers with their time; records save as usual. **No binding** → `connected: false` and the app works with its own list.

## Cloudflare Pages settings
- Framework preset: None · Build command: *(empty)* · Build output directory: `public` · Root directory: *(empty)*
- Bindings: D1 database → variable name `DB`; R2 bucket `florist-orders-media` → variable name `MEDIA` (production and preview); FlowApp's D1 database → variable name `STOCK_DB` (production only, read only)
- Variables (secret): `SESSION_SECRET` (32+ random bytes) and `APP_PASSWORD` (only the *initial* owner password: read once by the v6 migration, never used for login afterwards; the owner can change their password in the app)
- Compatibility date: 2025-10-01 or later

## Tests
No packages needed (Node 22.5+, uses the built-in `node:sqlite`):
```
node --test 'tests/**/*.test.js'
```
`tests/helpers/` runs the real `functions/` code (file routing + `_middleware.js`) against an in-memory D1 look-alike (`fake-d1.js`) and an in-memory R2 (`fake-r2.js`). Each `makeApp()` starts from a fresh copy of the migrated schema. Node prints an "SQLite is experimental" warning; that is expected.

## Local dev
```
npx wrangler pages dev public --d1 DB=florist-local --binding APP_PASSWORD=test --binding SESSION_SECRET=x --compatibility-date=2025-10-01
```

## Performance notes
- The app opens from the last data cached in `localStorage` (`ft:data:v1`) and revalidates in the background with one `/api/bootstrap` call (one D1 batch). The cache is cleared on logout and on any 401.
- Saves, edits and deletes update the UI in place (deletes are optimistic and roll back on error). Tab switches render from memory; a background sync runs at most every 30 s (and on returning to the app after 10 s).
- **The database is far from the phones, so what costs time is each round trip, not the query.** A request should make one trip, a save three (session, read, write):
  - `functions/_lib/preload.js` lists the SELECTs of the frequent GETs; the middleware sends them in one `batch` with the session check (and, on a fresh isolate, the schema version). Handlers get the results in `data.pre` and run the same statements themselves when it is missing. **Only SELECTs may go there**: they run before the session is confirmed, and are dropped when it is not.
  - Creating or changing a sale returns the saved sale and the matching automations from the same batch that writes it. Notifications are written and sent in the background (`broadcast`, `waitUntil`).
  - `tests/speed.test.js` counts the trips.
- **The page opens from the phone** (`public/sw.js`): the HTML shell is the same for everyone and holds no data, so the service worker keeps it with its assets. `/` needs only a validly signed cookie on the server; a revoked session gets 401 from its first `/api` call and goes to the login page. The shell is dropped on sign-out and on any 401.
- **Photos are light and stay on the phone**: chat, task and checklist photos are uploaded together with a small JPEG (≤ 720 px; the last `t` bytes of the body, stored under `t/`, `media.thumb_key`). Lists and bubbles ask for `?s=1` and get the small one, the opened photo is the original; older photos have no small version and come whole. `sw.js` keeps complete photos in `ft-photos-v1` (newest 160), restarts a download that stops for 9 s and never keeps half a file; signing out deletes them.
- **Releasing a frontend change**: bump `?v=N` in index.html and login.html **and** `CACHE` in sw.js to the same number (a test checks). The new worker stores the whole new version first and then takes over; an open page reloads itself only when nothing can be lost (`install.js`), otherwise the next opening shows it.
- `app.js` / `style.css` are requested with `?v=N` and served `immutable` for a year, like the fonts, so **bump `v` in index.html and login.html on every frontend change**. They contain no data and are public so the login page can prefetch them. All data stays behind `/api` auth.
- Schema migration runs once per isolate and only when `meta.schema_version` differs from `SCHEMA_VERSION` in `functions/_lib/db.js` (bump it when the schema changes). One request does it and `waitUntil` keeps it alive; the others wait for it at most 10 s (`JOB_MS`) and then check and continue themselves, so a request cut off halfway cannot leave the rest waiting. Every step must therefore stay safe to run twice (`tests/schema-resume.test.js`).

## Staff accounts and roles (phase 1 of the team workspace)
- **Users table** (`users`, schema v6): `id, name, login (unique, lowercase), pw_hash, role, shop, active, session_ver, created_at, updated_at`. `role` = `owner | manager | florist | courier`; `shop` = `mono` (Mono Flowers) `| friends` (Friends Flower Shop) `| both`. Later phases (status board, tasks, checklists, shifts, dashboard) attach to `users.id`. `shop` sets the default shop filter of the order board; it does not restrict data access.
- **Passwords**: PBKDF2-HMAC-SHA256, 100 000 iterations (the most Workers' WebCrypto allows), random 16-byte salt per user, stored as `pbkdf2-sha256$<iter>$<salt>$<hash>` (iterations live in the string, so they can be raised later). Minimum 8 characters.
- **Sessions**: cookie `__Host-fo_session` = `v2.<userId>.<sessionVer>.<expiry>.<HMAC>` (30 days). On every request the middleware loads the user: if the user is gone/deactivated or `session_ver` differs, the session is dead (401). `session_ver` is bumped on deactivation, on a password reset by the owner and on the user's own password change (the changing device gets a fresh cookie). Old pre-v6 cookies are not accepted: everyone signs in once more.
- **Owner account**: created by the migration with name **მფლობელი**, username **`owner`**, password = the APP_PASSWORD that was active at migration time. Login transition: the login page prefills `owner` (then remembers the last username); while the owner is the ONLY account an empty username also maps to the owner; the old hidden username `florist` (what iPhone/Chrome saved) always maps to the owner and is reserved (nobody else can get it).
- **Rate limiting**: failed logins are recorded per IP (10 per 15 min) and per username (30 per 15 min) in `login_failures`; the own-password-change form uses the same per-user limit. Unknown usernames cost the same CPU as known ones.
- **Attribution**: `orders`, `write_offs`, `media` have nullable `created_by` / `updated_by` (user ids). Old rows stay NULL (shown blank); the API returns `cb/cbn/ub/ubn` (id and name) and the UI shows „დაამატა: …“ (and „შეცვალა: …“ when someone else edited).

### Permissions matrix (enforced server-side in `functions/_lib/perm.js`; deny by default)
| Action | owner | florist |
|---|---|---|
| View sales, flower list, write-offs, summary, media | ✓ | ✓ |
| Create / edit sales, write-offs; upload media | ✓ | ✓ |
| Delete sales, write-offs, media | any | only own (never old rows with created_by NULL) |
| Add a flower to the list | ✓ | ✓ |
| Rename / remove flowers | ✓ | ✗ |
| Manage users (add, edit, deactivate, set password, delete unused) | ✓ | ✗ |
| List, create and download database backups | ✓ | ✗ |
| Day overview, activity log, automations, checklist templates and history | ✓ | ✗ |
| Plan shifts | everyone's | only their own (sees the whole schedule) |
| Copy a week of shifts, edit shift presets | ✓ | ✗ |
| Team chat, notifications (own), own password | ✓ | ✓ |
| Delete a chat message | any | own |

Safeguards: nobody can deactivate, demote or delete themselves, the last active owner cannot be removed, a user who ever created or edited a record can only be deactivated (not deleted) so history keeps the name.

## Order board (phase 2, schema v7)
- **New order columns** (added by guarded `ALTER TABLE`): `status` (`new | assembling | ready | shipped | delivered | cancelled`, labels ახალი / აწყობაშია / მზადაა / გაგზავნილია / ჩაბარებულია / გაუქმებულია), `assignee_id` (users.id), `due_at` (ISO UTC, delivery / ready-by time), `shop` (`mono | friends | NULL`). The `status` column default is `'delivered'`, so every pre-existing order became ჩაბარებულია without any row being rewritten.
- **History**: table `order_history (order_id, kind status|assignee|due|shop, old_val, new_val, user_id, at)`; every create/change by order form or board is recorded and shown in the order dialog (`GET /api/orders/:id/history`). Assignees are stored by name so history stays readable.
- **Board** (`დაფა` tab): Kanban columns, horizontally scrollable on phones, tap buttons to move a card forward (drag-and-drop on desktop). Filters: ჩემი, shop, date (default view hides delivered/cancelled orders whose day is before today; day = local date of `due_at`, else the order date). Orders without a shop show under every shop filter. Users whose shop is `mono` or `friends` start with that shop filtered. Due time: orange within 1 hour, red when overdue (only for non-final orders).
- **Permissions** (server-side, `functions/_lib/orders.js` + `perm.js`): owner/manager everything; florist can change status and take/assign orders to themselves (or release their own); courier sees only `ready` / `shipped` orders and can only move them to `shipped` / `delivered`. `PATCH /api/orders/:id` changes status / assigneeId / dueAt / shop.
- **Summary** and the CSV status column: cancelled orders are not counted in the summary.

## Tasks (phase 3, schema v8)
- **Tables**: `tasks` (title, description, `assignee_id` optional = anyone in the shop, `shop` mono|friends|NULL, `due_at` ISO UTC, `priority` normal|important|urgent, `status` todo|doing|done, `photo_required`, `order_id` → orders ON DELETE SET NULL, `created_by`, `updated_by`, `completed_by`, `completed_at`), `task_comments` (author, text, time) and `task_media` (links a `media` row = R2 photo to a task and optionally to one comment).
- **Photos** reuse the R2 bucket `MEDIA`, `classify/newKey/insertMedia` from `functions/_lib/media.js` and the `media` table (`POST /api/tasks/:id/photos`, photos only, ≤ 25 MB; the browser downsizes to 1600 px first). They are served only through `GET /api/tasks/:id/photos/:mid` and are hidden from the „საცავი“ gallery and its statistics. Deleting a task or comment deletes its photos from R2 as well.
- **Photo proof**: a task with `photo_required` cannot become `done` without at least one photo; the check is part of the same `UPDATE` (no race), for every role. Reopening a task clears `completed_by/at`.
- **Permissions** (server-side, `functions/_lib/tasks.js` + `perm.js`): everybody can read all tasks and comment. owner/manager create, assign, edit and delete anything. florist/courier create tasks only for themselves, change status (and take/release) of tasks assigned to them or unassigned in their shop (a task without a shop counts for everyone; `shop = both` serves both shops), edit only tasks they created for themselves, delete only tasks they created; they delete only their own comments and, until the task is done, their own photos. Starting (`doing`) an unassigned task claims it.
- **API**: `GET /api/tasks[?all=1]` (open + done in the last 30 days; also part of `/api/bootstrap`), `POST /api/tasks`, `GET|PUT|PATCH|DELETE /api/tasks/:id` (PATCH = `status` / `assigneeId` only), `POST /api/tasks/:id/comments`, `DELETE /api/tasks/:id/comments/:cid`, `POST /api/tasks/:id/photos`, `GET|DELETE /api/tasks/:id/photos/:mid`.
- **UI**: the bottom bar has 4 tabs (შეკვეთები, დაფა, დავალებები, მეტი); „მეტი“ opens a sheet with ჩამოწერები, შეჯამება, საცავი. The tasks tab shows a badge with my open tasks (red when one is overdue).

### Recovery
If the owner is locked out: `node scripts/hash-password.mjs` prints a hash for a new password; set it with `wrangler d1 execute florist-orders --remote --command "UPDATE users SET pw_hash='…', session_ver=session_ver+1, active=1 WHERE login='owner'"`.

## Checklists (phase 4, schema v9)
- **Tables**: `checklist_templates` (name, `shop` mono|friends|both, `weekdays` digits 0–6 with 0 = Sunday, optional `start_time` / `due_time` in Tbilisi time, `roles` comma list, `active`, `sort`), `checklist_items` (ordered template items, `photo_required`), `checklist_runs` (one per template + date + shop, a **snapshot** of name/times/roles; `UNIQUE(template_id,date,shop)`), `checklist_run_items` (snapshot items + `checked`, `checked_by`, `checked_at`), `checklist_log` (every check **and** uncheck: who, when) and `checklist_media` (links a `media` row = R2 photo to a run item; hidden from the „საცავი“ gallery like task photos).
- **Lazy daily instances**: the first `GET /api/checklists` (or `/api/bootstrap`) of a Tbilisi day creates the runs for every active template that applies to that weekday, one per shop (`both` = two runs). Only today ± 1 day is ever created. Editing a template rebuilds today's and future runs in which nothing is ticked yet; ticked runs and past days keep their snapshot.
- **Defaults** (seeded once, guarded by `meta.checklists_seeded`, editable): „გახსნა“ (6 items, due 10:00, photo on the fridge temperature) and „დახურვა“ (5 items, due 21:00 – an editable default – photo on „შუქი და კარი ჩაკეტილია“); both shops, every day, roles owner/manager/florist (couriers excluded).
- **Photo proof**: an item flagged `photo_required` cannot be ticked without at least one photo; the rule is part of the same `UPDATE` (no race) and applies to every role. Photos go through the same upload helper as task photos (`storeUploadedPhoto` in `functions/_lib/media.js`, ≤ 25 MB, the browser downsizes to 1600 px).
- **Permissions** (server-side, `functions/_lib/checklists.js` + `perm.js`): owner/manager see and tick everything and manage templates and history; florist/courier only see (and may tick/uncheck, upload photos) runs whose `roles` contain their role and whose shop fits theirs (`both` = any), and only on today ± 1 day (Tbilisi). Invisible runs and items answer 404. Photos: owner/manager may delete any; others only their own, and only while the item is unticked.
- **API**: `GET /api/checklists[?date=]`, `GET /api/checklists/history?days=` (manager), `GET /api/checklists/runs/:id` (with the log), `PATCH /api/checklists/items/:id {checked}`, `POST /api/checklists/items/:id/photos`, `GET|DELETE /api/checklists/items/:id/photos/:mid`, `GET|POST /api/checklists/templates`, `PUT|DELETE /api/checklists/templates/:id` (`?runs=1` also deletes its runs and photos).
- **UI**: „დღის ჩეკლისტები“ on the home and tasks screens has one row per list (deadline, what is left, amber ≤ 60 min before the deadline, red after it, green when done); one tap opens the checklist with large tap targets; „მეტი“ → „ჩეკლისტების ისტორია“ and „ჩეკლისტის შაბლონები“ (owner/manager).

## Shifts (phase 5, schema v10)
- **Tables**: `shift_presets` (editable named time windows, seeded once as „დილის ცვლა“ 09:00–15:00, „საღამოს ცვლა“ 15:00–21:00, „სრული დღე“ 09:00–21:00) and `shifts` (user, shop mono|friends, date in Tbilisi time, start/end `HH:MM` on the same day, optional note). A shift cannot end before or at its start (overnight shifts are not modelled).
- **Permissions** (server-side, `perm.js`): everybody can `GET` the schedule and the presets. The owner creates, edits and deletes anyone's shifts, copies weeks and edits presets. A florist creates (also with `repeat`), edits and deletes **only their own** shifts: `requireOwnShift` compares the shift's `user_id` with the signed-in user (not `created_by`, so a shift the owner entered for a florist counts as theirs), and a florist cannot hand a shift to someone else. Staff who are deactivated cannot be assigned a new shift; an existing shift of a deactivated user can still be edited.
- **Overlap**: two shifts of the same person overlap when their times intersect (a shift ending at 15:00 and one starting at 15:00 do not). The server never blocks an overlap; it returns the conflicting shifts so the UI can warn before and after save. Overlapping chips are highlighted on the grid.
- **Planning**: `POST /api/shifts/repeat` adds the same shift on chosen weekdays in a date range (exact duplicates are skipped). `POST /api/shifts/copy-week {from,to,preview?}` copies one Monday–Sunday week onto another (dates are normalised to Mondays; exact duplicates skipped). `preview: true` reports counts without writing.
- **API**: `GET /api/shifts?from=&to=` (max 90 days; also the presets), `POST /api/shifts`, `PUT|DELETE /api/shifts/:id`, `POST /api/shifts/repeat`, `POST /api/shifts/copy-week`, `GET|POST /api/shifts/presets`, `PUT|DELETE /api/shifts/presets/:id`. `/api/bootstrap` includes `{shifts:{date,today}}` for the „დღეს მუშაობენ“ line.
- **UI**: „მეტი → ცვლების განრიგი“. A weekly grid on wide screens and a day list on the iPhone, where every day shows its shifts at once and has its own „+“; prev/next week; filters „ყველა / ჩემი ცვლები“ and by shop. Owner/manager get quick-add, copy previous week, and editable presets. A compact „დღეს მუშაობენ“ line sits at the top of the tasks tab and the board.
- **Swap / leave requests** („შეცვლის მოთხოვნა“) were skipped: they would need a status workflow (request → approve/reject), a second person for a swap, and notifications, which is a later piece of work rather than a small addition.

## Daily dashboard (phase 6, no schema change — still v10)
- **Who**: owner and manager only, enforced in `perm.js` (`GET /api/dashboard` is `MGR`). Florist and courier get 403; the tab, header button and „მეტი“ item are hidden for them.
- **API**: one endpoint, `GET /api/dashboard?date=YYYY-MM-DD&shop=all|mono|friends` (defaults: today in Tbilisi time, `all`). One D1 `batch` (12 statements) after an optional `ensureRuns` write so today's checklists appear even if nobody opened the tasks tab. Returns orders (count and revenue excluding cancelled, `byStatus` including cancelled, overdue list), write-offs, top flowers sold, tasks (open / overdue / done, grouped by person), checklists with progress, today's shifts, per-employee activity, a same-weekday-last-week comparison, and a 7-day trend.
- **Shop filter honesty**: legacy orders with `shop IS NULL` are counted only under „ყველა“, never silently under Mono or Friends. The payload includes `unassignedOrders` (how many such orders fall on the selected date) so the UI can say so. Write-offs have no shop column and are returned only when `shop=all`. Tasks with `shop IS NULL` mean both shops and are included in a specific shop filter. Shifts and checklist runs always have a shop.
- **Dates**: the selected `date` is a Tbilisi calendar day. Overdue orders are those still open whose `due_at` is before now (when viewing today or a future day) or before the end of that Tbilisi day (when viewing the past) — not limited to orders whose `date` is that day. „Delivered today“ for staff rows comes from `order_history` (`kind=status`, `new_val=delivered`) in the Tbilisi day window, not from the order's current status. Checklist ticks counted on the staff row come from `checklist_log` (`action=check`) in the same window.
- **UI and navigation**: the existing 4-tab bar (შეკვეთები, დაფა, დავალებები, მეტი) is unchanged. A fifth tab would be too tight on a 390 px iPhone and would shift the bar for florists and couriers who must not see the dashboard. Instead, „დღის მიმოხილვა“ is the landing view for owner/manager (couriers still land on the board); it is the first item in „მეტი“; and a header chart button is always one tap away. Date prev/next (default today) and shop chips (ყველა / Mono / Friends). Overdue orders, overdue task titles and checklists open the existing dialogs. The 7-day revenue trend is a small inline SVG (no chart library).

## Photo protection and daily backups (part 3 of the redesign, no schema change — still v10)
- **Linked photos stay behind their own rules.** Photos that belong to a task or a checklist item (`task_media`, `checklist_media`, listed in `LINK_TABLES` in `functions/_lib/media.js`) are invisible to the shared gallery address: `GET /api/media/:id/file|thumb`, `PATCH`, `PUT /thumb` and `DELETE /api/media/:id` answer 404 for them. They are reachable only through `/api/tasks/:id/photos/:mid` and `/api/checklists/items/:id/photos/:mid`, which check who may see or delete them. Before, a florist could delete a proof photo of a finished task through `DELETE /api/media/:id`, and anyone could open any task or checklist photo by id. A future owner table (e.g. chat) must be added to `LINK_TABLES`.
- **Thumbnails**: `PUT /api/media/:id/thumb` is allowed only for the uploader or owner/manager.
- **Daily backup, no setup**: the first signed-in request of each Tbilisi day claims the day in `meta.backup_day` (conditional upsert, so only one request wins) and dumps the whole D1 database in the background (`waitUntil`) as gzipped JSON into the existing R2 bucket under `backup/`: `backup/daily/YYYY-MM-DD.json.gz` (last 30 kept), `backup/monthly/YYYY-MM.json.gz` (the copy taken on the 1st, last 12 kept), `backup/manual/…` (owner's button, last 10 kept). The dump is one D1 `batch`, so it is a consistent snapshot. `login_failures` rows are not copied. The last result (ok / error, size, rows) is kept in `meta.backup_status`. A day with no visits has no changes, so it needs no copy. D1 Time Travel (30 days, point-in-time) still exists on top of this.
- **Owner UI**: „თანამშრომლები“ page → „სარეზერვო ასლები“: last result, the newest copies with a download button, and „ასლის ახლავე შექმნა“. API: `GET /api/backups`, `POST /api/backups`, `GET /api/backups/file?key=backup/…` (owner only; the key must match `backup/(daily|monthly|manual)/…json.gz`). A backup contains password hashes, so treat downloaded files like the database itself.
- **Restore** into a new, empty database (never over the live one), then point the Pages `DB` binding at it:
  ```
  node scripts/backup-to-sql.mjs flowtracker-daily-2026-12-12.json.gz > restore.sql
  npx wrangler d1 create florist-orders-restore
  npx wrangler d1 execute florist-orders-restore --remote --file restore.sql
  ```
  Photos and videos are not inside the backup; they stay in R2 under `m/` and `t/` and match by the restored `media` rows.

## New navigation and „დღეს“ screen (part 1 of the redesign, no schema change — still v10)
- **Bottom bar**: დღეს · შეკვეთები · დავალებები · მეტი (part 2 adds ჩატი). „შეკვეთები“ holds both the board and the list with the new-order form, switched by a segmented control at the top („დაფა“ / „სია და ახალი“); the last choice is remembered in `localStorage` (`ft:ov`). Couriers always get the board.
- **„დღეს“** is everyone's landing screen, built only from data already loaded by `/api/bootstrap` (no new endpoint): a greeting with the Tbilisi weekday and date, quick buttons for a new order (not for couriers) and a new task, who works today, a red line when something of mine is overdue, „ჩემი შეკვეთები“ (open orders assigned to me whose day is today or earlier, by delivery time, with the next-status button; for couriers: orders ready or on the way), up to five unassigned orders of my shop with „ავიღებ“, „ჩემი დავალებები“ (open, due today, overdue or without a date) and the day's checklists. Owner/manager also see a „მაღაზია დღეს“ card (today's orders, open, overdue, unassigned, overdue tasks) linking to „დღის მიმოხილვა“, which stays in „მეტი“ and in the header.

## Team chat (part 2 of the redesign, schema v11)
- **Channels**: „მთელი გუნდი“ (everyone, couriers included), „Mono Flowers“ and „Friends Flower Shop“ (people of that shop, people with shop „both“, owner and manager). **Order threads** (`order:<id>`): one conversation per order, opened from the order card („საუბარი“). Couriers see an order thread only while the order is ready or shipped, same as the board. Tasks keep their own comments as their conversation, so there is no second thread for tasks.
- **Tables** (v11): `chat_messages` (channel, author, text, edited/deleted time; deletion is soft so the conversation keeps its order), `chat_media` (photos, max 4 per message, same R2 bucket; they never appear in „საცავი“ and are served only to people who can see the conversation), `chat_mentions`, `chat_reads` (my last read message per conversation).
- **Unread**: messages from others newer than my read marker, last 30 days. An order thread counts only if I'm involved (assignee, wrote there, or was mentioned); others still appear in the list without a count. A red „@“ count means someone mentioned me. The ჩატი tab shows the total.
- **Mentions**: type `@` and pick a person; the list offers only people who can see that conversation.
- **Live updates** without extra services: an open conversation asks for new and changed messages every 3 s (`?after=<last id>&since=<server time>`), the list every 10 s while open and every 30 s in the background.
- **Deleting an order** also deletes its thread and the thread's photos. A person who wrote or was mentioned in chat can only be deactivated, not deleted.
- **Endpoints**: `GET /api/chat`, `GET|POST /api/chat/messages`, `PATCH|DELETE /api/chat/messages/:id`, `POST /api/chat/messages/:id/photos`, `GET /api/chat/messages/:id/photos/:mid`, `POST /api/chat/read`.

## Full order card (part 4 of the redesign, schema v12)
- **New order fields** (added with guarded `ALTER TABLE … ADD COLUMN`, nothing is rewritten): customer name and phone, recipient name and phone, delivery type (`delivery` | `pickup` | NULL = not said), address, end of the delivery window (`due_end`, ISO; must be after `due_at` and within 24 h; it is cleared when the delivery time moves and no new end is sent), paid flag (NULL = not marked, so old orders never show as unpaid), card text.
- **Old clients are safe**: `PUT /api/orders/:id` changes only the new fields present in the body, so an older cached app can't wipe them. `PATCH` also takes `paid` (not for couriers); paid changes go to the order history.
- **Couriers** get the recipient, phone, address, window and paid flag, but not the customer's name/phone or the card text (the server blanks them).
- **UI**: a „მომხმარებელი და მიტანა“ card in the order form (მიტანა / თვითგატანა / არ ვიცი), the window end next to the delivery time, address and „გადასახდელია“ on board, list and „დღეს“ cards, a details block in the order dialog with tap-to-call phones, the address opening in Google Maps and a one-tap paid toggle, search by name, phone, address, note or card text, and the new columns in the CSV export.

## Notifications (part 5 of the redesign, schema v13)
- **New table** `notifications` (user, kind, title, body, link, actor, created/read time). Everything is created on the server, and nobody is notified about their own action.
- **Who gets what**:
  - an order or task assigned to you;
  - a status change on an order you created or are assigned to;
  - an order turning „მზადაა“ that is not a pickup → the active couriers of that shop (all couriers when the order has no shop), with the address;
  - your task done by someone else → you, as its creator;
  - a comment on a task you created or are assigned to;
  - an @mention in chat (editing the message updates the text, deleting it removes the notification).
- **Clean-up**: deleting an order or a task deletes its notifications (and the order thread's mentions). On each first-page read, read notifications older than 60 days and any older than 120 days are removed for that user.
- **API**: `GET /api/notifications[?before=<id>]` → `{items, more, unread}`, 30 per page, own only. `POST /api/notifications/read` with `{ids:[…]}` or `{all:true}`.
- **UI**: a bell in the header with the unread count, refreshed every minute while the page is visible; the list opens the order, the task or the chat, and has „ყველა წაკითხულია“.
- Who gets what, and phone notifications: see „Everyone hears about everything“ at the end, which replaces the list above.

## Calendar (part 6 of the redesign, no schema change)
- **„მეტი“ → „კალენდარი“**: a month grid starting on Monday. Each day shows the number of orders (red when one is late), a dot for tasks due that day and a dot for shifts.
- Orders sit on their delivery day (`dueAt`), or on the order date when no delivery time is set; cancelled orders are left out. Tasks sit on their due day. Shifts are read once per month from `GET /api/shifts?from=&to=` (the 42-day grid, within the 90-day limit).
- Tapping a day lists that day's orders (with the same quick buttons as on „დღეს“), tasks and shifts. „ჩემი“ narrows it to what is assigned to me or created by me, and my own shifts. „+ შეკვეთა ამ დღეს“ opens the order form with that date filled in.
- Everything else comes from data the app already has, so the calendar adds no server endpoints.
- `tests/frontend-wiring.test.js` checks without a browser that every `#id` the app looks up exists and every „მეტი“ item has a screen.

## Activity log (part 7 of the redesign, no schema change)
- **„მეტი“ → „აქტივობა“** (owner and manager): one Tbilisi day at a time, newest first, grouped by hour, with a person picker and a filter (all, orders, tasks, other).
- `GET /api/activity?day=YYYY-MM-DD[&user=<id>]` builds the list from records that already exist: order history (created, status, assignee, delivery time, shop, paid), tasks created and done, task comments, write-offs, checklist ticks and shift changes. So past days show up straight away, and nothing extra is written on each action.
- Each source is its own SELECT and all go in one `batch`: **D1 refuses a compound SELECT with more than 5 terms**, which plain SQLite allows, so `tests/helpers/fake-d1.js` refuses it too.
- At most 500 entries per day are returned; picking one person narrows it. Traces of a deleted order or task go with it, because their history is deleted with them.

## Automations (part 8 of the redesign, schema v14)
- **„მეტი“ → „ავტომატიზაციები“** (owner and manager): simple „როცა … → მაშინ …“ rules for orders, at most 50.
  - **When**: a new order is created, or an order's status becomes X. Optionally only for one shop and/or only for delivery or pickup orders.
  - **Then**: assign a person (only when the order has nobody yet), notify a person, or create a task linked to the order (optional assignee; due now, in N minutes, or at the order's delivery time).
- Each rule runs **at most once per order** (`automation_fired`), so moving a status back and forth doesn't repeat it. A rule's action never triggers another rule, so rules can't loop. Rules for a turned-off person are skipped. A failing rule is logged and never breaks saving the order.
- Assignments made by a rule show as „ავტომატიზაცია“ in the order history and the activity log. Deleting a rule keeps the tasks and assignments it already made.
- Not included yet: time-based rules (for example "not ready 30 minutes before delivery"). Cloudflare Pages has no scheduler, so they would need a separate scheduled Worker, which is a new service and waits for the owner's go-ahead.
- API (owner/manager): `GET/POST /api/automations`, `PUT/DELETE /api/automations/:id` (`PUT {active}` alone just switches a rule on or off).

## Simpler screens (no schema or API change)
This section replaces what the older sections above say about tabs, „დღეს“ and the menu.
- **Bottom bar**: გაყიდვები · ჩამოწერა · მეტი, plus a „＋ გაყიდვა“ button. The screen title sits in the header, so the pages have no headings or „უკან“ links of their own.
- **გაყიდვები** is the landing screen and takes in the former „დღეს“: today's total (opens the report), „მოსამზადებელი“, my due tasks, the day's checklists in one line, then sales by day. Period, totals and CSV are behind the button next to the search field. While searching or filtering only the results show.
- **Sale form**: flowers in stock are buttons; a tap adds the flower and puts the cursor in its quantity. Bouquets and flowers that are out of stock are under „თაიგული ან სხვა“. The date shows only for „სხვა დღეს“ and the time only for „წინასწარი“. Client, delivery, payment and number stay in „კლიენტი და მიტანა“.
- **ჩამოწერა** uses the same flower buttons; date and note are folded.
- **მეტი**: one „ანგარიში“ (period, and one day for the owner), then team screens. Rare owner screens are under „იშვიათად საჭირო“. No feature was removed.

## No page zoom on phones
Three layers, because iOS treats them differently: the viewport limit (`maximum-scale=1, user-scalable=no`) works in the Home Screen app and stops the zoom on focusing a field, but Safari ignores it for a pinch; `touch-action: pan-x pan-y` on every element stops pinch and double tap while scrolling keeps working; `gesturestart` is cancelled as a fallback. Fields are at least 16 px. An opened task, checklist or chat photo has its own pinch and drag.

## Everyday polish (no schema or API change)
- **Quantity without the keyboard**: tapping a flower adds it and shows 2, 3, 5, 10, 15, 20 under it (`QUICK`); holding − or + repeats. Tapping the number still opens the keyboard.
- **Keyboard**: `--kb` is how much the on-screen keyboard covers (from `visualViewport`); the save bar, chat box and dialogs stay above it. Return in a sale or write-off field closes the keyboard and does not save.
- **Dialogs** rise from the bottom on phones; the title with the close button and the action row stay in view.
- **Undo**: after „გაიყიდა“ or „გაუქმება“ the message has a „დაბრუნება“ button for six seconds. Messages shown while a dialog is open appear inside it, otherwise the backdrop would cover them.
- **States**: one line when there is no internet, one line when an unfinished sale is reopened, „ფასი არ წერია“ on a sale without a price. Leaving an edit returns to the same place in the list.
- Small grey text has a contrast of at least 4.5:1 in both themes (tested), and touch targets are 44 px. The login page no longer fills in a user name on a new device.

## Everyday polish, round 3 (no schema change)
- **Failed is not empty**: a screen that could not load says so and has „თავიდან ცდა“ (`failed(key, retry, message)`); it never shows „nothing here“ or another day's numbers.
- **Checklists**: a row says when only the photo is missing. Finishing a list shows a short message.
- **Shifts**: today comes first and past days of the week are folded. A new shift is prefilled with that person's last hours (`shFill`); hours typed by hand are kept. The screen refreshes every 15 s.
- **Points need shifts**: Boss sees which day has none and a button to add them.
- **After midnight** an app left open moves to the new day (`dayTurn`), including the write-off date, unless the date was picked by hand.
- **მეტი** is ordered by how often things are used; phone settings and rare owner screens are last.

## A florist can give a task to the owner (no schema change)
A florist's new task goes to themselves (default) or to an active owner; the form lists only those, and `POST /api/tasks` refuses anyone else. The owner gets the usual „ახალი დავალება მოგენიჭათ“ notification and sees it among their own tasks; the florist finds it under „ყველა“ and may delete it, as any task they created. Changing the performer of an existing task stays with the owner.

## The owner is shown as „Boss“
Everywhere people read the app, the `owner` role is called „Boss“ (`ROLE_KA`, the refusal messages, the name of a new database's first account). The role key, the login name and permissions are unchanged. Where an account's name equals its role label the label is not repeated (`nameRole`). Entries in `order_history` keep the name as it was when they were written.

## Everyone hears about everything (schema v16)
- **Rule**: every active owner and florist gets every event except their own actions, in the bell and on the phone. `broadcast()` in `functions/_lib/notify.js` is the only place that writes notifications.
- **Events**: sale new / status / edited / paid / deleted; write-off new / changed / deleted; shift new / changed / deleted (repeat and copy-week send one message); task new / status / edited / photo / comment / deleted; every chat message; a checklist when its last item is ticked; new files in storage. Saving without a change sends nothing. Several photos within ten minutes make one message.
- **Limits**: a checklist meant only for the owner is not announced to florists. Client names, phones and addresses never go into the text, because it shows on a locked phone. The person concerned sees a personal title („თქვენი ცვლა შეიცვალა“).
- **Chat on the phone** reads like an ordinary message: the title is the sender's name and the body only the text (`pushTitle`). In a sale's conversation the title also names the sale: „Mariami · გაყიდვა №12“, or its date when it has no number. The „from FLOWTRACKER“ line is added by iOS. The bell keeps its own titles.
- **Bell**: reading a chat marks its messages read in the bell too. Deleting a sale, task or message removes its older notifications.
- **Phone** (`functions/_lib/push.js`, `/api/push`, `public/push.js`, `public/sw.js`): Web Push with VAPID and aes128gcm on WebCrypto, no dependency. The payload also follows the Declarative Web Push format. Table `push_subs` holds one row per device; a subscription stops with the session (password change, deactivation), on sign-out, on turning it off, and when the push service answers 404/410. Only the known push services are accepted as addresses. The table's rows stay out of backups.
- **Secret**: `VAPID_KEY` in Cloudflare Pages (production), a P-256 private key as JWK JSON. Without it the phone part is off and hidden, and the bell works as usual. A new key makes each phone subscribe again on its next opening.
- **iPhone**: works only in the app opened from the Home Screen (iOS 16.4+), and iOS asks for permission only after a tap. The offer appears by itself there (seven days after „მოგვიანებით“, three times at most) and is always in მეტი → „შეტყობინებები ტელეფონზე“. In Safari it points to the install steps first.
