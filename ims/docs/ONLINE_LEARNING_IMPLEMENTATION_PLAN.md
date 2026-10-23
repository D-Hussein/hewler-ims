# Online Learning (LMS) — Specification & Implementation Plan

Living document. Updated at the end of every phase with what was actually done and
actually tested. Legend used throughout:

- **[found]** — verified by reading the existing code.
- **[proposed]** — design for new work.
- **[unverified]** — cannot be confirmed until tested against a real external service.

Location: `ims/docs/ONLINE_LEARNING_IMPLEMENTATION_PLAN.md` (the project's docs live in
`ims/docs/`, next to `PROJECT_HISTORY.md` and `ROADMAP.md`).

---

## 1. Current system (Phase 0 findings)

### 1.1 Repository & Git state at start [found]
- Repo root `hewler-ims/`, application in `hewler-ims/ims/`.
- Branch `claude/ecstatic-gauss-mewcf3` (tracks `origin/claude/ecstatic-gauss-mewcf3`), also `main`.
- One commit: `e5744ec Initial import: Hewler Institute system`. Working tree clean — no
  uncommitted or untracked user changes to protect.
- Remote `origin` exists. Push policy for this task: **no automatic push** (see §12).

### 1.2 Stack [found]
- Node ≥ 20, Express 4, better-sqlite3 11 (SQLite, WAL, `foreign_keys = ON`), bcryptjs,
  jsonwebtoken, cors, dotenv. No build step.
- Frontend: vanilla JS SPA (`public/js/app.js`, ~2.9k lines, hash router), `api.js` fetch
  wrapper with `Authorization: Bearer` token from `localStorage`. Arabic, RTL.
- Auth: JWT (12h) carrying `id, role, linkedTeacherId, linkedStudentId, pv`;
  `middleware/auth.js` checks signature + `password_version` per request;
  `requireRole(...)`. No cookies → CSRF is not applicable (token is sent explicitly);
  CORS is same-origin by default.
- Roles: `admin` (everything), `staff` (admin surface minus user accounts/audit/backup),
  `teacher` (portal `/api/me/teacher`, only classes in `class_teachers`), `student`
  (portal `/api/me/student`, only own record).
- Errors: global handler hides stacks/SQL, returns Arabic message + ref id.
- Audit: `utils/audit.js` append-only `audit_log`.
- Time: `utils/clock.js` — calendar days in `APP_TIMEZONE`, instants in UTC ISO.
- Body limit 2 MB JSON.

### 1.3 Data model [found]
```
courses (id, name, description, fee, fee_type one_time|monthly, duration, status active|inactive, archived_at)
  └─ classes (id, name, course_id, teacher_id, schedule, room, capacity, status active|closed, closed_at, archived_at)
       ├─ class_teachers (class_id, teacher_id)            ← teacher ↔ class assignment (many-to-many)
       ├─ class_students (class_id, student_id, enrolled_at, withdrawn_at)  ← enrolment
       ├─ schedule_slots, attendance_sessions/records, exams/exam_results, class_monthly_pay
       └─ payments.class_id/month
students (… status active|inactive, archived_at, discount_*, card_token)
teachers (… status, archived_at)
users (username, role, linked_teacher_id, linked_student_id, password_version)
```
Key facts that shape the LMS design:
- **Enrolment and teacher assignment live at the class (cohort) level**, not the course
  level. A course can have several classes.
- Nothing is hard-deleted (archive via `archived_at`); schema changes are additive only
  (`ensureColumn`, `CREATE TABLE IF NOT EXISTS`).
- Existing `exams` are offline exams graded by the teacher (score grid). They stay as is.
- No notification system, no file storage, no external integrations exist yet.

### 1.4 Tests & local run [found]
- `npm test` → `node --test`; `tests/helpers.js` spawns the real server on a random port
  with a temporary `DATA_DIR` (never touches `./data`), reads the generated admin password.
- Baseline at start: **32 tests, 32 pass, 0 fail** (Node 22.22.0, run in this session).
- CI: `.github/workflows/test.yml` (Node 20 & 22, `npm ci && npm test`).
- Local run: `npm install && npm start` → http://localhost:4000.

### 1.5 Features that must keep working (regression scope)
Students (CRUD, archive/restore, photos, ID card/QR), teachers, courses, classes (roster,
multi-teacher, close, withdraw), weekly schedule (conflict detection), attendance (teacher
today-only), exams & results, payments (duplicate guard), billing/discount engine, teacher
payroll, expenses/accounts, dashboard, users/roles, password versioning, login
throttling, audit log, archive page, portals, public stats. All are covered by
`tests/regression.test.js`; it must stay green after every phase.

### 1.6 Project constraints that bind this work [found in CLAUDE.md]
- Additive schema only; never rewrite data at startup.
- **No new npm dependency without asking the owner.** → All features below are designed
  with zero new dependencies (Node built-ins: `crypto`, `fs`, `stream`, global `fetch`).
  ZIP import therefore is deferred (would need a dependency or a hand-written unzip).
- `esc()` for every interpolated value; server-side validation; audit sensitive actions.
- UI must work on desktop and ≤720 px, RTL.

---

## 2. Requirements (from the owner's brief)
1. On-site and Online course types. 2. Recorded online courses. 3. Video lessons.
4. Curriculum: modules → lessons → attachments. 5. Progressive unlocking by admin/teacher
rules. 6. Quizzes, grading, progress tracking. 7. Per-lesson questions/comments/replies.
8. Live lessons with Google Meet. 9. Scheduling meetings, visible to enrolled students.
10. Access control, attendance and notifications within available means.

---

## 3. Role experiences [proposed]

**Admin / staff** (existing sidebar): Courses page shows type badge and a
"المنهاج" (curriculum) button per course → curriculum editor (modules, lessons, videos,
attachments, release rules, publish), import, quizzes & grading, discussions moderation,
live sessions, progress report.

**Teacher** (portal): new "المحتوى التعليمي" view listing the courses of the classes
assigned to them → same curriculum editor (restricted server-side to those courses),
quiz grading, unanswered questions, live sessions + attendance.

**Student** (portal): new "دروسي" view: enrolled courses with progress bar → course page
with module/lesson outline showing locked/unlocked state and reason → lesson page (video,
attachments, mark complete, discussion) → quizzes → live sessions with join button.
Notification bell for replies / new questions / live-session changes.

---

## 4. Database design [proposed]
All tables are new except two additive column sets on `courses`. Every FK is explicit;
soft deletion uses `archived_at`; progress/answers are never cascaded away by content
edits because content is archived, never deleted.

