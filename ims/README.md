# Institute Management System

A self-hosted web application for running a school or training institute:
student registration, teachers, courses, classes, attendance, and tuition
payments — backed by a real database, with password-protected login.

## What it's built with

- **Backend:** Node.js + Express (REST API)
- **Database:** SQLite, a real embedded database stored as a single file at
  `data/institute.db`. No separate database server to install or manage.
  It comfortably handles a single institute's records (thousands of
  students, years of attendance and payment history).
- **Auth:** Username/password login, passwords hashed with bcrypt,
  sessions via JWT tokens.
- **Frontend:** Plain HTML/CSS/JavaScript — no build step, no framework
  to install, easy for another developer to open and modify directly.

## 1. Requirements

- [Node.js](https://nodejs.org) version 18 or newer. To check what you have:
  ```
  node -v
  ```

## 2. Setup

```bash
# 1. Unzip the project, then move into it
cd institute-management-system

# 2. Install dependencies
npm install

# 3. Create your environment file
cp .env.example .env
```

Now open `.env` in a text editor and set:
- `JWT_SECRET` — a long random string used to sign login sessions.
  Generate one with:
  ```
  node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
  ```
  **Required in production.** With `NODE_ENV=production` the server
  refuses to start if this is missing, left at the placeholder value, or
  shorter than 32 characters — a guessable key would let anyone forge an
  administrator session. For local development you can leave it unset:
  a random secret unique to your machine is created once and kept in
  `data/.jwt-secret`.
- `ADMIN_USER` / `ADMIN_PASSWORD` — the first admin account, created only
  on the very first run. There is **no default password**: leave
  `ADMIN_PASSWORD` unset and a strong random one is generated, printed
  once on the console, and written to
  `data/initial-admin-password.txt` — log in, change it via
  "تغيير كلمة المرور", then delete that file. If you do set it yourself,
  it must be at least 8 characters.

## 3. Run it

```bash
npm start
```

Then open **http://localhost:4000** in your browser and sign in with the
admin credentials shown in the console on that first run (also saved to
`data/initial-admin-password.txt` when generated automatically).

## 4. What's included

- **Students** — registration with name, primary + secondary phone,
  email, address, guardian contact, notes; a profile page per student
  showing enrolled classes, attendance percentage, and full payment
  history with running balance. Each student can also have a personal
  **discount** (a fixed amount or a percentage), scoped either
  **permanently** (applied to every fee forever), to a **single month**,
  or to a **range of months** — outside that window, fees are charged in
  full. Month-scoped discounts only affect monthly subscription courses,
  since one-time course fees aren't tied to a specific month. Prefer a
  **percentage** discount over a fixed dollar amount for a reduced
  ongoing monthly rate — a fixed discount doesn't scale down correctly
  against a prorated partial month, while a percentage does.
  The student list can be filtered by status (active/inactive) and by
  which class they're currently in, alongside the usual name/phone
  search — useful once the list grows past a handful of names.
- **Teachers** — contact info, specialty, and which classes they're
  assigned to (a class can have more than one eligible teacher, e.g. a
  substitute — but each attendance session records exactly one teacher as
  having actually taught it).
- **Teacher payroll** — pay is set manually per class, per month: a total
  budget for that class that month, *and* how many lessons it's meant to
  cover (both set up front, so the rate per lesson is fixed from day one
  rather than shifting as lessons happen). Whichever teacher taught a
  given lesson earns that lesson's share (`budget ÷ planned lesson
  count`). Editing one month's budget never touches any other month.
  What's owed is calculated automatically and shown alongside actual
  salary payments on the Teacher Payments page, with a full class/month
  breakdown.
- **Teacher notes / progress reports** — from their own portal, a
  teacher can leave a note about a specific student in a specific class
  (a monthly report, a progress remark, etc.). It's saved permanently to
  that student's record — visible to admins on the student's profile,
  and to the student themselves if they have a login. An admin can also
  add or remove notes; a teacher can only remove their own.
- **Courses** — name, tuition fee, duration, description.
- **Classes** — linked to a course and a teacher, with a schedule/room,
  and a roster of enrolled students you manage from the class page.
  A class can be **closed** once it's finished: this permanently freezes
  further tuition billing and teacher-pay accrual as of that date (past
  amounts already owed are untouched), and records each enrolled
  student's pass/fail outcome to their permanent record.
  A single student can also **withdraw** from just one class (with a
  date you choose) without deleting their enrollment history — billing
  for that class stops accruing after the withdrawal date, and that
  final month is prorated by week, mirrored from the enrollment rule:
  the earlier in the month they withdraw, the less they owe for it
  (roughly 25% in week one, up to the full month in week four). A
  withdrawal can be reversed if entered by mistake.
- **Exams** — create an exam for a class (title, date, total marks,
  notes) and enter each student's score in a simple grading grid.
  Results (score, percentage, and any per-student note) show up
  automatically on that student's profile — visible to admins and to
  the student themselves if they have a login. Teachers can also create
  exams and enter grades for their own assigned classes from their
  portal.
- **Attendance** — admin/staff pick a class and any date (past or
  present), mark each student Present/Late/Absent, and browse past
  sessions for that class; editing an already-past date asks for
  confirmation first ("هل أنت متأكد من رغبتك في تعديل حضور درس ... يوم
  ...؟"). **Teachers**, from their own portal, can only ever record
  *today's* attendance — no date picker, and no visibility into past
  sessions at all (enforced by the server too, not just hidden in the
  UI) — editing history is admin-only. A student only ever shows up
  for dates within their actual enrollment window in that class —
  never before the day they joined, and not after the day they
  withdrew, so a newly-added student can't appear as having attended
  sessions that happened before they enrolled.
- **Weekly schedule** — a day-by-day timetable of every class's time
  slots and room, with automatic conflict detection so two classes can
  never double-book the same room at the same time. Teachers and
  students each see their own filtered copy of it (only the classes
  they teach or are enrolled in) from their own portal.
- **Payments** — record tuition payments per student; every student's
  balance (amount owed) is calculated automatically from their enrolled
  classes' fees minus what they've paid. Admins and staff always see the
  full running total. A student's own "الرسوم والمدفوعات" tab shows a
  gentler summary instead of a lifetime total: if there's no backlog
  (only the latest month might be pending) it just shows that month;
  if an older month is still unpaid, it lists exactly which months and
  the total needed to catch up, plus a one-line status message ("جميع
  الرسوم مدفوعة" or "رسوم شهر X تستحق الدفع"). Their payment history
  there shows only the 3 most recent payments.
  A recorded payment can be **corrected or deleted** (by admin/staff) from
  the Payments page or the student's profile — amount, date, method, note,
  class and month. The student's balance is recalculated at once and the
  before/after values are written to the audit log. (A payment entered for
  the wrong student is deleted and re-entered for the right one.)
- **Accounts (الحسابات)** — this month's and all-time revenue, expenses
  (including teacher salaries) and profit, plus:
  - **Expenses by item, like folders** — expense items can contain
    sub-items to any depth (up to 6 levels), e.g. `فواتير / فواتير كهرباء /
    فاتورة الكهرباء - شهر 9`. Every item shows the total of everything
    inside it; open an item to see its sub-items, a month-by-month
    breakdown, and its expenses, for all time, one month or one year. Items
    can be renamed and moved (their expenses follow) and deleted when empty;
    every expense can be edited or deleted (audited). Expenses recorded
    before items existed were placed under a top-level item of the same name.
  - **Assets (الأصول)** — a register of the institute's devices, furniture
    and equipment: category, quantity, purchase date and cost, estimated
    current value, location, and status (in use / disposed). Shows totals
    and value by category. Assets do not change the profit figures — if an
    asset was paid from the institute's cash, record that payment as an
    expense too.
- **Printable invoices** — from a student's profile, print a formatted
  fee notice (شعار المعهد, original fee, discounted rate if one applies,
  total due, amount paid, remaining balance) for any one of their
  classes. You're prompted for the billing period label and an optional
  note each time before it opens in a new tab ready to print — choose
  "Save as PDF" as the printer to get a PDF file. Rendered as real HTML
  in the browser, so Arabic text always displays correctly with no
  special fonts or plugins needed.
- **Student photos and ID cards** — upload a personal photo and date of
  birth on a student's profile (the photo is resized and compressed to
  a small JPEG right in the browser before it's saved, so this stays
  lightweight regardless of the original file). Admin accounts (not
  staff) can also print a landscape-format student ID card — logo,
  photo, name, date of birth, registration date, and a real QR code —
  the same "opens in a new tab, ready to print/save as PDF" flow as
  invoices. **Scanning that QR code** opens a password-only prompt
  (their name is shown, but no other data) — entering their account
  password logs straight into that student's own portal. No other
  details are ever shown before the password is verified. This reuses
  each student's existing login (see Roles and accounts, below) rather
  than a separate mechanism, so changing their password also changes
  what unlocks their card.
- **Public welcome page** — visiting `/` without a session shows the
  institute's landing page (logo, programmes, address, WhatsApp and
  Instagram). "تسجيل الدخول" goes to `/login`. Visitors who already have a
  session skip it and go straight to their dashboard. The only data it
  reads is `GET /api/public/stats`, a single aggregate student count
  (active + inactive, archived excluded, cached 60 s) — no auth, no
  personal data.
- **Dashboard** — headcounts, this month's revenue, total outstanding
  balance, and today's attendance rate.

- **Online learning (LMS)** — every course is either *on-site* or *online*. Courses get a
  curriculum (modules → lessons with video, PDFs/attachments and links), bulk import from
  CSV/JSON, lesson release rules (manual, scheduled, after the previous lesson, after
  passing a quiz), progress tracking, online quizzes (multiple choice, true/false,
  hand-graded text) with attempts and time limits, per-lesson questions & comments,
  in-app notifications, and live lessons on Google Meet. Videos are hosted on YouTube /
  Vimeo / Bunny Stream, never on this server. See `docs/LMS_SETUP.md` for the optional
  Bunny Stream and Google settings.

- **Study tools (المذاكرة)** — for every subject (languages, programming, drawing, maths,
  sciences): flashcards with smart spaced repetition (FSRS) made by the institute or by the
  student; self-checking practice sets in a Duolingo-like flow (multiple choice,
  true/false, short text with lenient matching, numbers with tolerance, ordering,
  matching, fill-in-the-blanks); math formulas (KaTeX), code blocks, small images and
  audio clips; per-course points (no leaderboards). Teachers give assignments (a practice
  set, a deck to study, or a hand-in) and see only completion and score. Flashcards work
  offline (installable web app), and an Android app adds local reminders. See
  `docs/STUDY_TOOLS.md` and `../mobile/README.md`.

- **Content marketing (التسويق)** — staff turn courses, lessons, PDFs, flashcards or a
  typed brief into Instagram posts, carousels, stories and reels: an AI (any free
  OpenAI-compatible provider) proposes ideas and writes the text; the institute's own
  templates draw the images; reels are rendered to MP4 with ffmpeg. See `docs/MARKETING.md`.

## 5. Roles and accounts

The system has four roles, each with a different scope of access:

- **Admin** — full access to everything, including creating and managing
  other accounts (the only role that can do this).
- **Staff** — full access to the same admin surface (students, teachers,
  courses, classes, payments, accounts, etc.) except it cannot manage user
  accounts.
- **Teacher** — a login linked to one specific teacher record. Sees only
  their own assigned classes and roster, and can only take attendance for
  those classes (attendance is always saved under their own name — they
  can't record it on behalf of another teacher). No access to other
  students' financial data, other teachers, or any admin pages.
- **Student** — a login linked to one specific student record. A
  read-only "my profile" view (classes, attendance percentage, notes,
  exam results) plus a separate **"الرسوم والمدفوعات" (Fees & Payments)**
  tab and a schedule tab. Cannot see any other student's data or edit
  anything.

Manage all of this from **"المستخدمون" (Users)**, visible in the sidebar
only to admin accounts.

**Teacher and student logins are created automatically.** Every time you
add a new teacher or a new student, the system also creates their login
right away:
- **Username:** their full name (if that name is already taken, a
  disambiguator like `" (2)"` is appended automatically).
- **Default password:** the last 6 digits of their phone number (with
  leading zeros added if the phone has fewer than 6 digits).

Right after saving, a dialog shows you that username and password —
**this is the only time the password is shown**, so note it down or
share it with the person immediately. You don't need to do anything in
the Users page for this — it happens automatically on every new teacher
or student.

**Anyone can change their own password** from inside the app: click
"تغيير كلمة المرور" in the sidebar (below your name), enter your current
password and a new one (minimum 6 characters). This works for every
role — admin, staff, teacher, and student alike — and doesn't require
admin involvement. The same thing is available via the API if you'd
rather script it:

```bash
curl -X POST http://localhost:4000/api/auth/change-password \
  -H "Authorization: Bearer YOUR_TOKEN" -H "Content-Type: application/json" \
  -d '{"currentPassword":"old-password","newPassword":"new-password"}'
```
(Your token is whatever is stored under `ims_token` in the browser's
local storage after logging in — open DevTools → Application → Local
Storage to copy it.)

## 6. Backing up your data

Everything lives in `data/`: the database `data/institute.db` plus uploaded files
(`data/attachments/` for lesson files, `data/media/` for study images/audio).
`npm run backup` copies all of them. There are two ways to back it up:

**From the app (manual, one click):** log in as an admin, go to
**"المستخدمون" (Users)**, and click "⬇ تنزيل نسخة الآن" — it downloads
the current database file straight to your device.

**Automatically (recommended for real use):** take a full backup (database
+ lesson attachments, see below) somewhere safe (external drive, cloud
storage, etc.) on a regular schedule — for example, a nightly cron job on
the server:

```bash
0 2 * * * cd /path/to/institute-management-system && npm run backup -- --out /path/to/backups
```

**Full backup including lesson attachments (online learning):** the in-app
button contains the database only. Lesson files (PDFs etc.)
live in `data/attachments/`. On the server run:

```bash
npm run backup                         # → data/backups/hewler-backup-<time>/
npm run backup -- --out /path/to/usb   # or any other folder
```

It takes a consistent snapshot of the database while the app keeps running, copies
every attachment, and writes `manifest.json` with a SHA-256 checksum of each file.
Secrets (`.env`, `data/.jwt-secret`) are deliberately **not** included — keep `.env`
in a password manager. To restore, into a new empty folder (existing data is never
overwritten; every checksum and the database integrity are verified first):

```bash
npm run restore -- /path/to/hewler-backup-<time> --to /srv/hewler-data-restored
# then stop the app and start it with DATA_DIR=/srv/hewler-data-restored
```

Whichever way you back up, store the copy somewhere **other than the
server itself** — a backup that lives on the same machine doesn't protect
you if that machine is lost, wiped, or its disk fails.

## 7. Running it for real (deployment)

For actual day-to-day use by your institute, run this on a small server
(a $5/month VPS is plenty) instead of your own laptop:

1. Copy the project to the server, run `npm install --production`, set up
   `.env` there.
2. Keep it running permanently with a process manager, e.g.
   [pm2](https://pmm2.keymetrics.io/):
   ```
   npm install -g pm2
   pm2 start server.js --name institute
   pm2 save
   pm2 startup
   ```
3. Put it behind a reverse proxy (nginx or Caddy) with HTTPS, so staff
   access it at `https://your-domain.com` instead of a bare IP/port.
   Caddy makes HTTPS nearly automatic:
   ```
   your-domain.com {
     reverse_proxy localhost:4000
   }
   ```
4. Make sure `data/` is backed up regularly (see above).

If you'd rather not manage a server yourself, this app also runs as-is on
most Node-friendly hosts (Railway, Render, a DigitalOcean droplet, etc.) —
just make sure the `data/` directory persists between deploys (use a
persistent disk/volume), otherwise your database resets on every deploy.

## 8. Project structure

```
institute-management-system/
├── server.js              # Express app entry point
├── db/db.js                # SQLite connection + schema (auto-created on first run)
├── middleware/auth.js       # JWT auth check
├── routes/                  # One file per resource: students, teachers,
│                             # courses, classes, attendance, payments, auth
└── public/                  # Frontend (no build step)
    ├── index.html
    ├── css/style.css
    └── js/
        ├── api.js           # fetch() wrapper with auth header
        └── app.js            # All views, routing, forms
```

## 9. Branding

The institute name and logo live in `public/index.html` (search for
`معهد هولير` and `/images/logo.png`), and the logo files themselves are at
`public/images/logo.png` (used in the sidebar and login screen) and
`public/images/favicon.png` (browser tab icon). To rebrand later, just
replace those two image files and update the name in `index.html` — no
other file needs to change.

## 10. Extending it

Everything is plain, readable code with no hidden framework magic, so
it's meant to be modified directly. Some natural next additions:

- **Reports / CSV export** — add a route that runs a SQL query and
  streams a CSV, e.g. an income report by month or an attendance report
  per class.
- **SMS/email reminders** for outstanding balances — hook a provider
  (Twilio, etc.) into `routes/payments.js`.
- **Self-registration / password reset for students** — currently only an
  admin can create accounts; you could add a "forgot password" flow via
  email if the institute wants students to self-serve.
- **Switch to PostgreSQL** later if you outgrow SQLite (unlikely for a
  single institute) — the SQL is isolated in `db/db.js` and the
  `routes/*.js` files, so it's a contained change.

## 11. Security notes

- Change the first admin password immediately after your first login,
  then delete `data/initial-admin-password.txt`.
- Set `JWT_SECRET` **and** `NODE_ENV=production` before going live.
- Removing a student, teacher, class or course **archives** it rather
  than deleting it: the row leaves the working lists but all payments,
  salary records, attendance and results are preserved, so historical
  accounting figures never change retroactively. Archiving is fully
  reversible from the **"الأرشيف"** page: it lists everything archived
  along with how much history each item still carries, and one click
  restores it. Restoring a student or teacher also issues them a fresh
  login (with a new password), since archiving removed the old one.
- Attendance records outside a student's enrolment window are no longer
  cleaned up automatically at startup. Use `npm run check:attendance`
  for a read-only report, and `npm run fix:attendance` to apply it
  (it takes a database backup first).
- **Locked out of the admin account?** Recovery runs from the server's
  own terminal, never over the web:
  ```
  npm run admin:list                  # which admin accounts exist
  npm run admin:reset -- <username>   # new random password for one
  npm run admin:create -- <username>  # create a new admin
  ```
  Having shell access to the machine is the proof of ownership, so no
  email service is needed and no "forgot password" page is exposed to
  the internet. Every recovery is written to the audit log, and it ends
  all existing sessions for that account.
- Auto-generated teacher/student passwords (last 6 digits of their
  phone) are convenient but predictable — encourage everyone to change
  theirs via "تغيير كلمة المرور" soon after their first login. Repeated
  wrong guesses are throttled server-side (6 failures locks that account
  for 10 minutes; 20 from one address locks the address for 15).
- Changing a password signs that account out everywhere else: every
  session issued before the change stops working on its next request,
  while the device that made the change stays signed in.
- Printed ID-card QR codes carry a random per-student token, never the
  student id, and scanning one reveals only the student's name until
  their password is entered.
- Cross-origin requests are denied by default (see `CORS_ORIGINS`).
- Set `APP_TIMEZONE` to the institute's timezone. Every "today" and "this
  month" calculation uses it, so a wrong value shifts billing cutoffs and
  the teacher attendance lock by a few hours around midnight. The server
  prints the timezone it resolved on every startup.
- Sensitive actions (payments, salaries, expenses, edits to past
  attendance, role and password changes, archiving) are written to an
  append-only audit log, visible to admins under "سجل العمليات". It
  never stores passwords, and nothing in the app can edit or delete it.
- Keep `.env` (and especially `JWT_SECRET`) out of version control —
  it's already in `.gitignore`.
- Always run this behind HTTPS if it's reachable outside your own
  computer (see the reverse proxy note above).


## Development

- `npm test` runs the full regression suite. Each run starts the real server against a
  temporary database (`DATA_DIR`) that is deleted afterwards — it never touches `./data`.
- `DATA_DIR=/some/path npm start` runs the app against a different data folder (handy for
  a demo or a second environment). Default: `./data`.
- Tests run automatically on GitHub for every push and pull request (`.github/workflows/test.yml`).
- Working with Claude Code: project rules live in `CLAUDE.md`; history and decisions in
  `docs/PROJECT_HISTORY.md`; future plans in `docs/ROADMAP.md`.
