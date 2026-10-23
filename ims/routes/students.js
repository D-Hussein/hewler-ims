const express = require("express");
const { db } = require("../db/db");
const audit = require("../utils/audit");
const { nowInstant } = require("../utils/clock");
const { todayISO, monthlyBillingSchedule, applyDiscount, discountForMonth, monthLabel, round2, earliestCutoff } = require("../utils/dates");
const crypto = require("crypto");
const { loadCourseDiscounts, discountSource } = require("../utils/discounts");
const { autoCreateAccount, deleteStudentAccount, ensureStudentAccount } = require("../utils/accounts");

// BUG-01 — must stay within the server's JSON body limit (2mb in server.js). The
// client compresses photos to ~500px JPEG, which is far below this; the cap simply
// stops an oversized payload from reaching the database.
const MAX_PHOTO_CHARS = 1500000; // ≈1.1 MB of image once base64 is decoded

// SEC-03 — an unguessable identifier for the printed ID card, so the QR never encodes
// the sequential student id. Generated lazily for students created before this change.
function ensureCardToken(studentId) {
  const row = db.prepare("SELECT card_token FROM students WHERE id = ?").get(studentId);
  if (row && row.card_token) return row.card_token;
  const token = crypto.randomBytes(16).toString("hex");
  db.prepare("UPDATE students SET card_token = ? WHERE id = ?").run(token, studentId);
  return token;
}

const router = express.Router();

function discountLabel(row) {
  if (!row.discount_type || row.discount_type === "none" || !(row.discount_value > 0)) return null;
  const amount = row.discount_type === "percent" ? `${row.discount_value}%` : "$" + row.discount_value;
  if (row.discount_scope !== "range") return amount;
  if (row.discount_start_month === row.discount_end_month) return `${amount} (${monthLabel(row.discount_start_month)})`;
  return `${amount} (${monthLabel(row.discount_start_month)}–${monthLabel(row.discount_end_month)})`;
}

// PERF-01 — the list endpoint used to call withStats() per student, and each call ran
// two queries (enrolments + payments total): 1601 queries for 800 students. When a
// pre-built index of both is supplied, withStats does no queries at all. The single
// student path (GET /:id) is unchanged and still fetches on demand, so behaviour and
// output are identical either way.
function buildStatsIndex() {
  const enrollments = db
    .prepare(
      `SELECT cs.student_id, cs.class_id, cs.enrolled_at, cs.withdrawn_at,
              cl.name as class_name, cl.course_id, c.fee, c.fee_type, cl.closed_at
       FROM class_students cs
       JOIN classes cl ON cl.id = cs.class_id
       LEFT JOIN courses c ON c.id = cl.course_id`
    )
    .all();
  const byStudent = new Map();
  enrollments.forEach((e) => {
    if (!byStudent.has(e.student_id)) byStudent.set(e.student_id, []);
    byStudent.get(e.student_id).push(e);
  });
  const paid = new Map();
  db.prepare("SELECT student_id, COALESCE(SUM(amount),0) as total FROM payments GROUP BY student_id")
    .all()
    .forEach((r) => paid.set(r.student_id, r.total));
  return { byStudent, paid, courseDiscounts: loadCourseDiscounts() };
}