```sql
-- Phase 1
ALTER TABLE courses ADD delivery_mode TEXT NOT NULL DEFAULT 'onsite';  -- onsite | online
ALTER TABLE courses ADD content_status TEXT NOT NULL DEFAULT 'draft';  -- draft | published (curriculum visibility to students)
ALTER TABLE courses ADD access_after_close INTEGER NOT NULL DEFAULT 0; -- keep content access after a class closes

-- Phase 2
course_modules (id, course_id FK, title, description, position, status draft|published,
                release_at, prerequisite_quiz_id, import_key, created_at, updated_at, archived_at)
                UNIQUE(course_id, import_key) WHERE import_key IS NOT NULL
lessons (id, module_id FK, title, description, position, duration_minutes,
         status draft|published, release_mode immediate|manual|scheduled|after_previous,
         manually_unlocked, available_at, tags, video_asset_id FK, import_key,
         created_by, created_at, updated_at, archived_at)
         UNIQUE(module_id, import_key) WHERE import_key IS NOT NULL
lesson_attachments (id, lesson_id FK, kind file|link, title, original_name, stored_name,
                    mime, size_bytes, sha256, url, created_by, created_at, archived_at)

-- Phase 4
video_assets (id, course_id FK, provider youtube|vimeo|bunny, external_id, status
              pending|uploading|ready|failed, title, duration_seconds, error, attempts,
              created_by, created_at, updated_at)

-- Phase 6
lesson_progress (student_id, lesson_id, started_at, completed_at, last_activity_at,
                 PRIMARY KEY(student_id, lesson_id))

-- Phase 7
quizzes (id, course_id FK, module_id FK NULL, title, description, pass_percent,
         max_attempts, time_limit_minutes, show_answers after_submit|never,
         status draft|published, created_at, updated_at, archived_at)
quiz_questions (id, quiz_id FK, type mcq|true_false|text, prompt, options_json,
                correct_json, points, position, archived_at)
quiz_attempts (id, quiz_id, student_id, attempt_no, started_at, deadline_at,
               submitted_at, status in_progress|submitted|graded, score, max_score,
               percent, passed, UNIQUE(quiz_id, student_id, attempt_no))
quiz_answers (attempt_id, question_id, answer_json, is_correct, points_awarded,
              graded_by, graded_at, feedback, PRIMARY KEY(attempt_id, question_id))

-- Phase 8
lesson_posts (id, lesson_id FK, author_user_id, author_role, parent_id FK NULL,
              kind question|comment|reply, body, status open|answered|resolved,
              pinned, created_at, updated_at, edited_at, deleted_at, deleted_by)
notifications (id, user_id, type, title, body, link, created_at, read_at)

-- Phase 9
live_sessions (id, course_id FK, class_id FK NULL, title, description, starts_at (UTC),
               timezone, duration_minutes, mode manual|google, meet_url,
               google_event_id, status scheduled|cancelled, published, join_window_minutes,
               created_by, created_at, updated_at, cancelled_at)
live_attendance (session_id, student_id, status present|late|absent, source manual|google,
                 recorded_by, recorded_at, PRIMARY KEY(session_id, student_id))
```
Indexes on every FK used for lookups (`course_id`, `module_id`, `lesson_id`,
`student_id`, `user_id, read_at`, `starts_at`).

**Deletion/archiving policy.** Modules, lessons, attachments, quizzes and questions are
archived (`archived_at`), never deleted, once they exist; a lesson/quiz that has student
progress or attempts can only be archived (unpublished items with no history may also
only be archived — one rule, no exceptions). Student progress, attempts and answers are
never deleted by any endpoint.

**Migration & rollback.** All migrations run in `initDb()` via `CREATE TABLE IF NOT
EXISTS` / `ensureColumn` — idempotent, additive, no data rewrite. Rollback = deploy the
previous code: older code ignores the new tables/columns (verified by design: no existing
query uses `SELECT *` into a strict shape that would break on extra columns — routes
return rows as JSON, and extra fields are ignored by the old frontend). Take a DB backup
(`/api/admin/backup` or file copy) before deploying each phase in production.

---

## 5. Access rules [proposed]

**Can manage course content** (`canManageCourse(user, courseId)`):
admin/staff → any non-archived course; teacher → only if assigned (`class_teachers`) to
at least one non-archived class of that course; student → never.
*Note:* a teacher of one cohort can edit the course's shared curriculum (curriculum is
per course, not per class). Documented trade-off.

**Active enrolment** (`activeEnrolment(studentId, courseId)`): student row not archived
and `status='active'`; exists `class_students` in a non-archived class of the course with
`enrolled_at ≤ today` and (`withdrawn_at` NULL or ≥ today); and the class is not
`closed` unless `courses.access_after_close = 1`.

**Lesson accessible to a student** — all must hold, evaluated server-side on every
request that returns lesson data, video playback info, attachments, posts, progress:
1. active enrolment in the lesson's course; course `content_status='published'`;
2. module and lesson `status='published'`, not archived;
3. module `release_at` (if set) ≤ now; module prerequisite quiz (if set) passed;
4. lesson release mode: `immediate` → open; `manual` → `manually_unlocked=1`;
   `scheduled` → `available_at ≤ now`; `after_previous` → previous published lesson in
   course order completed by this student (or none exists).
Published-but-locked lessons appear in the outline as titles with a lock reason; their
content, video, attachments and discussion are never returned. Drafts never appear.

Identity always comes from the JWT (`linkedStudentId`), never from the request body.

---

## 6. Video integration [proposed / partly unverified]
Provider interface (`utils/video/`): `describe()`, `parseReference(input)`,
`playback(asset) → { type:'iframe', url, expiresAt? }`, optional
`createUpload()` / `refreshStatus()`.

| Provider | Cost | Access control | Upload | Status |
|---|---|---|---|---|
| YouTube (unlisted) | free | **none**: anyone with the ID/link can watch; can be re-shared | manual upload on YouTube, paste link | implementable now |
| Vimeo | paid plans for privacy | domain-level embed restriction (configured on Vimeo) | manual, paste link | implementable now (link) |
| Bunny Stream | pay-as-you-go | embed **token authentication** (signed, expiring URLs) | direct browser→Bunny TUS upload | code + mock tests; **real test needs credentials** [unverified] |

Rules: only provider + external id (+ status/duration) are stored; never video bytes.
API keys only in environment variables; never sent to the browser or logged.
Playback info is returned only by the lesson endpoint after the access check. For
YouTube/Vimeo the UI and this document state clearly that the video is **not protected**
once someone has the link. Only Bunny with token auth gives expiring links.

Upload states: `pending → uploading → ready | failed`; failed uploads can be retried
(new provider upload, same asset row, `attempts++`). A lesson whose asset is not `ready`
shows "الفيديو قيد المعالجة" to students.

