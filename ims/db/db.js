const Database = require("better-sqlite3");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const bcrypt = require("bcryptjs");

// Where the database and generated secrets live. Defaults to ./data exactly as before;
// DATA_DIR lets the automated tests (and any second environment) use a separate folder
// so they can never touch the real institute database.
const dataDir = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(__dirname, "..", "data");
if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });

const db = new Database(path.join(dataDir, "institute.db"));
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

function columnExists(table, column) {
  return db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
}
function ensureColumn(table, column, definition) {
  if (!columnExists(table, column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

function initDb() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      name TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'staff',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS students (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      phone TEXT NOT NULL,
      phone2 TEXT,
      email TEXT,
      address TEXT,
      guardian_name TEXT,
      guardian_phone TEXT,
      enroll_date TEXT,
      notes TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS teachers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      phone TEXT NOT NULL,
      email TEXT,
      specialty TEXT,
      hire_date TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS courses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      description TEXT,
      fee REAL NOT NULL DEFAULT 0,
      fee_type TEXT NOT NULL DEFAULT 'one_time',
      duration TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS classes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      course_id INTEGER REFERENCES courses(id) ON DELETE SET NULL,
      teacher_id INTEGER REFERENCES teachers(id) ON DELETE SET NULL,
      schedule TEXT,
      room TEXT,
      capacity INTEGER,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS class_students (
      class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
      student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
      enrolled_at TEXT DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (class_id, student_id)
    );

    CREATE TABLE IF NOT EXISTS attendance_sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
      date TEXT NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(class_id, date)
    );

    CREATE TABLE IF NOT EXISTS attendance_records (
      session_id INTEGER NOT NULL REFERENCES attendance_sessions(id) ON DELETE CASCADE,
      student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
      status TEXT NOT NULL DEFAULT 'present',
      PRIMARY KEY (session_id, student_id)
    );

    CREATE TABLE IF NOT EXISTS payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
      amount REAL NOT NULL,
      date TEXT NOT NULL,
      method TEXT,
      note TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS teacher_payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      teacher_id INTEGER NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
      amount REAL NOT NULL,
      date TEXT NOT NULL,
      note TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS expenses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      category TEXT NOT NULL,
      amount REAL NOT NULL,
      date TEXT NOT NULL,
      note TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS schedule_slots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
      day_of_week INTEGER NOT NULL,
      start_time TEXT NOT NULL,
      end_time TEXT NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS class_teachers (
      class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
      teacher_id INTEGER NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
      PRIMARY KEY (class_id, teacher_id)
    );

    CREATE INDEX IF NOT EXISTS idx_class_students_student ON class_students(student_id);
    CREATE INDEX IF NOT EXISTS idx_attendance_records_student ON attendance_records(student_id);
    CREATE INDEX IF NOT EXISTS idx_payments_student ON payments(student_id);
    CREATE INDEX IF NOT EXISTS idx_teacher_payments_teacher ON teacher_payments(teacher_id);
    CREATE INDEX IF NOT EXISTS idx_expenses_date ON expenses(date);
    CREATE INDEX IF NOT EXISTS idx_schedule_slots_class ON schedule_slots(class_id);
    CREATE INDEX IF NOT EXISTS idx_schedule_slots_day ON schedule_slots(day_of_week);
    CREATE TABLE IF NOT EXISTS class_monthly_pay (
      class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
      month TEXT NOT NULL,
      amount REAL NOT NULL DEFAULT 0,
      planned_sessions INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (class_id, month)
    );

    CREATE TABLE IF NOT EXISTS class_completions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
      class_id INTEGER REFERENCES classes(id) ON DELETE SET NULL,
      class_name TEXT NOT NULL,
      course_name TEXT,
      result TEXT NOT NULL,
      closed_at TEXT NOT NULL,
      note TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_class_teachers_teacher ON class_teachers(teacher_id);
    CREATE TABLE IF NOT EXISTS student_notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
      class_id INTEGER REFERENCES classes(id) ON DELETE SET NULL,
      teacher_id INTEGER REFERENCES teachers(id) ON DELETE SET NULL,
      class_name TEXT,
      course_name TEXT,
      note TEXT NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_class_completions_student ON class_completions(student_id);
    CREATE TABLE IF NOT EXISTS exams (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      exam_date TEXT,
      total_marks REAL NOT NULL DEFAULT 100,
      notes TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS exam_results (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      exam_id INTEGER NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
      student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
      score REAL,
      note TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(exam_id, student_id)
    );

    -- A discount for one student on ONE course. Uses the same discount_* column names
    -- as students, so the existing billing maths reads it unchanged. When a row exists it
    -- REPLACES the student's general discount for that course only.
    CREATE TABLE IF NOT EXISTS student_course_discounts (
      student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
      course_id INTEGER NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
      discount_type TEXT NOT NULL,
      discount_value REAL NOT NULL DEFAULT 0,
      discount_scope TEXT NOT NULL DEFAULT 'always',
      discount_start_month TEXT,
      discount_end_month TEXT,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (student_id, course_id)
    );

    CREATE TABLE IF NOT EXISTS audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      at TEXT NOT NULL,
      user_id INTEGER,
      username TEXT,
      role TEXT,
      action TEXT NOT NULL,
      entity TEXT,
      entity_id TEXT,
      summary TEXT,
      before_json TEXT,
      after_json TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_audit_at ON audit_log(at);
    CREATE INDEX IF NOT EXISTS idx_audit_entity ON audit_log(entity, entity_id);
    CREATE INDEX IF NOT EXISTS idx_student_notes_student ON student_notes(student_id);
    CREATE INDEX IF NOT EXISTS idx_exams_class ON exams(class_id);
    CREATE INDEX IF NOT EXISTS idx_exam_results_exam ON exam_results(exam_id);
    CREATE INDEX IF NOT EXISTS idx_exam_results_student ON exam_results(student_id);
  `);

  // --- Migrations for databases created before monthly-subscription support ---
  ensureColumn("courses", "fee_type", "TEXT NOT NULL DEFAULT 'one_time'");
  ensureColumn("payments", "class_id", "INTEGER REFERENCES classes(id) ON DELETE SET NULL");
  ensureColumn("payments", "month", "TEXT");
  db.exec(`CREATE INDEX IF NOT EXISTS idx_payments_class_month ON payments(class_id, month)`);

  // --- Migration for attendance-session tracking (still used: each session records
  // which one teacher taught it — this now feeds the class-level monthly pay system
  // below instead of a per-teacher rate). ---
  //
  // DEAD-01 (reviewed, decision: KEEP, do not drop).
  // teachers.rate_per_lesson / pay_type / rate_per_student belong to a superseded
  // payroll design. Verified during review: no route, utility or frontend file reads
  // or writes them — the only remaining references are these ensureColumn calls.
  // They are kept anyway because:
  //   1. dropping a column rewrites the table, which is a real (if small) risk to
  //      live data for zero functional gain;
  //   2. installations upgraded from the old design may still hold historical rates
  //      an operator could want to consult;
  //   3. three always-default columns cost nothing measurable.
  // Revisit only alongside a deliberate, backed-up schema cleanup.
  ensureColumn("teachers", "rate_per_lesson", "REAL NOT NULL DEFAULT 0");
  ensureColumn("teachers", "pay_type", "TEXT NOT NULL DEFAULT 'per_lesson'");
  ensureColumn("teachers", "rate_per_student", "REAL NOT NULL DEFAULT 0");
  ensureColumn("class_monthly_pay", "planned_sessions", "INTEGER NOT NULL DEFAULT 0");
  // --- Migration for closing a class: freezes further tuition/payroll accrual and
  // records each enrolled student's pass/fail outcome permanently. ---
  ensureColumn("classes", "status", "TEXT NOT NULL DEFAULT 'active'");
  ensureColumn("classes", "closed_at", "TEXT");
  // --- Migration for per-student discounts: applied automatically to every fee this
  // student owes (each monthly period, or a one-time course fee). ---
  ensureColumn("students", "discount_type", "TEXT NOT NULL DEFAULT 'none'");
  ensureColumn("students", "discount_value", "REAL NOT NULL DEFAULT 0");
  // --- Migration for time-scoped discounts: a discount can apply permanently
  // ('always', the pre-existing behavior) or only within a specific month range
  // ('range') — a single month is just a range where start equals end. ---
  ensureColumn("students", "discount_scope", "TEXT NOT NULL DEFAULT 'always'");
  ensureColumn("students", "discount_start_month", "TEXT");
  ensureColumn("students", "discount_end_month", "TEXT");
  // --- Migration for student photos: stored as a compressed base64 data URL right
  // in the row (resized/compressed client-side before upload, so this stays small). ---
  ensureColumn("students", "photo", "TEXT");
  ensureColumn("students", "date_of_birth", "TEXT");

  // --- Migration for class withdrawal: a student can leave a specific class on a
  // given date without deleting their enrollment history; billing for that class
  // freezes at the withdrawal date, with the final month prorated the same way the
  // first (enrollment) month is. ---
  ensureColumn("class_students", "withdrawn_at", "TEXT");
  ensureColumn("attendance_sessions", "teacher_id", "INTEGER REFERENCES teachers(id) ON DELETE SET NULL");
  // Keep every class's originally-assigned teacher in the new many-teachers table too,
  // so existing classes immediately have at least one eligible teacher for attendance.
  db.exec(`
    INSERT OR IGNORE INTO class_teachers (class_id, teacher_id)
    SELECT id, teacher_id FROM classes WHERE teacher_id IS NOT NULL
  `);

  // --- Migrations for role-based accounts (teacher/student self-service logins) ---
  ensureColumn("users", "linked_teacher_id", "INTEGER REFERENCES teachers(id) ON DELETE SET NULL");
  ensureColumn("users", "linked_student_id", "INTEGER REFERENCES students(id) ON DELETE SET NULL");
  // --- BUG-04: sessions are invalidated by version, not by a growing blacklist.
  // Every issued token carries the account's password_version; changing the password
  // bumps it, so all previously-issued tokens stop verifying on their next request.
  // O(1) storage, no cleanup job, and it survives restarts. ---
  ensureColumn("users", "password_version", "INTEGER NOT NULL DEFAULT 1");

  // --- Archiving instead of destructive deletion ---
  // Removing a student, teacher, class or course used to DELETE the row, and the
  // schema's ON DELETE CASCADE then took their payments, salary payments, attendance
  // and enrolments with it — silently rewriting historical accounting figures. Those
  // rows are now archived (hidden from the working lists) instead of deleted, so every
  // financial and historical record stays intact and auditable.
  //
  // `archived_at` is intentionally SEPARATE from the existing `status` columns:
  // students.status (active/inactive) drives their login, and classes.status
  // (active/closed) freezes billing — overloading either would change that behaviour.
  ensureColumn("students", "archived_at", "TEXT");
  // --- SEC-03: the printed ID-card QR used to encode the sequential student id, and
  // the public lookup returned that student's login username. Both the enumeration and
  // the username disclosure are gone: the QR now carries an unguessable random token,
  // and the lookup returns only a display name. ---
  ensureColumn("students", "card_token", "TEXT");
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_students_card_token ON students(card_token) WHERE card_token IS NOT NULL");
  ensureColumn("teachers", "archived_at", "TEXT");
  ensureColumn("courses", "archived_at", "TEXT");
  ensureColumn("classes", "archived_at", "TEXT");

  // --- LMS phase 1: course delivery type and curriculum publication state. ---
  // delivery_mode: 'onsite' (the only kind that existed before, so every existing course
  // keeps its meaning) or 'online'. content_status gates whether enrolled students can see
  // the course's online curriculum at all ('draft' until someone publishes it); it never
  // affects billing, classes or the schedule. access_after_close: whether students of a
  // closed class keep read access to the curriculum.
  ensureColumn("courses", "delivery_mode", "TEXT NOT NULL DEFAULT 'onsite'");
  ensureColumn("courses", "content_status", "TEXT NOT NULL DEFAULT 'draft'");
  ensureColumn("courses", "access_after_close", "INTEGER NOT NULL DEFAULT 0");

  // --- LMS phase 2: curriculum = course → modules → lessons → attachments. ---
  // Content is never deleted once created: archived_at hides it, so student progress,
  // quiz attempts and discussions keyed to a lesson survive any curriculum edit.
  // import_key identifies a row created by a curriculum import, so re-running the same
  // import updates instead of duplicating (unique per parent, only when set).
  db.exec(`
    CREATE TABLE IF NOT EXISTS course_modules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      course_id INTEGER NOT NULL REFERENCES courses(id),
      title TEXT NOT NULL,
      description TEXT,
      position INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'draft',
      release_at TEXT,
      prerequisite_quiz_id INTEGER,
      import_key TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      archived_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_course_modules_course ON course_modules(course_id, position);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_course_modules_import ON course_modules(course_id, import_key) WHERE import_key IS NOT NULL;

    CREATE TABLE IF NOT EXISTS lessons (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      module_id INTEGER NOT NULL REFERENCES course_modules(id),
      title TEXT NOT NULL,
      description TEXT,
      position INTEGER NOT NULL DEFAULT 0,
      duration_minutes INTEGER,
      status TEXT NOT NULL DEFAULT 'draft',
      release_mode TEXT NOT NULL DEFAULT 'immediate',
      manually_unlocked INTEGER NOT NULL DEFAULT 0,
      available_at TEXT,
      tags TEXT,
      import_key TEXT,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      archived_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_lessons_module ON lessons(module_id, position);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_lessons_import ON lessons(module_id, import_key) WHERE import_key IS NOT NULL;

    CREATE TABLE IF NOT EXISTS lesson_attachments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      lesson_id INTEGER NOT NULL REFERENCES lessons(id),
      kind TEXT NOT NULL DEFAULT 'file',
      title TEXT NOT NULL,
      original_name TEXT,
      stored_name TEXT,
      mime TEXT,
      size_bytes INTEGER,
      sha256 TEXT,
      url TEXT,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      archived_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_lesson_attachments_lesson ON lesson_attachments(lesson_id);
  `);

  // --- LMS phase 4: external video. Only the provider's reference is stored — never the
  // video itself. A lesson points at its current asset; replaced or failed assets stay
  // as rows (history), they are simply no longer referenced. ---
  db.exec(`
    CREATE TABLE IF NOT EXISTS video_assets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      course_id INTEGER NOT NULL REFERENCES courses(id),
      provider TEXT NOT NULL,
      external_id TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      title TEXT,
      duration_seconds INTEGER,
      error TEXT,
      attempts INTEGER NOT NULL DEFAULT 1,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_video_assets_course ON video_assets(course_id);
  `);
  ensureColumn("lessons", "video_asset_id", "INTEGER REFERENCES video_assets(id)");

  // --- LMS phase 5/6: per-student lesson progress. One row per (student, lesson), so a
  // lesson can never be counted twice. Written only by the server from the logged-in
  // identity. Never deleted by any content edit (lessons are archived, not deleted). ---
  db.exec(`
    CREATE TABLE IF NOT EXISTS lesson_progress (
      student_id INTEGER NOT NULL REFERENCES students(id),
      lesson_id INTEGER NOT NULL REFERENCES lessons(id),
      started_at TEXT,
      completed_at TEXT,
      last_activity_at TEXT,
      PRIMARY KEY (student_id, lesson_id)
    );
    CREATE INDEX IF NOT EXISTS idx_lesson_progress_lesson ON lesson_progress(lesson_id);
  `);

  // --- LMS phase 7: online quizzes (separate from the existing offline `exams` grid).
  // Correct answers live only in quiz_questions.correct_json and are never sent to a
  // student before their attempt is submitted (and then only if the quiz allows it).
  // An attempt's question set is fixed when it starts (one quiz_answers row per
  // question), so later edits to the quiz never change an attempt already taken. ---
  db.exec(`
    CREATE TABLE IF NOT EXISTS quizzes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      course_id INTEGER NOT NULL REFERENCES courses(id),
      module_id INTEGER REFERENCES course_modules(id),
      title TEXT NOT NULL,
      description TEXT,
      pass_percent REAL NOT NULL DEFAULT 50,
      max_attempts INTEGER NOT NULL DEFAULT 1,
      time_limit_minutes INTEGER,
      show_answers TEXT NOT NULL DEFAULT 'after_submit',
      required INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'draft',
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      archived_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_quizzes_course ON quizzes(course_id);

    CREATE TABLE IF NOT EXISTS quiz_questions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      quiz_id INTEGER NOT NULL REFERENCES quizzes(id),
      type TEXT NOT NULL,
      prompt TEXT NOT NULL,
      options_json TEXT,
      correct_json TEXT,
      points REAL NOT NULL DEFAULT 1,
      position INTEGER NOT NULL DEFAULT 0,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      archived_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_quiz_questions_quiz ON quiz_questions(quiz_id, position);

    CREATE TABLE IF NOT EXISTS quiz_attempts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      quiz_id INTEGER NOT NULL REFERENCES quizzes(id),
      student_id INTEGER NOT NULL REFERENCES students(id),
      attempt_no INTEGER NOT NULL,
      started_at TEXT NOT NULL,
      deadline_at TEXT,
      submitted_at TEXT,
      status TEXT NOT NULL DEFAULT 'in_progress',
      score REAL,
      max_score REAL,
      percent REAL,
      passed INTEGER,
      graded_at TEXT,
      UNIQUE(quiz_id, student_id, attempt_no)
    );
    CREATE INDEX IF NOT EXISTS idx_quiz_attempts_student ON quiz_attempts(student_id, quiz_id);

    CREATE TABLE IF NOT EXISTS quiz_answers (
      attempt_id INTEGER NOT NULL REFERENCES quiz_attempts(id),
      question_id INTEGER NOT NULL REFERENCES quiz_questions(id),
      position INTEGER NOT NULL DEFAULT 0,
      answer_json TEXT,
      is_correct INTEGER,
      points_awarded REAL,
      graded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      graded_at TEXT,
      feedback TEXT,
      PRIMARY KEY (attempt_id, question_id)
    );
  `);

  // --- LMS phase 8: per-lesson questions/comments and in-app notifications. Posts are
  // plain text (rendered escaped), soft-deleted, and every edit keeps the previous text
  // in lesson_post_revisions. ---
  db.exec(`
    CREATE TABLE IF NOT EXISTS lesson_posts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      lesson_id INTEGER NOT NULL REFERENCES lessons(id),
      parent_id INTEGER REFERENCES lesson_posts(id),
      author_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      author_role TEXT NOT NULL,
      author_name TEXT NOT NULL,
      student_id INTEGER REFERENCES students(id),
      kind TEXT NOT NULL,
      visibility TEXT NOT NULL DEFAULT 'course',
      body TEXT NOT NULL,
      status TEXT,
      pinned INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT,
      edited_at TEXT,
      deleted_at TEXT,
      deleted_by INTEGER REFERENCES users(id) ON DELETE SET NULL
    );
    CREATE INDEX IF NOT EXISTS idx_lesson_posts_lesson ON lesson_posts(lesson_id, parent_id);
    CREATE INDEX IF NOT EXISTS idx_lesson_posts_author ON lesson_posts(author_user_id, created_at);

    CREATE TABLE IF NOT EXISTS lesson_post_revisions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      post_id INTEGER NOT NULL REFERENCES lesson_posts(id),
      body TEXT NOT NULL,
      edited_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      edited_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      type TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT,
      link TEXT,
      created_at TEXT NOT NULL,
      read_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, read_at, id);
  `);

  // --- LMS phase 9: live lessons (Google Meet). A session belongs to a course and,
  // optionally, to one class of it (then only that class's students are eligible).
  // starts_at is a UTC instant; timezone is the IANA zone the lesson was planned in
  // (used for Google Calendar and shown to users). The meeting link is only handed to
  // eligible students inside the join window. Attendance is recorded by the teacher;
  // live_join_log only notes that a student opened the link (evidence, not attendance). ---
  db.exec(`
    CREATE TABLE IF NOT EXISTS live_sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      course_id INTEGER NOT NULL REFERENCES courses(id),
      class_id INTEGER REFERENCES classes(id),
      title TEXT NOT NULL,
      description TEXT,
      starts_at TEXT NOT NULL,
      timezone TEXT NOT NULL,
      duration_minutes INTEGER NOT NULL DEFAULT 60,
      mode TEXT NOT NULL DEFAULT 'manual',
      meet_url TEXT,
      google_event_id TEXT,
      status TEXT NOT NULL DEFAULT 'scheduled',
      published INTEGER NOT NULL DEFAULT 1,
      join_window_minutes INTEGER NOT NULL DEFAULT 15,
      reminder_sent_at TEXT,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      cancelled_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_live_sessions_course ON live_sessions(course_id, starts_at);
    CREATE INDEX IF NOT EXISTS idx_live_sessions_start ON live_sessions(starts_at);

    CREATE TABLE IF NOT EXISTS live_attendance (
      session_id INTEGER NOT NULL REFERENCES live_sessions(id),
      student_id INTEGER NOT NULL REFERENCES students(id),
      status TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'manual',
      recorded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      recorded_at TEXT NOT NULL,
      PRIMARY KEY (session_id, student_id)
    );

    CREATE TABLE IF NOT EXISTS live_join_log (
      session_id INTEGER NOT NULL REFERENCES live_sessions(id),
      student_id INTEGER NOT NULL REFERENCES students(id),
      first_join_at TEXT NOT NULL,
      last_join_at TEXT NOT NULL,
      PRIMARY KEY (session_id, student_id)
    );
  `);

  // --- Accounts: nested expense items ("folders") and fixed assets. ---
  // An expense item can sit inside another item to any reasonable depth, e.g.
  // فواتير / فواتير كهرباء. Expenses point at an item through expenses.category_id; the
  // old free-text expenses.category column is kept as written (it becomes a historical
  // label) so nothing that already reads it changes.
  db.exec(`
    CREATE TABLE IF NOT EXISTS expense_categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      parent_id INTEGER REFERENCES expense_categories(id),
      name TEXT NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_expense_categories_parent ON expense_categories(parent_id);

    CREATE TABLE IF NOT EXISTS assets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      category TEXT,
      quantity INTEGER NOT NULL DEFAULT 1,
      purchase_date TEXT,
      purchase_cost REAL NOT NULL DEFAULT 0,
      current_value REAL,
      location TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      disposed_at TEXT,
      note TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT
    );
  `);
  ensureColumn("expenses", "category_id", "INTEGER REFERENCES expense_categories(id)");
  ensureColumn("expenses", "updated_at", "TEXT");
  db.exec("CREATE INDEX IF NOT EXISTS idx_expenses_category ON expenses(category_id)");

  // Link expenses recorded before items existed to a top-level item of the same name.
  // Idempotent and additive: it only creates item rows and fills the NEW category_id
  // column where it is still empty; no existing value is modified.
  const unlinked = db
    .prepare("SELECT DISTINCT TRIM(category) AS name FROM expenses WHERE category_id IS NULL AND TRIM(COALESCE(category, '')) != ''")
    .all();
  if (unlinked.length) {
    db.transaction(() => {
      for (const { name } of unlinked) {
        let cat = db.prepare("SELECT id FROM expense_categories WHERE parent_id IS NULL AND name = ? COLLATE NOCASE").get(name);
        if (!cat) cat = { id: db.prepare("INSERT INTO expense_categories (name) VALUES (?)").run(name).lastInsertRowid };
        db.prepare("UPDATE expenses SET category_id = ? WHERE category_id IS NULL AND TRIM(category) = ?").run(cat.id, name);
      }
    })();
  }

  // NOTE: attendance records outside a student's enrollment window are NO LONGER
  // deleted automatically at startup. That cleanup used to run unconditionally on
  // every boot, which meant a perfectly normal correction to an enrollment date could
  // silently destroy real attendance on the next restart, long after the edit, with
  // nothing linking cause to effect. Startup must never delete data.
  //
  // The check is still available as an explicit, reviewable maintenance command that
  // reports before it touches anything:  npm run check:attendance  (read-only report)
  //                                      npm run fix:attendance    (applies deletions)
  // See scripts/attendance-cleanup.js.

  // --- Study tools: flashcards with spaced repetition, practice sets, assignments, points.
  // Media (small images / audio clips) live in DATA_DIR/media, referenced by id; a file
  // either belongs to a course (teacher material) or to one user (a student's own cards).
  db.exec(`
    CREATE TABLE IF NOT EXISTS media_files (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      course_id INTEGER REFERENCES courses(id),
      kind TEXT NOT NULL,
      mime TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      stored_name TEXT NOT NULL,
      sha256 TEXT NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_media_owner ON media_files(owner_user_id);

    -- A deck is either an institute deck (course_id, owner_student_id NULL) or a
    -- student's own deck (owner_student_id; course_id optional, the subject for points).
    CREATE TABLE IF NOT EXISTS study_decks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      course_id INTEGER REFERENCES courses(id),
      owner_student_id INTEGER REFERENCES students(id),
      lesson_id INTEGER REFERENCES lessons(id),
      title TEXT NOT NULL,
      description TEXT,
      status TEXT NOT NULL DEFAULT 'draft',
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT,
      archived_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_study_decks_course ON study_decks(course_id);
    CREATE INDEX IF NOT EXISTS idx_study_decks_owner ON study_decks(owner_student_id);

    -- type: basic | reverse (two review directions) | cloze ({{answer}} in front).
    CREATE TABLE IF NOT EXISTS study_cards (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      deck_id INTEGER NOT NULL REFERENCES study_decks(id),
      type TEXT NOT NULL DEFAULT 'basic',
      front TEXT NOT NULL,
      back TEXT,
      note TEXT,
      front_image_id INTEGER REFERENCES media_files(id),
      front_audio_id INTEGER REFERENCES media_files(id),
      back_image_id INTEGER REFERENCES media_files(id),
      back_audio_id INTEGER REFERENCES media_files(id),
      position INTEGER NOT NULL DEFAULT 0,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT,
      archived_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_study_cards_deck ON study_cards(deck_id, position);

    CREATE TABLE IF NOT EXISTS study_subscriptions (
      student_id INTEGER NOT NULL REFERENCES students(id),
      deck_id INTEGER NOT NULL REFERENCES study_decks(id),
      created_at TEXT NOT NULL,
      PRIMARY KEY (student_id, deck_id)
    );

    -- Memory state per student, card and direction (0 = front→back, 1 = back→front).
    CREATE TABLE IF NOT EXISTS study_card_states (
      student_id INTEGER NOT NULL REFERENCES students(id),
      card_id INTEGER NOT NULL REFERENCES study_cards(id),
      direction INTEGER NOT NULL DEFAULT 0,
      stability REAL NOT NULL,
      difficulty REAL NOT NULL,
      reps INTEGER NOT NULL DEFAULT 0,
      lapses INTEGER NOT NULL DEFAULT 0,
      last_review_at TEXT NOT NULL,
      due_at TEXT NOT NULL,
      PRIMARY KEY (student_id, card_id, direction)
    );
    CREATE INDEX IF NOT EXISTS idx_study_states_due ON study_card_states(student_id, due_at);

    -- Every rating ever given. client_id makes offline sync idempotent.
    CREATE TABLE IF NOT EXISTS study_review_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      student_id INTEGER NOT NULL REFERENCES students(id),
      card_id INTEGER NOT NULL REFERENCES study_cards(id),
      direction INTEGER NOT NULL DEFAULT 0,
      rating INTEGER NOT NULL,
      was_new INTEGER NOT NULL DEFAULT 0,
      reviewed_at TEXT NOT NULL,
      client_id TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_study_review_client ON study_review_log(student_id, client_id) WHERE client_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_study_review_student ON study_review_log(student_id, reviewed_at);

    -- Points ledger. (student, reason, ref) is unique, so the same achievement can never
    -- be credited twice (double clicks, offline re-sync).
    CREATE TABLE IF NOT EXISTS study_points (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      student_id INTEGER NOT NULL REFERENCES students(id),
      course_id INTEGER REFERENCES courses(id),
      points INTEGER NOT NULL,
      reason TEXT NOT NULL,
      ref TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE (student_id, reason, ref)
    );
    CREATE INDEX IF NOT EXISTS idx_study_points_student ON study_points(student_id, course_id);

    CREATE TABLE IF NOT EXISTS study_settings (
      student_id INTEGER PRIMARY KEY REFERENCES students(id),
      new_per_day INTEGER NOT NULL DEFAULT 20,
      reminder_time TEXT,
      updated_at TEXT
    );
  `);

  // --- Study tools S2: self-checking practice sets ---
  // A question's answer key lives in data_json and is never sent to a student before
  // they answer that question (utils/practice.js decides what a student may see).
  db.exec(`
    CREATE TABLE IF NOT EXISTS practice_sets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      course_id INTEGER NOT NULL REFERENCES courses(id),
      lesson_id INTEGER REFERENCES lessons(id),
      title TEXT NOT NULL,
      description TEXT,
      status TEXT NOT NULL DEFAULT 'draft',
      shuffle INTEGER NOT NULL DEFAULT 1,
      created_by INTEGER REFERENCES users(id),
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT,
      archived_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_practice_sets_course ON practice_sets(course_id);

    CREATE TABLE IF NOT EXISTS practice_questions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      set_id INTEGER NOT NULL REFERENCES practice_sets(id),
      type TEXT NOT NULL,
      prompt TEXT NOT NULL DEFAULT '',
      data_json TEXT NOT NULL DEFAULT '{}',
      explanation TEXT,
      image_id INTEGER REFERENCES media_files(id),
      audio_id INTEGER REFERENCES media_files(id),
      position INTEGER NOT NULL DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT,
      archived_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_practice_questions_set ON practice_questions(set_id, position);

    CREATE TABLE IF NOT EXISTS practice_attempts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      set_id INTEGER NOT NULL REFERENCES practice_sets(id),
      student_id INTEGER NOT NULL REFERENCES students(id),
      assignment_id INTEGER,
      question_order TEXT NOT NULL,
      started_at TEXT NOT NULL,
      finished_at TEXT,
      total INTEGER NOT NULL DEFAULT 0,
      correct INTEGER NOT NULL DEFAULT 0,
      score_percent INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_practice_attempts_student ON practice_attempts(student_id, set_id);

    -- The FIRST answer to each question decides the score; retries (after seeing the
    -- correct answer) only bump the retry counter.
    CREATE TABLE IF NOT EXISTS practice_answers (
      attempt_id INTEGER NOT NULL REFERENCES practice_attempts(id),
      question_id INTEGER NOT NULL REFERENCES practice_questions(id),
      response_json TEXT,
      correct INTEGER NOT NULL DEFAULT 0,
      retries INTEGER NOT NULL DEFAULT 0,
      answered_at TEXT NOT NULL,
      PRIMARY KEY (attempt_id, question_id)
    );
  `);

  // --- Study tools S3: assignments ---
  // Given to one class. kind: practice (a practice set, done when finished, optionally
  // with a minimum score) · deck (study every card of a deck at least once) ·
  // submission (the student hands in text and/or an image/audio file).
  // A teacher sees only completion and score per student — not the student's other study.
  db.exec(`
    CREATE TABLE IF NOT EXISTS study_assignments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      course_id INTEGER NOT NULL REFERENCES courses(id),
      class_id INTEGER NOT NULL REFERENCES classes(id),
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      instructions TEXT,
      practice_set_id INTEGER REFERENCES practice_sets(id),
      deck_id INTEGER REFERENCES study_decks(id),
      min_score INTEGER,
      due_date TEXT,
      created_by INTEGER REFERENCES users(id),
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT,
      archived_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_study_assignments_class ON study_assignments(class_id);

    CREATE TABLE IF NOT EXISTS study_assignment_status (
      assignment_id INTEGER NOT NULL REFERENCES study_assignments(id),
      student_id INTEGER NOT NULL REFERENCES students(id),
      completed_at TEXT,
      score_percent INTEGER,
      submission_text TEXT,
      submission_image_id INTEGER REFERENCES media_files(id),
      submission_audio_id INTEGER REFERENCES media_files(id),
      submitted_at TEXT,
      feedback TEXT,
      reviewed_at TEXT,
      reviewed_by INTEGER REFERENCES users(id),
      reminded_at TEXT,
      PRIMARY KEY (assignment_id, student_id)
    );
  `);

  // --- Content marketing (M1 designs from templates, M2 reels rendered with ffmpeg) ---
  // Staff-only. Files live in DATA_DIR/marketing (assets/, renders/), served through
  // signed links like study media. AI is optional (utils/ai.js, utils/aiImage.js).
  db.exec(`
    CREATE TABLE IF NOT EXISTS mkt_assets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL,
      mime TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      stored_name TEXT NOT NULL,
      original_name TEXT,
      width INTEGER,
      height INTEGER,
      duration_sec REAL,
      source TEXT NOT NULL DEFAULT 'upload',
      prompt TEXT,
      created_by INTEGER REFERENCES users(id),
      created_at TEXT DEFAULT (datetime('now')),
      archived_at TEXT
    );
    CREATE TABLE IF NOT EXISTS mkt_projects (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      source_type TEXT NOT NULL,
      source_ref INTEGER,
      source_text TEXT,
      brief_json TEXT NOT NULL DEFAULT '{}',
      ideas_json TEXT NOT NULL DEFAULT '[]',
      created_by INTEGER REFERENCES users(id),
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT,
      archived_at TEXT
    );
    CREATE TABLE IF NOT EXISTS mkt_designs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER REFERENCES mkt_projects(id),
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      template TEXT NOT NULL DEFAULT 'navy',
      data_json TEXT NOT NULL DEFAULT '{}',
      caption TEXT,
      hashtags TEXT,
      created_by INTEGER REFERENCES users(id),
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT,
      archived_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_mkt_designs_project ON mkt_designs(project_id);
    CREATE TABLE IF NOT EXISTS mkt_renders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      design_id INTEGER NOT NULL REFERENCES mkt_designs(id),
      status TEXT NOT NULL DEFAULT 'pending',
      spec_json TEXT NOT NULL DEFAULT '{}',
      stored_name TEXT,
      size_bytes INTEGER,
      duration_sec REAL,
      error TEXT,
      created_by INTEGER REFERENCES users(id),
      created_at TEXT DEFAULT (datetime('now')),
      started_at TEXT,
      finished_at TEXT
    );
    CREATE TABLE IF NOT EXISTS mkt_settings (
      key TEXT PRIMARY KEY,
      value TEXT
    );
  `);

  // --- First-admin bootstrap ---
  // There is deliberately no hardcoded default password. If ADMIN_PASSWORD is supplied
  // it is used; otherwise a strong random one is generated for this installation only,
  // shown once on the console, and also written to data/initial-admin-password.txt
  // (0600) so it can't be lost if the console output scrolls away. That file is meant
  // to be deleted right after the first login.
  const userCount = db.prepare("SELECT COUNT(*) as c FROM users").get().c;
  if (userCount === 0) {
    const username = process.env.ADMIN_USER || "admin";
    const supplied = (process.env.ADMIN_PASSWORD || "").trim();
    const generated = !supplied;
    // base64url of 12 random bytes ≈ 16 unguessable characters
    const password = supplied || crypto.randomBytes(12).toString("base64url");

    if (supplied && supplied.length < 8) {
      console.error("\n" + "=".repeat(60));
      console.error("ADMIN_PASSWORD قصير جدًا (الحد الأدنى 8 أحرف). تم إيقاف التشغيل.");
      console.error("=".repeat(60) + "\n");
      process.exit(1);
    }

    const hash = bcrypt.hashSync(password, 10);
    db.prepare(
      "INSERT INTO users (username, password_hash, name, role) VALUES (?, ?, ?, ?)"
    ).run(username, hash, "Administrator", "admin");

    console.log("----------------------------------------------------");
    console.log("تم إنشاء حساب المدير عند أول تشغيل:");
    console.log("  اسم المستخدم:", username);
    console.log("  كلمة المرور:", password);
    if (generated) {
      const pwFile = path.join(dataDir, "initial-admin-password.txt");
      try {
        fs.writeFileSync(
          pwFile,
          `اسم المستخدم: ${username}\nكلمة المرور: ${password}\n\n` +
            `سجّل الدخول وغيّر كلمة المرور، ثم احذف هذا الملف.\n`,
          { mode: 0o600 }
        );
        console.log("  (حُفظت أيضًا في data/initial-admin-password.txt — احذف الملف بعد أول دخول)");
      } catch (e) {
        console.log("  (تعذّر حفظ الملف — انسخ كلمة المرور الآن من هنا)");
      }
    }
    console.log("يرجى تسجيل الدخول وتغيير كلمة المرور فورًا.");
    console.log("----------------------------------------------------");
  }
}

module.exports = { db, initDb, dataDir };