function withStats(row, index) {
  // LEFT JOIN on courses (was an INNER JOIN): if a class ever ends up without a course
  // — e.g. legacy data where a course row was hard-deleted before archiving existed —
  // the enrolment must still be counted rather than silently vanishing from the
  // student's balance. `fee` then comes back NULL and is treated as 0 below, which is
  // visible in the UI instead of quietly zeroing what the student owes.
  const enrollments = index
    ? (index.byStudent.get(row.id) || [])
    : db
        .prepare(
          `SELECT cs.class_id, cs.enrolled_at, cs.withdrawn_at, cl.name as class_name, cl.course_id, c.fee, c.fee_type, cl.closed_at
           FROM class_students cs
           JOIN classes cl ON cl.id = cs.class_id
           LEFT JOIN courses c ON c.id = cl.course_id
           WHERE cs.student_id = ?`
        )
        .all(row.id);

  const courseDiscounts = index ? index.courseDiscounts : loadCourseDiscounts();
  let due = 0;
  enrollments.forEach((e) => {
    const endDate = earliestCutoff(e.closed_at, e.withdrawn_at);
    const src = discountSource(row, row.id, e.course_id, courseDiscounts);
    if (e.fee_type === "monthly") {
      const schedule = monthlyBillingSchedule(e.enrolled_at, endDate, e.fee, e.withdrawn_at);
      due += schedule.reduce((s, m) => {
        const d = discountForMonth(src, m.month);
        return s + applyDiscount(m.amountDue, d.type, d.value);
      }, 0);
    } else {
      const d = discountForMonth(src, null);
      due += applyDiscount(Number(e.fee || 0), d.type, d.value);
    }
  });

  const paid = index
    ? (index.paid.get(row.id) || 0)
    : db
        .prepare("SELECT COALESCE(SUM(amount),0) as total FROM payments WHERE student_id = ?")
        .get(row.id).total;

  // Only count/list classes the student is currently, actively attending — not ones
  // they've withdrawn from, and not ones that have since closed.
  const activeEnrollments = enrollments.filter((e) => !e.withdrawn_at && !e.closed_at);
  const classCount = activeEnrollments.length;
  const classIds = activeEnrollments.map((e) => e.class_id);
  const classNames = activeEnrollments.map((e) => e.class_name);

  return { ...row, due: round2(due), paid, balance: round2(due - paid), classCount, classIds, classNames, discountLabel: discountLabel(row) };
}

router.get("/", (req, res) => {
  const rows = db.prepare("SELECT * FROM students WHERE archived_at IS NULL ORDER BY name COLLATE NOCASE").all();
  const index = buildStatsIndex();
  // The list view never needs the actual photo bytes — just whether one exists —
  // so it isn't sent with every row of a table that doesn't even display it.
  res.json(rows.map((r) => {
    const withPhotoFlag = { ...withStats(r, index), hasPhoto: !!r.photo };
    delete withPhotoFlag.photo;
    return withPhotoFlag;
  }));
});