## 7. Google Meet integration [proposed / partly unverified]
- **Manual mode** (no credentials): teacher pastes a Meet link, validated against
  `https://meet.google.com/xxx-xxxx-xxx`.
- **Integrated mode**: Calendar API `events.insert` with
  `conferenceData.createRequest.conferenceSolutionKey.type = "hangoutsMeet"` and
  `conferenceDataVersion=1`, OAuth 2.0 refresh token of an institute-owned Google account,
  minimal scope `https://www.googleapis.com/auth/calendar.events`. Tokens in env vars
  only. Update/cancel map to `events.patch` / `events.delete`.
- Attendance from Google (Meet REST API `conferenceRecords.participants`) requires a
  Google Workspace edition with Meet API access; anonymous guests have no verified
  identity, so automatic attribution is **not** implemented; manual attendance by the
  teacher is provided instead [unverified for auto].
- Meeting links are returned only to eligible students and only inside the join window.
  A link can always be re-shared by a student; Meet's own "host must admit" setting is
  the real control (documented).

---

## 8. Phases, dependencies and acceptance criteria

| # | Phase | Depends on | Acceptance |
|---|---|---|---|
| 0 | Inspection & plan | — | this document; test command known |
| 1 | Course type & content status | 0 | create/edit/list by type; type visible to admin/teacher/student; regressions green |
| 2 | Curriculum (modules/lessons/attachments) | 1 | build multi-module curriculum from the UI; reorder; publish/hide; archive not delete; teacher limited to own courses |
| 3 | Curriculum import (CSV/JSON) | 2 | preview; valid import; invalid file writes nothing; re-import no duplicates; imported content stays draft |
| 4 | Video providers | 2 | link providers work end-to-end; Bunny mocked; real external upload = blocked without credentials |
| 5 | Release rules & access control | 2 (4 for video gating) | students cannot reach locked/foreign/expired content via UI or API (IDOR tests) |
| 6 | Progress tracking | 5 | explicit completion; idempotent; no cross-student writes; reports per role |
| 7 | Quizzes | 5, 6 | full attempt from a student account; server-side grading; attempts/time limit; unlocks next module |
| 8 | Lesson discussions & notifications | 5 | question + reply across two accounts; XSS-safe; rate-limited; permissions |
| 9 | Live sessions (Meet) | 1 | manual-link flow end-to-end; eligible students only; reschedule/cancel; manual attendance; Google mode mocked |

Each phase: implement → `npm test` → fix → rerun → security review of the diff → update
this file → commit. A phase is "complete" only if all its acceptance criteria are met.

### Required test list (mapped to phases)
1 on-site course still works (P1) · 2 online course (P1) · 3 module/lesson + reorder (P2)
· 4 link/play video (P4) · 5 upload failure + retry (P4, mocked) · 6 import + no
duplicates (P3) · 7 locked lesson blocked (P5) · 8 teacher blocked on foreign course
(P2) · 9 progress saved (P6) · 10 quiz attempt + result (P7) · 11 progression blocked
when unmet (P5/P7) · 12 unlock when met (P5/P7) · 13 question + reply (P8) · 14 live
lesson only for eligible (P9) · 15 reschedule + cancel (P9) · 16 provider/Meet errors
(P4/P9, mocked) · 17 existing features (all phases, regression suite).

---

## 9. Risks
- **Security:** IDOR on lesson/attachment/attempt ids → central access helper + negative
  tests. Answer leakage → correct answers never serialized to students before
  submission. XSS in posts → stored as plain text, rendered via `esc()`. Upload abuse →
  size cap, extension + magic-byte check, random stored names, `nosniff`, attachment
  download as `Content-Disposition: attachment`. Unlisted YouTube is not private.
- **Performance:** SQLite single writer is fine for one institute; per-request access
  checks are a handful of indexed queries. Attachments stream to disk (not memory).
- **Compatibility:** additive schema; existing routes untouched except small, tested
  additions (course fields, portal badges).
- **Operational:** attachments live in `DATA_DIR/attachments` → must be included in
  backups (the in-app DB backup does not include them).

## 10. External configuration needed (no secrets in Git)
See `docs/LMS_SETUP.md` (created in Phase 4/9). Variables: `VIDEO_PROVIDER_BUNNY_*`
(library id, API key, token security key, CDN host), `GOOGLE_CLIENT_ID`,
`GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN`, `GOOGLE_CALENDAR_ID`,
`ATTACHMENT_MAX_MB`.

---

## 11. Status tracker

| Phase | Status | Commit | Notes |
|---|---|---|---|
| 0 | complete | (this commit) | baseline 32/32 tests pass |
| 1 | complete | see git log ("LMS phase 1") | 40/40 tests |
| 2 | complete | see git log ("LMS phase 2") | 58/58 tests |
| 3 | complete | see git log ("LMS phase 3") | 67/67 tests |
| 4 | **partially complete — real-provider verification blocked** | see git log ("LMS phase 4") | 82/82 tests; Bunny only against a mock; YouTube unreachable from the build sandbox |
| 5 | complete (rules 4–6 delivered with Phase 7) | see git log ("LMS phase 5") | 102/102 tests |
| 6 | complete | see git log ("LMS phase 6") | 111/111 tests |
| 7 | complete | see git log ("LMS phase 7") | 130/130 tests |
| 8 | complete | see git log ("LMS phase 8") | 144/144 tests |
| 9 | **complete for manual-link mode; integrated Google mode verified only against a mock** | see git log ("LMS phase 9") | 160/160 tests |

## 12. Git / push policy for this task
Commit per phase on `claude/ecstatic-gauss-mewcf3`. No push is performed automatically;
pushing is left for the owner's explicit decision.

---

## 13. Phase log
(Each phase appends: summary, files, migrations, commands run, results, security review,
remaining issues.)

### Phase 0 — Inspection & plan — complete
- Read: CLAUDE.md, README, docs, `db/db.js`, `server.js`, `middleware/auth.js`, all
  route files touching courses/classes/exams/portals, utils, tests, frontend router/nav.
- Commands: `git status`, `git log`, `npm install`, `npm test` → 32/32 pass.
- No application code or schema changed in this phase.

### Phase 1 — Course delivery type & content status — complete
- **Migrations:** `courses.delivery_mode` (default `onsite`), `courses.content_status`
  (default `draft`), `courses.access_after_close` (default 0). Additive; existing rows
  become on-site/draft, which matches their previous meaning.
- **API:** `POST/PUT /api/courses` accept optional `deliveryMode`, `contentStatus`,
  `accessAfterClose` (validated; omitted → stored value kept, so old clients cannot reset
  them); `GET /api/courses?deliveryMode=` filter; content-status changes audited
  (`course.content_status`). Class list/detail, admin student profile and both portals
  now return `course_delivery_mode`.
