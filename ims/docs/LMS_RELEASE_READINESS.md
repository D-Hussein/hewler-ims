# LMS release readiness — final audit

Audit date: 2026-10-23 · Branch `claude/ecstatic-gauss-mewcf3` · Base `e5744ec`
(original system) · Audited head `d6bbb8f` (shared on GitHub) + local fix commit(s) made
during this audit (not pushed — see §9).

All tests below ran in throwaway `DATA_DIR`s with **synthetic** data only. No production
database or real student data was touched (none exists in this checkout: no `data/`,
no `.env`).

## 0. Verdict

| Classification | Status |
|---|---|
| Ready for a pilot (staff + a small group of test students, YouTube links + manually pasted Meet links) | **YES — جاهز للاختبار التجريبي** |
| Ready for production | **NO** — see §8 for what is missing |
| Not ready | — |

Why not production: the real external integrations (Bunny Stream, automatic Google Meet)
are unverified, real YouTube/Meet playback and joining from a phone were never observed,
CI has never run on GitHub (§1.4), and the restore procedure has only been exercised
in a test environment, not rehearsed by the operator on the production server.

## 1. Git & security audit

### 1.1 Branch and remote state
- Local branch `claude/ecstatic-gauss-mewcf3` = `origin/claude/ecstatic-gauss-mewcf3` =
  `d6bbb8f` at the start of the audit (clean working tree, nothing untracked).
- Remote refs: `main` = `e5744ec` (untouched), task branch = `d6bbb8f`. Nothing merged.
- 11 task commits on the remote (phase 0 → 9 + one doc commit), linear on top of `e5744ec`.

### 1.2 What changed since the base
- 59 file changes in the shared range: 33 files added, 26 modified, **0 deleted**.
- Pre-existing files modified (15): `.env.example`, `CLAUDE.md`, `README.md`, `db/db.js`,
  `public/index.html`, `public/js/api.js`, `public/js/app.js`, `routes/classes.js`,
  `routes/courses.js`, `routes/meStudent.js`, `routes/meTeacher.js`,
  `routes/students.js`, `server.js`, `tests/helpers.js`, `utils/audit.js`.
  `package.json`/`package-lock.json` unchanged in the shared range (no new dependency).
- Database (`db/db.js`): **no line removed**; no `DROP`, `RENAME`, `DELETE`, `UPDATE` or
  data-rewriting statement added to startup. Additions only: 4 columns
  (`courses.delivery_mode`, `courses.content_status`, `courses.access_after_close`,
  `lessons.video_asset_id`) and 16 tables (`course_modules`, `lessons`,
  `lesson_attachments`, `video_assets`, `lesson_progress`, `quizzes`, `quiz_questions`,
  `quiz_attempts`, `quiz_answers`, `lesson_posts`, `lesson_post_revisions`,
  `notifications`, `live_sessions`, `live_attendance`, `live_join_log`) + indexes.
- No `DELETE FROM` in any new route/util (the LMS never hard-deletes).

### 1.3 Secrets scan of the shared history (every commit, not just current files)
- Paths ever committed in the range: none matching `.env`, `data/`, `*.db*`,
  `.jwt-secret`, `initial-admin-password.txt`, `pw.txt`, `tok.txt`, `server.pid`, keys
  or credential files. Only `.env.example` (placeholders only:
  `JWT_SECRET=replace-this-with-a-long-random-string`, all LMS variables commented out
  with empty values).
- Added patch lines scanned (8,050): 0 JWTs, 0 private-key blocks, 0 Google OAuth
  secrets/API keys/refresh tokens, 0 AWS keys, 0 GitHub tokens, 0 bcrypt hashes, 0
  32+-char hex literals, 0 secret-like assignments outside tests. Commit messages: clean.
- Test fixtures contain only obviously synthetic values for local mocks
  (`test-api-key`, `test-secret`, `good-refresh`, `token-secret`, `tok`).
- **Unshared local object (documented, no action needed on GitHub):** during phase 2 a
  commit (`9f4cd1e`) accidentally contained four scratch files of a throwaway demo
  server — a process id, a temp-folder path, a generated demo admin password and a JWT
  signed with that demo server's own random secret. It was amended **before the first
  push**; `git branch -r --contains 9f4cd1e` is empty and it is not an ancestor of the
  remote head, so it was never shared. The demo server, its temp data folder and its
  signing secret no longer exist, so neither value can authenticate anywhere. It
  survives only as an unreachable object in this container's local reflog. Values are
  not reproduced here. No rotation needed (nothing real was exposed).