router.get("/:id", (req, res) => {
  const row = db.prepare("SELECT * FROM students WHERE id = ?").get(req.params.id);
  if (!row) return res.status(404).json({ error: "الطالب غير موجود" });

  const classes = db
    .prepare(
      `SELECT cl.id, cl.name, cl.schedule, cl.status, cl.closed_at, cs.enrolled_at, cs.withdrawn_at,
              cl.course_id, c.name as course_name, c.fee, c.fee_type, c.delivery_mode as course_delivery_mode, t.name as teacher_name
       FROM class_students cs
       JOIN classes cl ON cl.id = cs.class_id
       LEFT JOIN courses c ON c.id = cl.course_id
       LEFT JOIN teachers t ON t.id = cl.teacher_id
       WHERE cs.student_id = ?
       ORDER BY cl.name COLLATE NOCASE`
    )
    .all(req.params.id);

  const courseDiscounts = loadCourseDiscounts();
  const classesWithMonthly = classes.map((c0) => {
    const src = discountSource(row, row.id, c0.course_id, courseDiscounts);
    const override = src !== row;
    // Tells the UI whether this course has its own discount (and what it is).
    const c = { ...c0, courseDiscount: override ? {
      label: discountLabel(src), type: src.discount_type, value: src.discount_value,
      scope: src.discount_scope, startMonth: src.discount_start_month, endMonth: src.discount_end_month,
    } : null };
    const oneTimeDiscount = discountForMonth(src, null);
    const effectiveFee = applyDiscount(Number(c.fee || 0), oneTimeDiscount.type, oneTimeDiscount.value);
    if (c.fee_type !== "monthly") return { ...c, effectiveFee, monthlyStatus: null };
    const endDate = earliestCutoff(c.closed_at, c.withdrawn_at);
    const schedule = monthlyBillingSchedule(c.enrolled_at, endDate, c.fee, c.withdrawn_at).map((m) => {
      const d = discountForMonth(src, m.month);
      return { ...m, amountDue: applyDiscount(m.amountDue, d.type, d.value) };
    });
    const paidRows = db
      .prepare(
        `SELECT month, COALESCE(SUM(amount),0) as total FROM payments
         WHERE student_id = ? AND class_id = ? AND month IS NOT NULL GROUP BY month`
      )
      .all(req.params.id, c.id);
    const paidMap = Object.fromEntries(paidRows.map((p) => [p.month, p.total]));
    const monthlyStatus = schedule.map(({ month, amountDue }) => {
      const paidAmt = paidMap[month] || 0;
      return {
        month,
        amountDue,
        paidAmount: paidAmt,
        status: amountDue > 0 && paidAmt >= amountDue ? "paid" : paidAmt > 0 ? "partial" : "due",
      };
    });
    return { ...c, effectiveFee, monthlyStatus };
  });

  const payments = db
    .prepare("SELECT * FROM payments WHERE student_id = ? ORDER BY date DESC, id DESC")
    .all(req.params.id);

  const attendanceRows = db
    .prepare("SELECT status FROM attendance_records WHERE student_id = ?")
    .all(req.params.id);

  let attendancePct = null;
  if (attendanceRows.length) {
    const score = attendanceRows.reduce(
      (s, r) => s + (r.status === "present" ? 1 : r.status === "late" ? 0.5 : 0),
      0
    );
    attendancePct = Math.round((score / attendanceRows.length) * 100);
  }

  const completions = db
    .prepare("SELECT * FROM class_completions WHERE student_id = ? ORDER BY closed_at DESC, id DESC")
    .all(req.params.id);

  const notes = db
    .prepare(
      `SELECT sn.*, t.name as teacher_name FROM student_notes sn
       LEFT JOIN teachers t ON t.id = sn.teacher_id
       WHERE sn.student_id = ?
       ORDER BY sn.created_at DESC`
    )
    .all(req.params.id);

  const examResults = db
    .prepare(
      `SELECT er.score, er.note, e.id as exam_id, e.title, e.exam_date, e.total_marks,
              cl.name as class_name, c.name as course_name
       FROM exam_results er
       JOIN exams e ON e.id = er.exam_id
       JOIN classes cl ON cl.id = e.class_id
       LEFT JOIN courses c ON c.id = cl.course_id
       WHERE er.student_id = ?
       ORDER BY e.exam_date DESC, e.id DESC`
    )
    .all(req.params.id);

  const cardToken = ensureCardToken(req.params.id);
  // Teacher notes go out under their OWN key. Returning them as `notes` used to overwrite
  // the student's free-text `notes` column (spread from `row`), so the profile showed
  // "[object Object]" and saving the edit form wrote that string over the real note.
  res.json({ ...withStats(row), cardToken, classes: classesWithMonthly, payments, attendancePct, completions, teacherNotes: notes, examResults });
});

function parseDiscount(b) {
  const discountType = ["none", "fixed", "percent"].includes(b.discountType) ? b.discountType : "none";
  let discountValue = Number(b.discountValue);
  if (isNaN(discountValue) || discountValue < 0) discountValue = 0;
  if (discountType === "percent") discountValue = Math.min(100, discountValue);

  const discountScope = b.discountScope === "range" ? "range" : "always";
  let discountStartMonth = null, discountEndMonth = null;
  if (discountType !== "none" && discountScope === "range") {
    discountStartMonth = /^\d{4}-\d{2}$/.test(b.discountStartMonth || "") ? b.discountStartMonth : null;
    discountEndMonth = /^\d{4}-\d{2}$/.test(b.discountEndMonth || "") ? b.discountEndMonth : discountStartMonth;
    if (discountStartMonth && discountEndMonth && discountEndMonth < discountStartMonth) {
      discountEndMonth = discountStartMonth;
    }
  }
  return { discountType, discountValue, discountScope, discountStartMonth, discountEndMonth };
}