- **UI:** type + "المحتوى منشور" badges on course cards, type filter on the courses page,
  type/publication/after-close fields in the course form, type badge on classes list,
  class detail, admin student profile, teacher "فصولي", student "ملفي".
  New stylesheet `public/css/lms.css`.
- **Files:** `db/db.js`, `routes/courses.js`, `routes/classes.js`, `routes/students.js`,
  `routes/meTeacher.js`, `routes/meStudent.js`, `utils/audit.js`, `public/js/app.js`,
  `public/css/lms.css`, `public/index.html`, `tests/helpers.js` (optional extra env),
  `tests/lms-courses.test.js` (new).
- **Tests run:** `npm test` → 40 tests, 40 pass (32 existing + 8 new: default type,
  online create/filter, validation, PUT keeps/changes fields + audit, 404, on-site course
  end-to-end with class/enrolment/billing/schedule, portal visibility, role denial).
- **UI check:** Playwright screenshots (desktop 1280px, mobile 390px) of courses, course
  form, classes, student profile, teacher and student portals; no console errors, no
  horizontal overflow. Found and fixed: checkbox stretched to 100% width in modals.
- **Security review:** routes stay behind `adminOnly`; teacher/student get 403 (tested);
  all values rendered through `esc()`/fixed strings; no secrets added.

### Phase 2 — Curriculum: modules, lessons, attachments — complete
- **Design change vs §4 (documented):** video fields are added in Phase 4 together with
  the provider layer (`video_assets` + `lessons.video_asset_id`), not in Phase 2, so the
  lesson model is final before any provider exists. Release-rule *columns* are created
  here (they are lesson properties edited in the same form); their *enforcement* is
  Phase 5.
- **Migrations:** new tables `course_modules`, `lessons`, `lesson_attachments` with
  indexes and partial unique `(parent, import_key)` indexes for Phase 3.
- **API** (`/api/curriculum`, roles admin/staff/teacher, per-request course check in
  `utils/lmsAccess.js`): list manageable courses; full curriculum (optionally with
  archived); create/edit modules and lessons; reorder (must send the complete set of
  active ids — partial/duplicate/foreign ids → 400); move lesson to another module of the
  same course; archive/restore (no hard delete anywhere); course-wide publish
  (`content-status`, admin/staff only — teachers publish modules/lessons, the course
  publish is an admin approval); file attachments (raw streamed upload, ≤ 20 MB by
  default `ATTACHMENT_MAX_MB`, extension whitelist + magic-byte check, random stored
  name under `DATA_DIR/attachments`, SHA-256 de-duplication of identical re-uploads,
  download as `attachment` + `nosniff`); link attachments (http/https only).
  Audit: `lms.content_archive`, `lms.content_restore`, `lms.lesson_release`,
  `course.content_status`.
- **Authorization rule:** teacher → only courses of classes they are assigned to; ids of
  other courses' modules/lessons/attachments answer 404 (no probing); removing the
  teacher from the class revokes access immediately.
- **UI** (`public/js/lms.js`, new; `app.js` router/nav hooks): "المحتوى التعليمي" in
  admin and teacher navigation, "📘 المنهاج" on course cards, curriculum editor with
  module/lesson cards, ▲▼ reordering, edit forms (status, release mode, scheduled date,
  manual unlock, duration, tags, module move), attachments modal (upload, link,
  download, archive), "show archived" + restore.
- **Files:** `db/db.js`, `server.js`, `routes/curriculum.js` (new), `utils/lmsAccess.js`
  (new), `utils/lmsValidate.js` (new), `utils/attachments.js` (new), `utils/audit.js`,
  `public/js/lms.js` (new), `public/js/app.js`, `public/index.html`,
  `public/css/lms.css`, `tests/lms-curriculum.test.js` (new).
- **Tests run:** `npm test` → 58 tests, 58 pass (18 new: build/positions, validation,
  reorder incl. invalid sets, edit/publish/move incl. cross-course refusal + audit,
  archive/restore lessons & modules, teacher scoping incl. IDOR by module/lesson id and
  revocation, course publish approval, student/anonymous refusal, PDF upload + byte-exact
  download + random storage name, duplicate upload, refused types/spoofed content/
  oversize/empty with no leftover files, link URL validation, cross-teacher attachment
  IDOR, attachment archive/restore).
- **UI check (real browser, Playwright):** logged in as a teacher, created 2 modules and
  4 lessons through the forms, set a scheduled lesson, reordered with ▼, uploaded a PDF
  through the attachments modal; resulting server state verified via the API. Desktop
  and 390 px screenshots, no console errors, no horizontal overflow (mobile action row
  layout adjusted after the first screenshot).
- **Security review:** SQL is parameterised (table names in helper functions are
  internal constants only); uploads never use user names in paths; no secrets.
- **Remaining:** students cannot see the curriculum yet — by design until Phase 5
  (access rules). ZIP bundles of lessons are not supported (no unzip without a new
  dependency); single ZIP files can be attached as-is.

### Phase 3 — Bulk curriculum import — complete
- **Formats:** CSV (one row per lesson, UTF-8, Excel BOM accepted, RFC 4180 quoting) and
  JSON. ZIP bundles are **not** supported (would need an unzip dependency — not added
  per CLAUDE.md); files are attached per lesson in the editor instead.
  CSV columns: `module_key, module_title*, module_description, lesson_key,
  lesson_title*, lesson_description, duration_minutes, release_mode
  (immediate|manual|scheduled|after_previous), available_at (ISO-8601 **with** zone,
  e.g. 2030-01-15T18:00:00+03:00), tags, link_title, link_url`. A template is
  downloadable from the import dialog.
  JSON: `{ "modules": [ { "key", "title", "description", "lessons": [ { "key", "title",
  "description", "durationMinutes", "releaseMode", "availableAt", "tags",
  "links": [ { "title", "url" } ] } ] } ] }`.
- **Behaviour:** `POST /api/curriculum/courses/:id/import/preview` (never writes — runs the
  real import inside a transaction that is always rolled back) and `/import/commit`
  (one transaction: all or nothing). All errors are collected and returned together;
  any error → 400 and nothing written. Keys (given or derived from titles) make
  re-imports idempotent: matched drafts are updated, published/archived items are
  skipped, links de-duplicated by URL. New items are drafts unless "publish" is ticked;
  imported lessons default to `manual` release (locked) unless the file sets a mode.
  Limits: 1 MB text, 100 modules, 1000 lessons, 10 links per lesson; keys restricted to
  letters/digits/`_.:-`. Audited as `lms.import` with counts.
- **UI:** "⬆ استيراد منهاج" in the curriculum editor → file picker, publish checkbox,
  preview report (created/updated/skipped per item, or the full error list), confirm.
