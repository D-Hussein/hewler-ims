# Study tools (المذاكرة)

Self-study for every subject — languages, programming, drawing, and later school subjects
such as maths, physics and sciences. Built in five phases on branch `claude/study-tools`:

| Phase | What | Main files |
|---|---|---|
| S1 | Flashcards with spaced repetition (FSRS), images/audio, points | `utils/flashcards.js`, `routes/study.js`, `routes/studyManage.js`, `utils/media.js`, `public/js/fsrs.js`, `public/js/study.js` |
| S2 | Self-checking practice sets (Duolingo-style) | `utils/practice.js`, `routes/practice.js`, `routes/practiceManage.js`, `public/js/practice.js` |
| S3 | Assignments + teacher completion report + due reminders | `utils/assignments.js`, `routes/assignments.js`, `routes/assignmentsManage.js`, `public/js/assignments.js` |
| S4 | Installable web app; flashcards offline with sync | `public/sw.js`, `public/manifest.webmanifest`, `public/js/offline.js` |
| S5 | Android app (Capacitor) with local reminders | `../mobile/`, `public/js/native.js`, `../.github/workflows/android.yml` |

AI features were discussed and deliberately **deferred**.

## Decisions (agreed with the institute)

- **No leaderboard, no streaks, no badges.** A student collects **points per course**
  (visible to the student and to the course's staff/teachers, never ranked):
  1 per flashcard review (once per card+direction per day), 2 per practice question
  correct on the first try (once per question, ever), 5 per finished practice set (once
  per set per day), 10 per completed assignment (once).
- **Teachers do not see everything a student does.** They see per-student results only
  for **assignments** (done or not, when, late, score/progress, the hand-in). For plain
  practice sets they see aggregates (how many students tried, average score).
- **Small media only**: images ≤ 300 KB (the browser shrinks photos to fit, max 1280 px),
  audio ≤ 1 MB (record in the app or pick a file). A student's own files share a 50 MB
  quota. The type is checked from the file's bytes (JPEG/PNG/WebP; WebM/Ogg/M4A/MP3/WAV).
- Text supports `$math$` / `$$display math$$` (KaTeX, vendored), ```` ``` ```` code blocks,
  and `{{answer}}` blanks (`{{colour|color}}` accepts either).

## Flashcards (S1)

- **Decks**: institute decks per course (staff, or the teachers of the course's classes;
  draft/published; CSV import `front,back,note,type`, all-or-nothing, duplicates skipped)
  and the student's **own private decks** (optionally linked to one of their courses).
  Students choose which institute decks to study ("ابدأ الدراسة"); stopping keeps the
  memory state.
- **Card types**: basic, reverse (studied in both directions), cloze.
- **Scheduling**: FSRS v4.5 with default weights and 90 % target retention
  (`public/js/fsrs.js`, the same file on the server and in the browser). "لم أتذكر"
  brings the card back after 10 minutes. The daily queue = all due cards + new cards up
  to the student's daily allowance (default 20, settings).
- Reviews carry a `clientId`; a repeated one is ignored (offline sync, retries).

## Practice sets (S2)

Seven question types: multiple choice (one or several correct), true/false, short text,
number (with ± tolerance; accepts ٠-٩ digits and `,`/`٫` decimals, `a/b` fractions),
ordering (tap words in order), matching (tap pairs), fill-in-the-blanks.

Short answers are compared leniently: case (optional), spacing, punctuation at the
edges, Arabic diacritics and tatweel, أ/إ/آ/ا, ى/ي, ة/ه, ؤ/و, ئ/ي and digit shapes do
not matter.

Flow: one question at a time → «تحقّق» → immediate feedback with the correct answer and
the explanation → «متابعة». The **first answer decides the score**; a wrong question
comes back once at the end (unscored). Attempts survive a reload (resumed for 24 h).

**Answer keys never reach a student early**: the attempt carries options/items shuffled
with opaque ids; the key for a question is returned only after it is answered.

## Assignments (S3)

A teacher gives **one class** (they teach) one of:

- **practice** — a published practice set; done when an attempt started from the
  assignment is finished (and ≥ the minimum score, if set). The best score is kept.
- **deck** — a published deck; the class is subscribed; done when every card direction
  has been studied once (progress % shown meanwhile).
- **submission** — the student hands in text and/or an image/audio file (their own
  upload). The teacher can add feedback and a score (audited; notifies the student;
  the hand-in is then locked).

Students are notified in the app when an assignment is given, and reminded once from
the day before the due date (`STUDY_REMINDER_INTERVAL_MS`, default 30 min). Completion
after the due date is marked "late".

## Offline + installable web app (S4)

- `manifest.webmanifest` + icons: "Add to home screen" on phones.
- `sw.js` caches the app's own files (network first; cached copy when offline). It never
  caches `/api` — private data is handled by `offline.js`.
- `offline.js` keeps an **offline pack** (`GET /api/study/offline-pack`: every card
  direction of the decks being studied, with memory state) in IndexedDB and the card
  media in Cache Storage. Without a connection the queue is computed on the device with
  the same FSRS code; ratings go to an **outbox** and are sent in order on reconnect
  (`POST /api/study/review/batch`, idempotent by `clientId`).
- The app opens offline with the remembered profile (it no longer logs out when the
  server is unreachable). Logout sends pending reviews first and clears all offline data.
- **Only flashcards work offline.** Practice and assignments need a connection — answer
  keys must not be stored on devices.

## Android app (S5)

See `../mobile/README.md`. Summary: Capacitor wraps the same `public/` files; reminders are
**local notifications** scheduled on the phone (a daily review time chosen in study
settings; the evening before and the morning of each assignment's due date), so they
fire without a connection. The APK is built by GitHub Actions
(`.github/workflows/android.yml`) and downloaded from the run's artifacts.

Server requirement for the app: `CORS_ORIGINS=https://localhost` (the app's origin).

## API summary

Students (`role=student`, identity from the token only):
`/api/study/overview|decks|review|review/batch|offline-pack|settings|points`,
`/api/practice/sets|attempts/:id|attempts/:id/answers|attempts/:id/finish`,
`/api/assignments[/:id[/submit]]`.

Staff/teachers: `/api/study-manage/decks|cards|points`, `/api/practice-manage/sets|questions`,
`/api/assignments-manage[/classes|/:id|/:id/review/:studentId]`.

Media: `PUT /api/media?kind=image|audio[&courseId=]` (authenticated; course files need
course management rights), `GET /api/media/:id?e=&s=` (signed link, valid until the end
of the next UTC day).

## Tests

`tests/study-flashcards.test.js`, `study-practice.test.js`, `study-assignments.test.js`,
`study-offline.test.js` (+ media in `backup.test.js`).

## Known limitations / next steps

- The APK is a debug-signed build for direct installation. Publishing on Google Play
  needs a release keystore (kept as a GitHub secret) and a signing step.
- Media files are never deleted automatically (archived cards keep theirs, by design:
  nothing is hard-deleted). A cleanup report could be added later.
- Server-side push notifications (FCM) are not used; reminders are local to the device,
  plus in-app notifications.
- AI features (generating cards/questions, grading free text) are deferred.