// ---- Per-course discounts --------------------------------------------------------
// A discount on ONE course for this student. It replaces the student's general
// discount for that course only; their other courses are unaffected. Same validation
// and the same options (always / one month / a range of months) as the general one.
router.put("/:id/course-discounts/:courseId", (req, res) => {
  const student = db.prepare("SELECT id, name FROM students WHERE id = ?").get(req.params.id);
  if (!student) return res.status(404).json({ error: "الطالب غير موجود" });
  const course = db.prepare("SELECT id, name FROM courses WHERE id = ?").get(req.params.courseId);
  if (!course) return res.status(404).json({ error: "الكورس غير موجود" });

  const d = parseDiscount(req.body || {});
  if (d.discountType === "none" || !(d.discountValue > 0)) {
    return res.status(400).json({ error: "حدّد نوع الخصم وقيمة أكبر من صفر، أو استخدم «إزالة الخصم»" });
  }
  if (d.discountScope === "range" && !d.discountStartMonth) {
    return res.status(400).json({ error: "يجب تحديد الشهر عند اختيار خصم لشهر واحد أو عدة أشهر" });
  }
  const before = db.prepare("SELECT * FROM student_course_discounts WHERE student_id = ? AND course_id = ?").get(student.id, course.id) || null;
  db.prepare(
    `INSERT INTO student_course_discounts
       (student_id, course_id, discount_type, discount_value, discount_scope, discount_start_month, discount_end_month, updated_at)
     VALUES (?,?,?,?,?,?,?,CURRENT_TIMESTAMP)
     ON CONFLICT(student_id, course_id) DO UPDATE SET
       discount_type = excluded.discount_type, discount_value = excluded.discount_value,
       discount_scope = excluded.discount_scope, discount_start_month = excluded.discount_start_month,
       discount_end_month = excluded.discount_end_month, updated_at = CURRENT_TIMESTAMP`
  ).run(student.id, course.id, d.discountType, d.discountValue, d.discountScope, d.discountStartMonth, d.discountEndMonth);
  const after = db.prepare("SELECT * FROM student_course_discounts WHERE student_id = ? AND course_id = ?").get(student.id, course.id);
  audit.record(req, {
    action: audit.ACTIONS.COURSE_DISCOUNT_SET, entity: "student", entityId: student.id,
    summary: `خصم ${discountLabel(after)} للطالب "${student.name}" على كورس "${course.name}"`,
    before, after,
  });
  res.json({ ok: true, label: discountLabel(after) });
});

router.delete("/:id/course-discounts/:courseId", (req, res) => {
  const existing = db
    .prepare("SELECT * FROM student_course_discounts WHERE student_id = ? AND course_id = ?")
    .get(req.params.id, req.params.courseId);
  if (!existing) return res.status(404).json({ error: "لا يوجد خصم خاص بهذا الكورس" });
  db.prepare("DELETE FROM student_course_discounts WHERE student_id = ? AND course_id = ?").run(req.params.id, req.params.courseId);
  const names = db.prepare(
    "SELECT s.name AS s, c.name AS c FROM students s, courses c WHERE s.id = ? AND c.id = ?"
  ).get(req.params.id, req.params.courseId) || {};
  audit.record(req, {
    action: audit.ACTIONS.COURSE_DISCOUNT_REMOVE, entity: "student", entityId: req.params.id,
    summary: `إزالة خصم ${discountLabel(existing)} للطالب "${names.s || ""}" على كورس "${names.c || ""}"`,
    before: existing,
  });
  res.json({ ok: true });
});