- **Files:** `utils/csv.js` (new), `utils/curriculumImport.js` (new),
  `routes/curriculum.js`, `utils/audit.js`, `public/js/lms.js`, `public/js/api.js`
  (errors now carry the response body), `public/css/lms.css`,
  `tests/lms-import.test.js` (new).
- **Tests run:** `npm test` → 67 tests, 67 pass (9 new: preview writes nothing; commit
  as drafts in file order with manual release, quoting, UTC conversion, links, audit;
  identical re-import = no duplicates; published/archived untouched; invalid file with 7
  different errors → 400 and zero rows written; 10 structural failure cases incl. unsafe
  key `../../etc`; JSON + explicit publish; row limit; cross-teacher refusal).
- **UI check (browser):** invalid file shows every error; valid file preview → confirm →
  imported as drafts (verified through the API); desktop + 390 px, no overflow. The only
  console message is the expected 400 for the invalid file.
- **Large files:** the import file is text ≤ 1 MB carried in the JSON body; attachments
  and videos are never part of the import (attachments stream to disk — Phase 2; videos
  go to the provider — Phase 4).

### Phase 4 — Video providers & external storage — PARTIALLY COMPLETE (blocked on external verification)
- **What exists:** `utils/video.js` provider layer (YouTube unlisted links, Vimeo
  links incl. unlisted hash, Bunny Stream direct upload + signed playback). Lessons
  point at a `video_assets` row (`provider, external_id, status, duration, error,
  attempts`) — no video bytes are ever stored by the platform. Statuses:
  `pending → uploading → processing → ready | failed` (`processing` added to the four
  required states because Bunny transcodes after upload).
- **Migrations:** new table `video_assets`; `lessons.video_asset_id` (additive).
- **API** (`/api/curriculum`): `GET /video-providers` (configured/protected flags, no
  secrets); `PUT /lessons/:id/video` (link); `DELETE /lessons/:id/video` (detach, asset
  row kept); `POST /lessons/:id/video/upload` (create Bunny video + signed 24 h TUS
  ticket; a repeat call while pending/uploading re-signs the same video → no duplicate,
  resumable); `POST /videos/:id/uploading|failed|refresh|retry`; manager preview
  `GET /lessons/:id/video/playback` (409 until ready). Provider errors → 502 with a
  generic Arabic message + `retryable` flag; credentials/URLs/raw responses never
  returned or logged; 15 s timeout on every provider call.
- **Import:** CSV `video_url` column / JSON `videoUrl` links YouTube/Vimeo videos
  (idempotent; other hosts refused).
- **UI:** 🎬 per lesson in the curriculum editor: status badge, warning that YouTube/Vimeo
  links are not protected, embedded preview (sandboxed iframe, 16:9, responsive), link
  form, direct upload with progress bar using a built-in tus 1.0 client (8 MB chunks,
  HEAD-based resume after a dropped connection, up to 5 retries with back-off, upload
  URL remembered across reloads), refresh status, retry after failure, remove.
- **Setup doc:** `docs/LMS_SETUP.md` (new) — env variable names, how to obtain them,
  protection limits. `.env.example` lists the variables (no values).
- **Tests run:** `npm test` → 82 tests, 82 pass. New `tests/lms-video.test.js` (14):
  URL parsing for 7 YouTube shapes + 5 rejections (incl. look-alike host and
  `javascript:`), Vimeo public/unlisted/player URLs, Bunny status mapping; provider list
  hides secrets; YouTube link stores only the id; invalid references; upload ticket
  signature verified independently, API key never in the response, repeat call re-signs
  (one provider video); full lifecycle pending→uploading→processing→ready with duration;
  signed playback URL + expiry checked against an independent SHA-256; provider 500 →
  asset failed, safe error, retry (attempts 2); browser-reported failure + retry
  (attempts 3); wrong API key → non-retryable, key absent from response **and server
  log**; cross-teacher IDOR on refresh/retry/link/playback → 404; detach; unconfigured
  Bunny explained, YouTube still works. `tests/lms-import.test.js` +1 (video_url).
  **All Bunny tests run against `tests/mocks/bunny.js` (a mock) — they are NOT proof of
  the real integration.**
- **Browser check:** linked a YouTube URL through the dialog; uploaded a 20 MB file
  through the real browser tus client to the mock Bunny server (3 chunks) → asset
  `ready`, duration 321 (mock value); desktop + 390 px screenshots, no console errors,
  no overflow.
- **Blocked / not verified (acceptance criterion NOT met):**
  1. Real upload to Bunny Stream — no credentials in this environment.
  2. Real playback of a YouTube/Vimeo embed — the build sandbox's network policy blocks
     youtube-nocookie.com (curl → no connection), so the embed renders an error page in
     the headless browser. The embed URL format follows YouTube's documented
     `/embed/<id>` form.
  3. Expiry of a real Bunny signed URL.
  → To close Phase 4: configure Bunny per `docs/LMS_SETUP.md`, upload one video, watch
  it in a lesson as a student, confirm a copied URL fails after the TTL; open a lesson
  with an unlisted YouTube video on a phone.
- **Effect on later phases:** Phases 5–9 do not depend on a real provider: they only
  rely on `video_assets.status` (tested) and the provider's `playback()` contract.
  Their video-related assertions use YouTube links (format only) and the Bunny mock.

### Phase 5 — Release rules & access control — complete
- **Phase-split adjustment (documented):** rule 3 "open after completing the previous
  lesson" needs completion data, so the `lesson_progress` table and the explicit
  "complete" action are created here (Phase 6 builds tracking/reports on top). Rules 4–6
  (unlock next module by passing a quiz, pass mark, retakes) need quizzes and are wired
  in Phase 7 through the `setQuizPassedResolver` hook already present in the engine.
- **Engine** (`utils/lmsAccess.js`): `activeEnrolment` (student active & not archived;
  non-archived class of the course; enrolled on/before today; not withdrawn before
  today; class not closed unless `access_after_close`; course not archived and content
  published), `studentOutline` (published, non-archived modules/lessons in course order,
  each `open`/`locked` with reason/unlockAt), `studentLessonAccess` (404 = must not know
  it exists; 403 = locked; 200 = open). Rules: `immediate`; `manual` (teacher toggle);
  `scheduled` (UTC instant ≤ now); `after_previous` (previous published lesson in course
  order completed); module `release_at`; module prerequisite quiz hook.
- **Learner API** `/api/learn` (student role only; identity from JWT only): course list
  with progress, outline (titles + lock reasons only — no content for locked lessons),
  lesson detail (description, ready video only — Bunny URL freshly signed per request —,
  attachments without storage names, prev/next), attachment download (access re-checked
  per download), explicit completion (idempotent; refused for locked lessons). Opening a
  lesson records `started_at`/`last_activity_at` only — never completion.