- Environment: `CLOUDSDK_AUTH_ACCESS_TOKEN` exists in this build sandbox. It belongs to
  the sandbox tooling, **not** to the institute, was not used, and its value was not read.
- `.gitignore` verified with `git check-ignore`: `.env`, `.env.*` (except
  `.env.example`), `data/**` (DB, attachments, `.jwt-secret`, backups),
  `initial-admin-password.txt`, `*.db-wal`, `CLAUDE.local.md`,
  `.claude/settings.local.json` — all ignored.

### 1.4 Other security / quality findings
- `npm audit --omit=dev`: **0 vulnerabilities**.
- **CI never runs on GitHub (pre-existing):** the workflow is at
  `ims/.github/workflows/test.yml`, but GitHub only reads `.github/workflows/` at the
  repository root (`hewler-ims/`). GitHub lists 0 workflows and 0 runs for this repo.
  The README's "tests run automatically on GitHub" is therefore not true today.
  Not changed in this audit (it cannot be verified without a push). Proposed fix: move
  the file to `/.github/workflows/test.yml` with `defaults: run: working-directory: ims`
  and `cache-dependency-path: ims/package-lock.json`.
- Missing HTTP security headers (pre-existing): only `x-powered-by: Express` is sent; no
  CSP, `X-Frame-Options`/`frame-ancestors`, HSTS or `Referrer-Policy`. Recommended at
  the reverse proxy (Caddy/nginx) — no dependency needed.
- Server log of the role-matrix run contained no stack traces; client errors never
  include stacks/SQL (existing global error handler).

## 2. Tests executed and results

| # | Test | Result |
|---|---|---|
| T1 | `npm test` (Node 22.22.0) — 164 tests / 31 suites incl. the original 32 regression tests | **164 pass, 0 fail**, exit 0 |
| T2 | Same suite on **Node 20.20.0** after a clean `npm ci` in a separate copy (CI matrix 20 & 22) | **160/160 pass** (run before the backup tests were added; with the shared node_modules built for Node 22 the native module cannot load on 20 — environment issue, not code) |
| T3 | Upgrade from a database created by the ORIGINAL code (§3) | **identical** |
| T4 | Role matrix: every route of the 7 LMS/course routers (87 routes) × {anonymous, student, teacher, staff, admin} where access must be refused, + raw upload without auth | **211 checks, 0 failures** (401 anonymous; 403 wrong role) |
| T5 | End-to-end user journey in a real Chromium (desktop + 390 px phone), synthetic accounts (§6) | **25/25 steps pass** |
| T6 | Backup while running → tamper detection → refuse non-empty target → restore → boot restored copy → identical balances + byte-identical attachment (`tests/backup.test.js`) | **4/4 pass** |
| T7 | UI check of the changed backup text (Users page), desktop + phone | no overflow, no console errors |

## 3. Migration test (old version → new version)

Method (scripted, synthetic data): the original code `e5744ec` was checked out in a
separate worktree, started on an empty `DATA_DIR`, and filled through **its own API**:
staff account, 3 courses (monthly/one-time), 2 teachers (multi-teacher class), 5
students (general %/fixed range discounts, a per-course discount, a withdrawal, an
archived student), 8 enrolments across previous and current month, 3 payments, 3 class
pay budgets, 3 attendance sessions (9 records), a teacher payment, an expense, an exam
with results, a teacher note, a schedule slot and a closed class with pass/fail
results. Then 33 API outputs were captured (students list, each student profile and
invoice, teachers + payroll, classes + ledgers + pay history, payments, teacher
payments, expenses, accounts summary, dashboard, archive, schedule, exam, attendance,
student and teacher portals) and a SHA-256 of every row of all 20 original tables
(original columns only). The NEW code was then started on the same files and everything
re-captured.

| Check | Result |
|---|---|
| 33 API outputs: every pre-existing value | **0 differences** (only new fields such as `course_delivery_mode` appear) |
| 20 original tables, row hashes over original columns | **0 tables changed** |
| Student balances (due/balance) | سالم 165/145 · عمر 112.5/102.5 · ليلى 237.5/137.5 · هدى 40/40 — unchanged |
| Teacher payroll (due/paid) | 47.5/30 and 27.5/0 — unchanged |
| Accounts all-time (revenue/payroll/expenses/profit) | 130/30/80/50 — unchanged |
| Dashboard outstanding | 425 → 425 |
| Audit log rows | 8 → 8 (upgrade writes nothing) |
| Second boot on the migrated DB | clean, no errors |