router.post("/", (req, res) => {
  const b = req.body || {};
  if (!b.name || !b.phone) return res.status(400).json({ error: "الاسم ورقم الهاتف مطلوبان" });
  if (b.photo && String(b.photo).length > MAX_PHOTO_CHARS) {
    return res.status(413).json({ error: "حجم الصورة كبير جدًا — استخدم صورة أصغر." });
  }
  const { discountType, discountValue, discountScope, discountStartMonth, discountEndMonth } = parseDiscount(b);
  if (discountType !== "none" && discountScope === "range" && !discountStartMonth) {
    return res.status(400).json({ error: "يجب تحديد الشهر عند اختيار خصم لشهر واحد أو عدة أشهر" });
  }
  const info = db
    .prepare(
      `INSERT INTO students (name, phone, phone2, email, address, guardian_name, guardian_phone, enroll_date, date_of_birth, notes, status, discount_type, discount_value, discount_scope, discount_start_month, discount_end_month, photo)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    )
    .run(
      b.name, b.phone, b.phone2 || null, b.email || null, b.address || null,
      b.guardianName || null, b.guardianPhone || null, b.enrollDate || null, b.dateOfBirth || null,
      b.notes || null, b.status || "active", discountType, discountValue,
      discountScope, discountStartMonth, discountEndMonth, b.photo || null
    );
  const studentId = info.lastInsertRowid;
  ensureCardToken(studentId);

  // A login is only issued to an active student — adding someone already marked
  // inactive creates the record with no account until they're activated.
  let account = null;
  if ((b.status || "active") === "active") {
    try {
      account = autoCreateAccount({ name: b.name, phone: b.phone, role: "student", linkedStudentId: studentId });
    } catch (e) {
      // Account creation failing never blocks the student record itself from being saved.
    }
  }
  res.json({ id: studentId, account });
});

router.put("/:id", (req, res) => {
  const b = req.body || {};
  if (!b.name || !b.phone) return res.status(400).json({ error: "الاسم ورقم الهاتف مطلوبان" });
  if (b.photo && String(b.photo).length > MAX_PHOTO_CHARS) {
    return res.status(413).json({ error: "حجم الصورة كبير جدًا — استخدم صورة أصغر." });
  }
  const { discountType, discountValue, discountScope, discountStartMonth, discountEndMonth } = parseDiscount(b);
  if (discountType !== "none" && discountScope === "range" && !discountStartMonth) {
    return res.status(400).json({ error: "يجب تحديد الشهر عند اختيار خصم لشهر واحد أو عدة أشهر" });
  }
  // Read the status before the update so we can detect a transition either way.
  const before = db.prepare("SELECT status FROM students WHERE id = ?").get(req.params.id);
  if (!before) return res.status(404).json({ error: "الطالب غير موجود" });
  const newStatus = b.status || "active";

  const info = db
    .prepare(
      `UPDATE students SET name=?, phone=?, phone2=?, email=?, address=?, guardian_name=?, guardian_phone=?, enroll_date=?, date_of_birth=?, notes=?, status=?, discount_type=?, discount_value=?, discount_scope=?, discount_start_month=?, discount_end_month=?, photo=?
       WHERE id=?`
    )
    .run(
      b.name, b.phone, b.phone2 || null, b.email || null, b.address || null,
      b.guardianName || null, b.guardianPhone || null, b.enrollDate || null, b.dateOfBirth || null,
      b.notes || null, newStatus, discountType, discountValue,
      discountScope, discountStartMonth, discountEndMonth, b.photo || null, req.params.id
    );
  if (info.changes === 0) return res.status(404).json({ error: "الطالب غير موجود" });

  // The login follows the student's status: deactivating revokes it, reactivating
  // issues a fresh one. Only the account is affected — the student's record, payments,
  // attendance and results are never touched by either transition.
  let account = null;
  let accountRemoved = false;
  try {
    if (before.status === "active" && newStatus === "inactive") {
      accountRemoved = deleteStudentAccount(req.params.id);
    } else if (before.status === "inactive" && newStatus === "active") {
      account = ensureStudentAccount({ studentId: req.params.id, name: b.name, phone: b.phone });
    }
  } catch (e) {
    // Never let an account-side failure roll back an otherwise-valid student update.
  }
  res.json({ ok: true, account, accountRemoved });
});

// Restores an archived student. This is the exact mirror of archiving: the row
// returns to the working lists, and — because archiving removed their login — a new
// one is issued, but only if they are currently active, which is the same rule the
// active/inactive switch already follows. Their history was never touched, so nothing
// needs rebuilding.
router.post("/:id/restore", (req, res) => {
  const student = db.prepare("SELECT * FROM students WHERE id = ?").get(req.params.id);
  if (!student) return res.status(404).json({ error: "الطالب غير موجود" });
  if (!student.archived_at) return res.status(400).json({ error: "هذا الطالب غير مؤرشف" });

  db.prepare("UPDATE students SET archived_at = NULL WHERE id = ?").run(req.params.id);

  let account = null;
  if (student.status === "active") {
    try {
      account = ensureStudentAccount({ studentId: req.params.id, name: student.name, phone: student.phone });
    } catch (e) { /* restoring must never fail because of the login */ }
  }
  audit.record(req, {
    action: audit.ACTIONS.STUDENT_RESTORE, entity: "student", entityId: req.params.id,
    summary: `استعادة الطالب "${student.name}" من الأرشيف`,
  });
  res.json({ ok: true, restored: true, account });
});

// Archives a student: they leave the working lists, but every payment, attendance
// record, exam result and note they have stays in the database untouched, so past
// revenue figures and history never change retroactively. Deleting the row outright
// would cascade into `payments` and silently rewrite the institute's accounts.
router.delete("/:id", (req, res) => {
  const student = db.prepare("SELECT id, archived_at FROM students WHERE id = ?").get(req.params.id);
  if (!student) return res.status(404).json({ error: "الطالب غير موجود" });
  if (student.archived_at) return res.json({ ok: true, archived: true, alreadyArchived: true });

  db.prepare("UPDATE students SET archived_at = ? WHERE id = ?").run(nowInstant(), req.params.id);
  audit.record(req, { action: audit.ACTIONS.STUDENT_ARCHIVE, entity: "student", entityId: req.params.id, summary: "أرشفة" });
  // An archived student must not be able to log in any more — same rule already applied
  // when a student is marked inactive.
  let accountRemoved = false;
  try { accountRemoved = deleteStudentAccount(req.params.id); } catch (e) { /* never block archiving */ }
  res.json({ ok: true, archived: true, accountRemoved });
});

// Admin/staff can also leave a note (e.g. on a teacher's behalf, or a general remark
// not tied to any class). teacherId is optional here — a null author displays as "الإدارة".
router.post("/:id/notes", (req, res) => {
  const { classId, teacherId, note } = req.body || {};
  if (!note || !note.trim()) return res.status(400).json({ error: "نص الملاحظة مطلوب" });
  // NF-02: never store a dangling teacher reference. teacherId stays optional (a note
  // left by the office has none), but if one is given it must be a real teacher.
  // Archived teachers ARE still accepted: they taught historically, and refusing them
  // would break the ability to record notes about past work.
  if (teacherId !== undefined && teacherId !== null && teacherId !== "") {
    const t = db.prepare("SELECT id FROM teachers WHERE id = ?").get(teacherId);
    if (!t) return res.status(400).json({ error: "المعلم المحدد غير موجود" });
  }
  let className = null, courseName = null;
  if (classId) {
    const cls = db
      .prepare("SELECT cl.name as class_name, c.name as course_name FROM classes cl LEFT JOIN courses c ON c.id = cl.course_id WHERE cl.id = ?")
      .get(classId);
    if (cls) { className = cls.class_name; courseName = cls.course_name; }
  }
  const info = db
    .prepare(
      `INSERT INTO student_notes (student_id, class_id, teacher_id, class_name, course_name, note)
       VALUES (?,?,?,?,?,?)`
    )
    .run(req.params.id, classId || null, teacherId || null, className, courseName, note.trim());
  res.json({ id: info.lastInsertRowid });
});

router.delete("/:id/notes/:noteId", (req, res) => {
  db.prepare("DELETE FROM student_notes WHERE id = ? AND student_id = ?").run(req.params.noteId, req.params.id);
  res.json({ ok: true });
});

// Everything needed to print/PDF a fee invoice for one student in one specific class:
// the original fee, the discounted rate if a discount currently applies, the running
// total due for that class (reusing the exact same billing engine as everywhere else
// in the app), what's been paid toward it, and the remaining balance.
router.get("/:id/invoice", (req, res) => {
  const { classId } = req.query;
  if (!classId) return res.status(400).json({ error: "معرّف الفصل مطلوب" });

  const student = db.prepare("SELECT * FROM students WHERE id = ?").get(req.params.id);
  if (!student) return res.status(404).json({ error: "الطالب غير موجود" });

  const enrollment = db
    .prepare(
      `SELECT cs.enrolled_at, cs.withdrawn_at, cl.name as class_name, cl.closed_at, cl.course_id,
              c.name as course_name, c.fee, c.fee_type
       FROM class_students cs
       JOIN classes cl ON cl.id = cs.class_id
       JOIN courses c ON c.id = cl.course_id
       WHERE cs.class_id = ? AND cs.student_id = ?`
    )
    .get(classId, req.params.id);
  if (!enrollment) return res.status(404).json({ error: "الطالب غير مسجل في هذا الفصل" });

  // The discount that actually applies to THIS class's course (course-specific if set).
  const src = discountSource(student, student.id, enrollment.course_id, loadCourseDiscounts());
  const asOfDate = earliestCutoff(enrollment.closed_at, enrollment.withdrawn_at);
  const originalFee = round2(Number(enrollment.fee || 0));
  let totalDue, discountedFee;

  if (enrollment.fee_type === "monthly") {
    const schedule = monthlyBillingSchedule(enrollment.enrolled_at, asOfDate, enrollment.fee, enrollment.withdrawn_at);
    totalDue = round2(
      schedule.reduce((s, m) => {
        const d = discountForMonth(src, m.month);
        return s + applyDiscount(m.amountDue, d.type, d.value);
      }, 0)
    );
    // The "advertised" discounted monthly rate to show on the invoice: what a full,
    // un-prorated month currently costs this student (using today's month so a
    // month-scoped discount that's still active is reflected correctly).
    const currentMonthDiscount = discountForMonth(src, todayISO().slice(0, 7));
    discountedFee = applyDiscount(originalFee, currentMonthDiscount.type, currentMonthDiscount.value);
  } else {
    const d = discountForMonth(src, null);
    discountedFee = applyDiscount(originalFee, d.type, d.value);
    totalDue = discountedFee;
  }

  let totalPaid = db
    .prepare("SELECT COALESCE(SUM(amount),0) as total FROM payments WHERE student_id = ? AND class_id = ?")
    .get(req.params.id, classId).total;
  if (enrollment.fee_type !== "monthly" && totalPaid === 0) {
    // One-time course fees are usually paid as a general (untagged) payment rather
    // than one linked to a specific class — fall back to those if nothing class-tagged exists.
    totalPaid = db
      .prepare("SELECT COALESCE(SUM(amount),0) as total FROM payments WHERE student_id = ? AND class_id IS NULL")
      .get(req.params.id).total;
  }

  res.json({
    studentName: student.name,
    courseName: enrollment.course_name,
    className: enrollment.class_name,
    feeType: enrollment.fee_type,
    originalFee,
    discountedFee: round2(discountedFee),
    hasDiscount: discountedFee < originalFee,
    // Read-only description of the student's discount (e.g. "20%" or "$5 (سبتمبر)"),
    // used as the default for the editable "خصم الطالب" line on the printed invoice.
    discountLabel: discountLabel(src),
    enrolledAt: enrollment.enrolled_at,
    asOfDate,
    totalDue,
    totalPaid: round2(totalPaid),
    balance: round2(totalDue - totalPaid),
  });
});

module.exports = router;