- **UI:** student nav "دروسي" → course cards with progress → course outline with
  ✅/▶/🔒 and reasons → lesson page (responsive 16:9 player, description, attachments,
  "✓ أنهيت هذا الدرس", previous/next with lock state). Typing a locked lesson's URL
  shows the lock message (server 403). Editor: 🔒/🔓 one-click manual unlock.
- **Files:** `db/db.js`, `server.js`, `utils/lmsAccess.js`, `routes/learn.js` (new),
  `public/js/lms.js`, `public/js/app.js`, `public/css/lms.css`,
  `tests/lms-access.test.js` (new).
- **Tests run:** `npm test` → 102 tests, 102 pass. New (20): outline hides drafts/draft
  modules and never carries content; course list only active published enrolments;
  open lesson content + byte-exact attachment download; 4 locked kinds → 403 without
  content; drafts/draft module/draft course/unknown/malformed ids (`abc`, `1 OR 1=1`,
  `../1`) → 404; IDOR from another course's student on lesson, outline, attachment,
  completion (and reverse) → 404; locked lesson cannot be completed; completion
  idempotent; after_previous unlocks only after completion; manual unlock/re-lock;
  scheduled lesson opens by itself after its time; module release date; withdrawn
  student; future enrolment; closed class vs `access_after_close`; unpublishing the
  course hides lessons and attachments; archived lesson hidden but its progress row
  survives (checked directly in the test database); archived attachment not
  downloadable; not-ready video never handed out, ready Bunny video signed per request
  (mock); staff/teacher/anonymous refused on the learner API; student refused on the
  management API.
- **Browser check:** student account: "دروسي" → course → lesson → complete → next lesson
  unlocked; direct navigation to a locked lesson shows the lock; desktop + 390 px, no
  overflow. The single console 403 is that intentional locked-lesson request.
- **Leaked/expired video links:** only Bunny with token auth can make a leaked URL
  expire (TTL); the platform signs per request (tested against the mock). Expiry
  enforcement itself is done by Bunny and is unverified here (see Phase 4). YouTube and
  Vimeo links cannot be revoked — documented in the UI and `docs/LMS_SETUP.md`.

### Phase 6 — Progress tracking — complete
- **Definitions** (`utils/lmsProgress.js`): *started* = first opening of an open lesson;
  *completed* = explicit "✓ أنهيت هذا الدرس" by the student on an open lesson (opening a
  page never completes it; no browser-reported watch time is used); percentage
  denominator = currently published, non-archived lessons in published, non-archived
  modules (drafts never count; archiving a lesson removes it from the denominator but
  keeps the row); module complete = all its counted lessons complete; course complete =
  all counted lessons complete **and** all required quizzes passed (quiz part plugged in
  by Phase 7 through `setCourseRequirements`). One row per (student, lesson) primary key
  → a lesson can never be counted twice; `completed_at` keeps the first completion.
- **API:** learner course list/outline now return `startedLessons, completedLessons,
  percent, totalModules, completedModules, lastActivityAt, courseCompleted, completedAt`.
  `/api/curriculum/courses/:id/progress` (per-student table + per-lesson started/completed
  counts + summary; **teachers only see students of the classes they teach**),
  `/api/curriculum/progress-overview` (per manageable course), `/api/curriculum/
  students/:id/progress` (admin/staff only). Withdrawn students are flagged and excluded
  from averages.
- **UI:** "📊 تقدم الطلاب" page from the curriculum editor (stat cards, progress bars,
  lessons/modules done, last activity, per-lesson counts); content list cards show
  students/average/completions; admin student profile gains "التقدم في المحتوى
  الإلكتروني"; student "دروسي" and course page show progress bars.
- **Files:** `utils/lmsProgress.js` (new), `routes/curriculum.js`, `routes/learn.js`,
  `public/js/lms.js`, `public/js/app.js` (profile slot + routes), `public/css/lms.css`,
  `tests/lms-progress.test.js` (new).
- **Tests run:** `npm test` → 111 tests, 111 pass. New (9): opening ≠ completing;
  repeated and concurrent completion counted once; course completion with draft
  excluded; later lesson lowers %, archiving restores it; body `studentId` ignored — no
  cross-student write; admin report numbers incl. per-lesson counts and average;
  teacher sees only own-class students (two teachers, two classes, one course);
  admin-only student progress (teacher/student 403); withdrawn flagged and excluded.
- **Browser check:** admin and teacher reports, content overview, admin student profile
  card, student "دروسي" — desktop + 390 px, no console errors, no overflow; fixed a
  mixed-direction label in the per-lesson list found during the check.

### Phase 7 — Quizzes & assessment — complete (also closes Phase 5 rules 4–6)
- **Migrations:** `quizzes`, `quiz_questions`, `quiz_attempts`
  (`UNIQUE(quiz, student, attempt_no)`), `quiz_answers` (PK attempt+question). Kept
  separate from the existing offline `exams`/`exam_results`, which are unchanged.
- **Engine** (`utils/quiz.js`): question types `mcq` (2–8 options, one correct),
  `true_false`, `text` (manual). Quiz settings: pass %, max attempts (0 = unlimited),
  time limit, show answers (`after_submit`/`never`), required-for-completion, status.
  Attempt lifecycle: start fixes the question set and max score (one answer row per
  question) and the server-side deadline; restart while in progress resumes the same
  attempt; simultaneous starts resolve to one attempt (unique constraint); autosave
  validates each answer against the attempt's own questions; submit auto-grades
  mcq/true-false, leaves written text answers `submitted` (empty text = 0); an attempt
  past its deadline + 30 s grace is finalised with the saved answers and refuses late
  answers; submitted attempts are immutable (resubmit returns the same result). Retake
  allowed only while not passed and attempts remain. Manual grading/re-grading of text
  answers only (bounded by the question's points), audited (`quiz.grade`,
  `quiz.regrade`). A question used in any attempt is frozen (409) — archive + add new.
- **Secrecy:** correct answers are never included in start/resume/autosave payloads
  (test asserts no field matching /correct/ at all); after submission they are shown
  only with `show_answers=after_submit`.
- **Progression:** `course_modules.prerequisite_quiz_id` (same course, not inside the
  gated module) locks a module until the quiz is passed — enforced in the access engine
  for lessons, attachments and the module's quizzes; archiving a gating quiz releases
  the module. Required published quizzes are part of course completion
  (`requirements {total, met}`).
- **API:** manager `/api/quizzes` (list/create/edit/archive/restore, questions CRUD +
  reorder, attempts list, attempt detail, grade) — teachers limited to their courses
  and to attempts of students in their own classes; learner `/api/learn/quizzes/:id`,
  `/start`, `/api/learn/attempts/:id` (+ `/answers`, `/submit`), owner-only.
