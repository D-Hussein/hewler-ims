# Project history, decisions and known limitations

Read this when a task touches an area below. CLAUDE.md holds the rules that apply to
every task; this file holds the *why* and the history behind them.

## Timeline (what was built, in order)
1. Core system: students, teachers, courses, classes (multi-teacher), attendance, payments,
   monthly vs one-time fees with weekly proration, discounts, expenses, accounts summary,
   dashboard, schedule, backup download, role accounts (admin/staff/teacher/student),
   self-service portals, exams & results, teacher notes, class closure with pass/fail,
   student withdrawal, printable invoices and student ID cards (with QR).
2. Full pre-launch audit, then three fix phases (IDs below).
3. Archive/restore UI and terminal admin recovery (closed the two remaining gaps).
4. Public welcome page at `/` (login moved to `/login`), new navy/gold logo identity,
   whole-app visual rebrand to match it.
5. Bug: teacher notes overwrote the student's own note (`notes` vs `teacherNotes`) — fixed.
6. Editable printed invoice (all 10 fields editable, per-field show/hide remembered per
   device, nothing sent to the server — printing never changes balances).
7. Per-course student discounts (replace, not stack) + time-proportional schedule grid.
8. Bug: schedule edit/delete buttons clipped on short lessons — pinned inside the card.
9. Repository preparation: `DATA_DIR`, `npm test` suite, CLAUDE.md, CI.
10. Online learning (LMS, phases 0–9) — see `ONLINE_LEARNING_IMPLEMENTATION_PLAN.md`;
    release audit + full backup/restore (`npm run backup|restore`) — `LMS_RELEASE_READINESS.md`.
11. Finance: student payments editable (and deletable from the profile too); nested
    expense items ("folders") with per-item and per-month reports; editable expenses;
    fixed-assets register in Accounts. Legacy free-text expense items were linked at
    startup to a top-level item of the same name — only the new `category_id` column
    is filled, no existing value is modified (idempotent).

## Audit findings and how they were closed
- SEC-01 hardcoded JWT fallback (forged admin tokens worked) → `utils/secret.js`; prod refuses weak/missing secret, dev generates `data/.jwt-secret`.
- SEC-02 default `admin123` → random first-admin password, printed once + `data/initial-admin-password.txt` (0600).
- SEC-03 public QR endpoint leaked usernames & was enumerable → random `card_token`, name-only lookup, `/auth/scan-login`.
- SEC-04 no login rate limit → `utils/loginThrottle.js` (6 fails/account → 10 min; 20/IP → 15 min; in-memory).
- SEC-05 stack traces leaked → global error handler with reference ids.
- SEC-06 open CORS → same-origin by default, `CORS_ORIGINS` allow-list, localhost in dev.
- DATA-01..04 cascade deletes erased payments/salaries/attendance; course delete zeroed dues → archive instead of delete; LEFT JOINs.
- DATA-05 startup cleanup silently deleted valid attendance → removed; manual `check:/fix:attendance`.
- BUG-01 photo 100kb body limit vs 3MB check → 2mb body limit, 1.5M-char photo cap, clear 413.
- BUG-02/03 attendance date/status and exam score validation → `utils/validate.js`.
- BUG-04 password change didn't end sessions → `users.password_version` in the JWT.
- BUG-05 last admin could demote/delete self → guarded.
- BUG-06 duplicate payments → 20-second server-side duplicate window (409) + disabled buttons.
- BUG-07 withdrawn students in exam rosters → excluded unless enrolled on exam day or already graded.
- Phase 3: NF-01/02 validation, TZ-01 timezone (`utils/clock.js`), SCH-01/02 teacher & self overlap, payroll warnings, audit log, PERF-01 (1601 → 3 queries, byte-identical output), DEAD-01 kept (legacy teacher pay columns unused, deliberately not dropped).

## Known limitations / open decisions
- `APP_TIMEZONE` defaults to `Asia/Baghdad`; the institute is in Al-Hasakah → production should set `Asia/Damascus` (same offset today).
- Login throttle state is in-memory (resets on restart).
- No per-course "exempt from general discount" option yet.
- Printed invoice edits are not recorded anywhere (by design).
- Very short lessons stretch the schedule's vertical scale (taller page).
- No email-based password reset; recovery is admin- or terminal-based.
- Frontend is one large `public/js/app.js`; consider splitting into modules before large new areas (e.g. online lessons).
- SQLite is fine for a single institute; online lessons/many concurrent users may justify PostgreSQL — decide before building that phase.

## Production checklist (operator, not code)
`JWT_SECRET` (32+ chars) · `NODE_ENV=production` · `APP_TIMEZONE=Asia/Damascus` · HTTPS via reverse proxy ·
`chmod 700 data && chmod 600 data/institute.db` · scheduled off-server backups · delete `data/initial-admin-password.txt` after first login.