On the new version, creating a student, teacher, on-site course, enrolment and payment,
logging in with each role and the role boundaries are exercised by the regression suite
(T1) and the journey (T5, step 12: the student's fee = the course fee).

## 4. Backups

Finding: the in-app backup (`GET /api/admin/backup`, admin only) checkpoints the WAL and
downloads the **database only**. Lesson attachments (`DATA_DIR/attachments/`) were not
covered by any backup path, and the Users page claimed the file contains "everything".

Fix implemented (minimal, no dependency, nothing existing changed in behaviour):
- `npm run backup [-- --out <dir>]` (`scripts/backup.js`): consistent online snapshot
  through the SQLite backup API (safe while the server runs), copy of every attachment,
  `manifest.json` with size + SHA-256 per file, row counts, attachments referenced vs
  present, and the **names** (never values) of the environment variables in use.
  Excludes secrets (`.env`, `.jwt-secret`, `initial-admin-password.txt`) by design.
- `npm run restore -- <backup> --to <new empty dir>` (`scripts/restore.js`): refuses a
  non-empty target (never overwrites live data), verifies every checksum before writing
  anything, refuses unexpected paths in the manifest, runs `PRAGMA integrity_check`.
- Users page text corrected to say the download is database-only and to point to
  `npm run backup`. README §6 and `docs/LMS_SETUP.md` updated (cron example now uses
  `npm run backup`).
- Verified by T6 (restore exercised in a test environment only).

Necessary non-secret configuration: there is none outside Git (`.env.example` documents
every variable). The secret `.env` must be kept separately (password manager); without
the same `JWT_SECRET` a restored system only forces everyone to log in again.

## 5. Real external integrations

### 5.1 Bunny Stream — **NOT VERIFIED (blocked)**
- No Bunny credentials exist in this environment (no `BUNNY_*` variables, no `.env`).
  None were invented and no settings were changed.
- Independently of credentials, this build sandbox cannot reach `video.bunnycdn.com` or
  `iframe.mediadelivery.net` (connection refused by the network policy).
- What *is* proven: request shapes, upload signature, signed playback URL format and
  expiry computation, status mapping, retry/failure handling, no secret in responses or
  logs, browser tus upload — **all against a local mock only**, which does not count as
  a real integration test.
- Code-level facts: video files are never accepted by the app (attachment whitelist has
  no video types; uploads go browser → Bunny directly); the API key never leaves the
  server.
- Steps for the operator (test library, non-sensitive clip): set `BUNNY_STREAM_*` per
  `docs/LMS_SETUP.md`; enable embed token authentication in the library; upload a clip
  through 🎬; confirm `ready`; watch it as an enrolled student; copy the iframe URL,
  wait past `BUNNY_STREAM_PLAYBACK_TTL`, confirm it fails; open the lesson as a student
  of another course (expect 404); confirm nothing video-sized appeared in `data/`;
  grep the server log for the API key (expect nothing); delete the test video in Bunny.

### 5.2 YouTube / Vimeo
- Links are parsed to an id and embedded (`youtube-nocookie.com`, `player.vimeo.com`);
  the embed is only returned to students with access to the lesson.
- Real playback **not observed**: the sandbox blocks both hosts.
- Protection, stated in UI and docs: an unlisted YouTube video and a Vimeo link are
  **not protected** — anyone with the link can watch and re-share it. Vimeo can be
  restricted to the institute's domain on paid plans (configured on Vimeo).

### 5.3 Google Meet — manual link mode partially verified; automatic mode **NOT VERIFIED**
- No institute Google OAuth client/refresh token in this environment; none invented.
  `meet.google.com` is blocked by the sandbox (`googleapis.com` is reachable, which does
  not help without credentials).
- Verified for real (platform side): creating a lesson with a pasted Meet link, only
  eligible students see it, the link is returned only inside the join window,
  unenrolled/other-class/withdrawn students get 404 from UI and API, reschedule and
  cancel, manual attendance, and the join button opening the Meet URL in a new tab
  with `opener` cleared on a phone-sized browser (T5 step 11). **The Meet page itself
  never loaded** (blocked), so joining a real meeting, guest access without a Google
  account and the waiting room are untested.
- Automatic creation/patch/delete through the Calendar API: tested against a mock only.
- Automatic attendance from Google: not implemented (by design; see `LMS_SETUP.md` §3).
- No real invitation or notification was sent anywhere (the platform never adds
  attendees; notifications are in-app only).
- Steps for the operator: create an institute-owned OAuth client + refresh token
  (`LMS_SETUP.md` §3); create one automatic lesson; check event + Meet link + id in the
  institute calendar; reschedule and cancel it; open the link from a student phone,
  once signed in to Google and once not, with "host must admit" on.

## 6. End-to-end journey (T5)

Fresh isolated database; accounts: admin, teacher, a second teacher, an enrolled student,
an unenrolled student. Steps marked *(UI)* were performed by clicking in Chromium.

| Step | Result |
|---|---|
| 1 Admin creates an online course *(UI)*; teacher/student refused (403) | pass |
| 2 Teacher adds module + 3 lessons + YouTube video *(UI)*; other teacher 403/404; student 403 | pass |
| 3 Teacher imports a CSV curriculum *(UI)* → module 2 created as draft, invisible to the enrolled student | pass |
| 4 Scheduled lesson (3 days ahead) *(UI)*; quiz created *(UI)*; module 2 gated by the quiz *(UI)* | pass |
| 5 Student enrolled | pass |
| 6 Student opens the available lesson on a phone; player iframe points at the YouTube embed (playback itself not verifiable here); "after previous" lesson unlocks after completion | pass |
| 7 Scheduled lesson refused in UI and by API (403); unenrolled student gets 404 for lesson and course; module 2 locked (403) | pass |
| 8 Quiz started *(UI)* — no answer key in the browser payload; passed *(UI)*; module 2 opens | pass |
| 9 Question *(UI)* → teacher notified → teacher reply *(UI)* → visible to student, status "answered"; outsider 404; other teacher cannot moderate | pass |
| 10 Teacher schedules a live lesson with a Meet link *(UI)*; student sees it with link; outsider sees nothing and join → 404; other teacher 404 | pass |
| 11 Join from a phone-sized browser opens the Meet URL in a new tab | pass — **not a real meeting** |
| 12 No console errors / no overflow on the phone; student fee portal intact (due = 50); admin progress report = student view (1 completed, 3 started, 5 lessons) | pass |

Defect found during this run: none in the system. One journey expectation was wrong
(it assumed 2 completed lessons where the student had completed 1 and only opened the
second); corrected to assert the true value and cross-check with the student's own view.

## 7. Defects found and fixed during the audit
1. **Lesson attachments not included in any backup** → `npm run backup` / `npm run
   restore` with checksums and integrity check (§4). Tested (T6).
2. **Misleading backup text** in the Users page ("everything") → corrected.

Found, documented, **not** changed (pre-existing, outside LMS scope or needs a push to
verify): CI workflow location (§1.4); missing security headers (§1.4).

## 8. Remaining risks and required actions before production

Required before production:
1. Fix CI location (§1.4) and see a green run on GitHub for Node 20 and 22.
2. Decide the video strategy. With YouTube/Vimeo only: accept and communicate that
   links are not protected, and watch one lesson video on a student phone. With Bunny:
   complete §5.1 on a test library.
3. Live lessons: run one real Meet lesson from a student phone (§5.3) — with the manual
   link mode at minimum; complete the automatic-mode checklist only if it will be used.
4. Production configuration: strong `JWT_SECRET`, `NODE_ENV=production`,
   `APP_TIMEZONE=Asia/Damascus`, HTTPS reverse proxy with security headers, `data/`
   permissions (`PROJECT_HISTORY.md` checklist).
5. Schedule `npm run backup -- --out <off-server location>` and **rehearse one restore
   on the server** (`npm run restore` into a new folder, boot it on another port, log in).
6. Take a backup of the current production database before deploying; the upgrade is
   additive (§3), rollback = previous code + that backup.
7. Pilot with a small group (one course, one teacher, a few students) before opening
   to everyone.

Residual risks (accepted or to monitor):
- YouTube/Vimeo links and Meet links can be re-shared; Meet host admission is the gate.
- No per-teacher storage quota for attachments (20 MB per file); monitor disk use.
- Notifications and join logs grow without pruning (small rows; review yearly).
- Login throttling and the reminder loop are per process (single-instance deployment).
- Private questions are visible to every teacher of the course, not only the student's
  own class teacher (documented policy).
- The audit scripts used for T3/T4/T5 live outside the repository (one-off evidence);
  the repeatable parts are covered by `npm test`.

## 9. Push / merge status
- No push and no merge were performed during this audit (as instructed). `main` is
  untouched. The backup fix and this report are local commits on the task branch,
  ahead of `origin/claude/ecstatic-gauss-mewcf3`; they need the owner's go-ahead to be
  pushed.