- **UI:** curriculum editor lists quizzes per module and course-wide (+ اختبار), module
  form "تفتح بعد اجتياز اختبار"; quiz page (settings, questions with type-specific
  forms, attempts list, grading modal with per-question points/feedback). Student:
  quizzes in the course outline, intro page (rules, attempts left, history), attempt
  page (sticky countdown using the server clock offset, autosave with "✓ تم حفظ
  إجاباتك", auto-submit at 0, confirm dialog warning about unanswered questions), result
  page (score, per-question outcome, correct answer when allowed, teacher feedback).
- **Files:** `db/db.js`, `server.js`, `utils/quiz.js` (new), `routes/quizzes.js` (new),
  `routes/learn.js`, `routes/curriculum.js`, `utils/lmsValidate.js`, `utils/audit.js`,
  `public/js/lms.js`, `public/js/app.js`, `public/css/lms.css`, `tests/lms-quiz.test.js`.
- **Tests run:** `npm test` → 130 tests, 130 pass. New (19): authoring + 8 invalid
  inputs; cross-course/student authoring refusal; outline shows quiz rules; start without
  answer key + resume; autosave validation (bad option, wrong type, foreign question,
  oversized text) and persistence across reload; other students/outsiders → 404 on
  attempt/quiz; submit auto-grades with text pending and percent hidden; immutability +
  idempotent resubmit; module gating incl. self-gating refusal; teacher grading →
  60 % pass → module unlocks; re-grade flips outcome and relocks + audit; no retake after
  pass, frozen question; teacher sees only own-class attempts; 4 concurrent starts → one
  attempt; expired attempt finalised with saved answers, late answers refused,
  `show_answers=never`; attempt limit; required quiz blocks course completion; archiving
  a gating quiz releases the module; draft quiz invisible.
- **Browser check:** teacher created a quiz with mcq/true-false/text questions and gated
  module 2 through the UI; student (390 px) took it, reloaded mid-attempt (text answer
  restored from the server), submitted; teacher graded in the modal → 80 %, passed,
  module 2 unlocked for the student. No console errors, no overflow.

### Phase 8 — Lesson questions, comments & notifications — complete
- **Migrations:** `lesson_posts` (threads + one level of replies, soft delete, pin,
  question status), `lesson_post_revisions` (previous text of every edit),
  `notifications` (in-app only).
- **Policy** (`utils/discussions.js`): students post only on lessons open to them
  (same access engine as the lesson itself); question visibility `course` or `private`
  (author + course staff/teachers only); replies inherit visibility; plain text only —
  control characters stripped, 2000-char cap, always rendered through `esc()` with
  newlines converted after escaping; authors edit/delete their own posts (previous text
  kept in revisions); staff/teachers of the course reply, pin, set status
  (`open → answered` automatically on a staff/teacher reply, `resolved`), and moderate
  (soft delete; removed text kept in `audit_log` as `lms.post_moderate`); teachers cannot
  rewrite students' words. Anti-spam: 5 posts/min and 40/hour per account; identical text
  on the same lesson within 10 min rejected (429).
- **Notifications** (`utils/notify.js`, `/api/notifications`): new question → the
  student's own teachers; reply → thread author; student follow-up on own question →
  their teachers; quiz attempt graded → the student. Users read/mark only their own rows.
  No external messages (e-mail/SMS/WhatsApp) are sent — none is configured.
- **API:** learner `/api/learn/lessons/:id/posts` (GET/POST), `/api/learn/posts/:id`
  (PUT/DELETE own), `/resolve`; manager `/api/discussions/lessons/:id` (+`/posts`),
  `/api/discussions/posts/:id` (PUT own, DELETE moderate), `/pin`, `/status`,
  `/api/discussions/unanswered`.
- **UI:** discussion section on every lesson page (ask question/comment, private
  option, replies, edit/delete, resolve); 💬 per lesson in the editor → moderation page;
  "أسئلة بانتظار الرد" list on the content page; 🔔 notifications button with unread
  badge in the sidebar (polled every 60 s), notification list with mark-as-read and
  in-app links only (`#/…` pattern enforced).
- **Files:** `db/db.js`, `server.js`, `utils/discussions.js` (new), `utils/notify.js`
  (new), `routes/discussions.js` (new), `routes/notifications.js` (new),
  `routes/learn.js`, `routes/quizzes.js`, `utils/audit.js`, `public/js/lms.js`,
  `public/js/app.js`, `public/index.html`, `public/css/lms.css`,
  `tests/lms-discussions.test.js` (new).
- **Tests run:** `npm test` → 144 tests, 144 pass. New (14): question → teacher
  notified (other course's teacher not); unanswered list scoped; teacher reply (second
  account) → answered + author notified; peer visibility and reply; private question
  visibility + no reply from others; resolve by author only; locked lesson/other
  course/outsider/foreign teacher refused; edit/delete own only + revision stored +
  teacher cannot rewrite; pin + moderation audited with removed text; deleted thread
  keeps replies; HTML/script stored verbatim (never turned into markup); validation
  incl. control chars; duplicate + flood → 429; notifications ownership/read/read-all/
  401; quiz grading notification.
- **Browser check:** student posted a question and an `<img onerror>` payload on a
  phone: payload displayed as text, not executed (checked in the page); teacher saw the
  🔔 badge, opened notifications, replied and pinned on the moderation page; student's
  badge then showed the reply. Desktop + 390 px, no overflow, no console errors.

### Phase 9 — Live lessons with Google Meet — manual mode complete; Google mode mock-verified only
- **Migrations:** `live_sessions` (course, optional class, UTC start + IANA zone,
  duration, mode, Meet URL, Google event id, status, published, join window,
  reminder stamp), `live_attendance` (manual, per student), `live_join_log` (first/last
  time a student opened the link through the platform).
- **Eligibility** (`utils/live.js`): current enrolment in the session's class (or any
  open class of the course for course-wide sessions) on the lesson's institute-calendar
  day; active, non-archived student; class not closed/archived. The link is returned
  only to eligible students, only for published + scheduled sessions, only inside the
  join window (default 15 min before → 30 min after the end). Meet URLs are validated
  and normalised to `https://meet.google.com/xxx-xxxx-xxx`.
- **Modes:** manual link (always available); integrated (`utils/googleMeet.js`): OAuth
  refresh-token grant → Calendar `events.insert` with `conferenceDataVersion=1` and a
  `hangoutsMeet` create request (requestId for idempotency, read-back when the
  conference is pending), `PATCH` on reschedule, `DELETE` on cancel; revoked access
  token refreshed once; outages → 502 retryable with nothing saved; bad refresh token →
  non-retryable; secrets never returned or logged; students are never sent to Google
  as attendees.
