# Hewlêr Institute Management System (معهد هولير)

Management system for a training institute in Al-Hasakah, Syria: students, teachers,
courses/classes, attendance, exams, fees & payments, teacher payroll, expenses, schedule,
student/teacher self-service portals, public welcome page. Goal: grow into an official
platform including online lessons (see docs/ROADMAP.md).

**Always reply to the user in Arabic.** Code, comments, commits and docs stay in English.
UI text is Arabic (RTL).

## Commands
- `npm install` · `npm start` (http://localhost:4000) · `npm test` (must pass before any task is "done")
- `npm run admin:list | admin:reset -- <user> | admin:create -- <user>` — terminal-only admin recovery
- `npm run check:attendance` (read-only report) / `fix:attendance` (applies, backs up first)
- `npm run backup [-- --out <dir>]` (DB snapshot + lesson attachments + study media + marketing assets + checksummed manifest, no secrets) / `npm run restore -- <backup> --to <new empty dir>`
- `node --check <file>` for a quick syntax check

## Stack & layout (no build step)
Node ≥20 + Express + better-sqlite3 · vanilla JS SPA with hash routing · JWT auth.
- `server.js` — mounts routes, CORS, body limit (2mb), SPA fallback, global error handler
- `db/db.js` — schema + additive migrations (`ensureColumn`, `CREATE TABLE IF NOT EXISTS`), first-admin bootstrap, exports `{ db, initDb, dataDir }`
- `middleware/auth.js` — `requireAuth` (JWT + `password_version` check), `requireRole`
- `routes/*.js` — one file per area; `meTeacher.js` / `meStudent.js` = portals; `public.js` = the only unauthenticated data (student count)
- `utils/` — `dates.js` (billing engine), `discounts.js` (per-course discount resolver), `payroll.js`, `validate.js`, `clock.js` (APP_TIMEZONE), `audit.js`, `loginThrottle.js`, `accounts.js`, `secret.js`
- `public/js/app.js` — the frontend core (~2.8k lines); accounts page in `public/js/accounts.js`; `public/css/style.css` (app) + `welcome.css` (landing page)
- `tests/` — `node:test` suite; each run uses a temp `DATA_DIR`, never `./data`
- Deep history, decisions and known limitations: `docs/PROJECT_HISTORY.md` (read when relevant, not every task)
- Online learning (LMS): plan + per-phase log `docs/ONLINE_LEARNING_IMPLEMENTATION_PLAN.md`, external setup `docs/LMS_SETUP.md`.
  Routes `curriculum.js` / `quizzes.js` / `discussions.js` / `live.js` (staff+teachers), `learn.js` (students), `notifications.js`;
  access engine `utils/lmsAccess.js` (every student content request goes through it); frontend `public/js/lms.js` + `public/css/lms.css`
- Study tools: guide `docs/STUDY_TOOLS.md`. Routes `study.js` / `practice.js` / `assignments.js` (students), `studyManage.js` /
  `practiceManage.js` / `assignmentsManage.js` (staff+teachers), `media.js` (signed links); logic in `utils/flashcards.js`,
  `utils/practice.js`, `utils/assignments.js`, `utils/media.js`, `utils/points.js`; scheduler `public/js/fsrs.js` (shared
  server/browser); frontend `public/js/study.js`, `practice.js`, `assignments.js`, `offline.js` (IndexedDB + outbox),
  `native.js` (Android reminders), `public/sw.js`, `public/css/study.css`. Android app: `../mobile/` (Capacitor), built by
  `../.github/workflows/android.yml`
- Content marketing (admin+staff): guide `docs/MARKETING.md`. Routes `marketing.js` (+ `marketingFiles.js`, signed links);
  logic `utils/marketing.js` (sources, prompts, validation), `utils/ai.js` (OpenAI-compatible text), `utils/aiImage.js`
  (Cloudflare images), `utils/reel.js` (ffmpeg reels, DB-backed queue), `utils/mktFiles.js`, `utils/ffmpeg.js`; frontend
  `public/js/marketing.js`, `public/js/mkt-render.js` (canvas templates), `public/css/marketing.css`

## Domain rules (non-obvious — do not change without asking)
- **Monthly billing**: enrolment month prorated by week `(5-week)/4`; later months full; withdrawal month mirrored `week/4`; same-month enrol+withdraw `max(0, w+e-1)`. Class closure or withdrawal stops billing.
- **Discounts**: a student has a general discount (percent/fixed; always or month range). A per-course discount (`student_course_discounts`) **replaces** the general one for that course only — never stacks. Every billing path must go through `discountSource()` + `discountForMonth()`; never read `students.discount_*` directly for billing.
- **Payroll**: class budget per month ÷ *planned* sessions = per-lesson rate × sessions each teacher taught. Missing budget/planned sessions → `unconfigured` warning, never a silent 0.
- **Nothing is hard-deleted**: students/teachers/courses/classes are archived (`archived_at`) and restorable. Working lists exclude archived rows; financial/history queries include them.
- **Attendance**: a student exists in a session only within their enrolment window. Teachers may record *today* only (server-enforced). Statuses: present/late/absent.
- **Calendar day vs instant**: "today"/"this month" come from `utils/clock.js` (APP_TIMEZONE); timestamps are UTC ISO.
- Student API: own free-text note is `notes`; teacher notes are `teacherNotes` (a past bug overwrote notes — keep them separate).
- **Accounts**: expense items are a tree (`expense_categories.parent_id`); an item's total always includes its whole sub-tree; items are deleted only when empty; `expenses.category` (free text) is a historical label — reports use `category_id`. Assets (`assets`) never enter profit. Payment/expense edits keep the student fixed and are audited (before/after).
- **Study tools**: a practice answer key never reaches a student before that question is answered (and never goes into
  the offline pack). Teachers see per-student results ONLY for assignments; plain practice shows them aggregates. Points
  are per course, credited once per (reason, ref); no leaderboards/streaks/badges. Media: image ≤300 KB, audio ≤1 MB,
  student quota 50 MB, served only via signed expiring links. Offline reviews sync idempotently by `clientId`.
- **Marketing**: the AI writes words, the canvas templates draw every image (Arabic never comes from an image model).
  Never send student data to an AI provider — only the source content staff chose. AI and ffmpeg are optional; every
  feature must degrade to manual design without them.
- **LMS access**: students reach content only via `/api/learn` + `studentLessonAccess()` (404 = must not know it exists, 403 = locked). Teachers manage only courses of classes they teach. Correct quiz answers never go to a student before submission. Videos are never stored locally (provider reference only).

## Security invariants (never weaken)
- No hardcoded secrets/passwords; production refuses to boot without a strong `JWT_SECRET`.
- Authorization is enforced server-side on every route; hiding a button is never protection.
- Every interpolated value in HTML goes through `esc()`. Validate input server-side (`utils/validate.js`).
- Changing a password bumps `password_version` (ends other sessions). QR cards use random `card_token`, never ids.
- Sensitive actions write to `audit_log` (append-only, never store passwords). Errors to clients never include stacks/SQL.

## Working rules
- Never read, edit or commit `.env`, `data/`, `*.db`, `initial-admin-password.txt`, `.jwt-secret`.
- Schema changes are additive only (new tables/columns). Never drop/rename columns or rewrite data in startup code.
- No new npm dependency without asking first. Keep diffs focused; don't refactor unrelated code.
- New business rule or bug fix ⇒ add/extend a test in `tests/`. Run `npm test` before reporting done.
- UI changes: verify desktop **and** mobile (≤720px), RTL, and that elements are actually visible (clipping bugs happened twice).
- Prefer editing existing patterns over inventing new ones. Ask when a requirement is ambiguous.

## Known gotchas
- Global `.field label { display:block }` outranks single-class selectors — raise specificity.
- Children of flex containers are blockified (`inline-flex` computes as `flex`).
- Welcome page must not use `href="#..."` anchors (they trigger the hash router).
- Use `history.replaceState(...)` for logout/redirects; `location.hash = ""` fires a late `hashchange`.
- Schedule cards have duration-based heights: anything inside them must fit or be pinned (see `.tg-has-actions`).
- External runtime deps: Google Fonts and the QR library (cdn.jsdelivr.net) — offline use breaks QR rendering. KaTeX is
  vendored in `public/vendor/katex` (no CDN); the Tajawal font for canvas exports in `public/vendor/fonts/tajawal`.
- Frontend modules hook into each other through globals (`studyLoadQueue`, `studySubmitReview`, `renderStudyHome`,
  `window.STUDY_*`); `boot()` runs on DOMContentLoaded so every script is loaded first. New script → add it to
  `index.html` AND to the shell list in `public/sw.js`.