- **Permissions:** admin/staff any course (incl. course-wide sessions); teachers only
  for classes they teach (course-wide and other teachers' classes → 403/404).
- **Notifications/reminders:** in-app notifications to eligible students on create,
  reschedule (also resets the reminder) and cancel; one reminder `LIVE_REMINDER_MINUTES`
  (default 60) before the start, claimed atomically so it is never sent twice. No
  external messages.
- **Attendance:** manual by teacher/admin after the start (present/late/absent, eligible
  students only); "فتح الرابط" evidence shown next to each student. Automatic Google
  attendance deliberately not implemented (see `docs/LMS_SETUP.md` §3).
- **UI:** "الدروس المباشرة" for admin/staff and teachers (list upcoming/past, create/edit
  form with eligible-students selector, device-local time entry, time zone, join window,
  manual/automatic mode, cancel, attendance modal); student "الدروس المباشرة" page (time
  in device zone + institute zone, instructions, join button that opens Meet in a new
  tab with `opener` cleared, waiting-room/Google-account notes), upcoming-live strip on
  "دروسي" and the student's schedule page.
- **Files:** `db/db.js`, `server.js`, `utils/live.js` (new), `utils/googleMeet.js`
  (new), `routes/live.js` (new), `routes/learn.js`, `utils/audit.js`,
  `public/js/lms.js`, `public/js/app.js`, `public/css/lms.css`, `docs/LMS_SETUP.md`,
  `.env.example`, `tests/lms-live.test.js` (new), `tests/mocks/google.js` (new).
- **Tests run:** `npm test` → 160 tests, 160 pass. New (16) — manual mode (real):
  Meet URL validation (5 bad inputs) + normalisation; teacher scoping (other class,
  course-wide, foreign course) and admin course-wide eligibility (withdrawn excluded);
  visibility by class/course/withdrawn; link only inside the window; join endpoint
  (eligible 200 + log, not-yet 409, others 404, teacher 403); creation notifications
  only to eligible; exactly one reminder; reschedule notify + audit + invalid URL;
  cancel hides link/join + notifies + blocks edits; attendance rules + join evidence +
  student sees own status; Google mode refused when unconfigured. Integrated mode
  (**MOCK**): event created with `conferenceDataVersion=1`, hangoutsMeet, zone, no
  attendees/student data, no secrets in response; pending conference read-back; revoked
  token refreshed on PATCH; outage → 502 retryable, nothing saved; cancel → DELETE and
  still-cancelled-with-warning when Google is down; invalid refresh token →
  non-retryable, secrets absent from response and server log.
- **Browser check:** teacher created a manual-link lesson through the form; admin created
  a course-wide lesson in automatic mode against the mock; student (390 px) saw the
  lesson cards, pressed "انضم الآن" → a new tab requested
  `https://meet.google.com/abc-defg-hij` with `window.opener === null` (the page itself
  did not load because the build sandbox blocks Google — expected); schedule page shows
  the upcoming-live strip. No console errors, no overflow.
- **Not verified (needs real Google account):** automatic creation against real Google,
  real Meet join from a phone, guest admission behaviour, Calendar reschedule/cancel.

---

## 14. Final summary (end of this implementation run)

> The pre-production audit that followed is in `docs/LMS_RELEASE_READINESS.md`.

### Phase status
| Phase | Status |
|---|---|
| 0 Inspection & plan | complete |
| 1 Course type | complete |
| 2 Curriculum | complete |
| 3 Import | complete (CSV/JSON; ZIP not supported — would need a dependency) |
| 4 Video | **partially complete** — link providers + Bunny code done and mock-tested; real Bunny upload/playback and real YouTube playback not verified (no credentials / sandbox network) |
| 5 Access rules | complete |
| 6 Progress | complete |
| 7 Quizzes | complete |
| 8 Discussions & notifications | complete (in-app only) |
| 9 Live lessons | complete for manual Meet links; automatic Google mode mock-verified only |

### Required test list → where it is covered
1 on-site course keeps working — `lms-courses` + whole `regression.test.js` ·
2 online course — `lms-courses` · 3 module/lesson + reorder — `lms-curriculum` (+UI) ·
4 link/play video — `lms-video`, `lms-access` (embed URL only; real playback unverified) ·
5 upload failure + retry — `lms-video` (mock) · 6 import, no duplicates — `lms-import` ·
7 locked lesson blocked — `lms-access` · 8 teacher blocked on foreign course —
`lms-curriculum`, `lms-quiz`, `lms-live` · 9 progress saved — `lms-progress` ·
10 quiz attempt + result — `lms-quiz` (+UI) · 11 progression blocked — `lms-access`,
`lms-quiz` · 12 unlock when met — `lms-access`, `lms-quiz` · 13 question + reply —
`lms-discussions` (+UI) · 14 live lesson for eligible only — `lms-live` · 15 reschedule
+ cancel — `lms-live` · 16 provider / Meet errors — `lms-video`, `lms-live` (mocks) ·
17 existing features — `regression.test.js` (32 original tests, unchanged, passing).

### Upgrade (migration) check — run after Phase 9
A database was created and filled by the ORIGINAL code (`e5744ec`: course, class,
student, enrolment, payment), then the final code was started on the same `DATA_DIR`:
the student's due/balance stayed 40/25, the old course became `onsite`/`draft`,
curriculum endpoints worked on it, the payment was intact, a second boot on the migrated
database was clean, and neither server log contained errors. (The first attempt at this
check was invalid — a stale old-version process kept the port — and was redone.)

### Known limitations / risks
- YouTube/Vimeo videos are not protected once the link is known (stated in UI + docs).
- Meet links can be re-shared; rely on Meet's host admission.
- Attachments live in `DATA_DIR/attachments` — not included in the in-app DB backup.
  **Resolved in the release audit:** `npm run backup` / `npm run restore` cover the
  database + attachments (see `docs/LMS_RELEASE_READINESS.md` §4).
- Login-throttle and the reminder loop are per process (single-instance deployment, as
  before). SQLite remains adequate for one institute; very high concurrency would
  justify revisiting (see `PROJECT_HISTORY.md`).
- `public/js/lms.js` (~1.4k lines) is separate from `app.js` but still a single file.
- Real external integrations (Bunny, Google) require an operator test after setup.

### Remaining tasks
1. Configure Bunny Stream and/or Google per `docs/LMS_SETUP.md` and run the manual
   verification steps listed there (closes Phase 4 and the integrated part of Phase 9).
2. Phone test of a real Meet lesson (guest admission, Google-account requirement).
3. Optional: ZIP curriculum bundles (needs an approved dependency), automatic Meet
   attendance (Workspace + Meet REST API), e-mail/WhatsApp notifications (provider).
