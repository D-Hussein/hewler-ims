const express = require("express");
const { db } = require("../db/db");
const requireAuth = require("../middleware/auth");
const { requireRole } = requireAuth;
const { isValidISODate, isValidAttendanceStatus, ATTENDANCE_STATUSES } = require("../utils/validate");
const { computeTeacherPayroll } = require("../utils/payroll");
const { round2, todayISO } = require("../utils/dates");
const { parseExamScore } = require("../utils/validate");

const router = express.Router();
router.use(requireAuth, requireRole("teacher"));

function teacherId(req) {
  return req.user.linkedTeacherId;
}

router.get("/", (req, res) => {
  const id = teacherId(req);
  if (!id) return res.status(400).json({ error: "هذا الحساب غير مرتبط بسجل معلم" });
  const payroll = computeTeacherPayroll(id);
  if (!payroll) return res.status(404).json({ error: "سجل المعلم غير موجود" });
  const teacher = payroll.teacher;

  const classes = db
    .prepare(
      `SELECT cl.id, cl.name, cl.schedule, cl.room, cl.status, cl.closed_at, cl.course_id, c.name as course_name,
              c.delivery_mode as course_delivery_mode
       FROM class_teachers ct
       JOIN classes cl ON cl.id = ct.class_id
       LEFT JOIN courses c ON c.id = cl.course_id
       WHERE ct.teacher_id = ? AND cl.archived_at IS NULL
       ORDER BY cl.name COLLATE NOCASE`
    )
    .all(id);

  const classesWithRoster = classes.map((c) => {
    const roster = db
      .prepare(
        `SELECT s.id, s.name, s.phone, cs.enrolled_at, cs.withdrawn_at FROM class_students cs
         JOIN students s ON s.id = cs.student_id
         WHERE cs.class_id = ? AND s.archived_at IS NULL ORDER BY s.name COLLATE NOCASE`
      )
      .all(c.id);
    return { ...c, roster };
  });

  res.json({
    teacher: {
      id: teacher.id, name: teacher.name, phone: teacher.phone, email: teacher.email,
      specialty: teacher.specialty,
    },
    amountDue: payroll.amountDue, paid: payroll.paid, remaining: payroll.remaining,
    breakdown: payroll.breakdown,
    classes: classesWithRoster,
  });
});

router.get("/attendance", (req, res) => {
  const id = teacherId(req);
  const { classId } = req.query;
  if (!classId) return res.status(400).json({ error: "معرّف الفصل مطلوب" });
  const owns = db.prepare("SELECT 1 FROM class_teachers WHERE class_id = ? AND teacher_id = ?").get(classId, id);
  if (!owns) return res.status(403).json({ error: "هذا الفصل غير مسند إليك" });

  // Only today's own session, if one already exists — a teacher has no route to any
  // other date's attendance, at the API level as well as in the UI.
  const sessions = db.prepare("SELECT * FROM attendance_sessions WHERE class_id = ? AND date = ?").all(classId, todayISO());
  const withRecords = sessions.map((s) => {
    const rows = db.prepare("SELECT student_id, status FROM attendance_records WHERE session_id = ?").all(s.id);
    const records = {};
    rows.forEach((r) => { records[r.student_id] = r.status; });
    return { ...s, records };
  });
  res.json(withRecords);
});

// A teacher can only ever save attendance under their own name — teacherId is never
// accepted from the request body, only derived from their logged-in identity.
router.post("/attendance", (req, res) => {
  const id = teacherId(req);
  const { classId, date, records } = req.body || {};
  if (!classId || !date || !records || typeof records !== "object") return res.status(400).json({ error: "الفصل والتاريخ وسجلات الحضور مطلوبة" });
  if (!isValidISODate(date)) return res.status(400).json({ error: "تاريخ غير صالح" });
  const badStatus = Object.values(records).find((st) => !isValidAttendanceStatus(st));
  if (badStatus !== undefined) {
    return res.status(400).json({ error: `حالة حضور غير معروفة: "${badStatus}" — المسموح: ${ATTENDANCE_STATUSES.join("، ")}` });
  }
  // Teachers can only ever record today's attendance through their own portal —
  // editing a past day's attendance is an admin-only action.
  if (date !== todayISO()) return res.status(403).json({ error: "لا يمكنك تسجيل أو تعديل حضور تاريخ سابق، هذا الإجراء متاح للمدير فقط" });
  const owns = db.prepare("SELECT 1 FROM class_teachers WHERE class_id = ? AND teacher_id = ?").get(classId, id);
  if (!owns) return res.status(403).json({ error: "هذا الفصل غير مسند إليك" });
  const cls = db.prepare("SELECT status FROM classes WHERE id = ?").get(classId);
  if (cls && cls.status === "closed") return res.status(400).json({ error: "هذا الفصل مغلق ولا يمكن تسجيل حضور جديد له" });

  const upsert = db.transaction(() => {
    let session = db.prepare("SELECT * FROM attendance_sessions WHERE class_id = ? AND date = ?").get(classId, date);
    let sessionId;
    if (session) {
      sessionId = session.id;
      db.prepare("UPDATE attendance_sessions SET teacher_id = ? WHERE id = ?").run(id, sessionId);
      db.prepare("DELETE FROM attendance_records WHERE session_id = ?").run(sessionId);
    } else {
      const info = db.prepare("INSERT INTO attendance_sessions (class_id, date, teacher_id) VALUES (?, ?, ?)").run(classId, date, id);
      sessionId = info.lastInsertRowid;
    }
    const insert = db.prepare("INSERT INTO attendance_records (session_id, student_id, status) VALUES (?,?,?)");
    const enrollment = db.prepare("SELECT enrolled_at, withdrawn_at FROM class_students WHERE class_id = ? AND student_id = ?");
    // Only ever record attendance for students who were actually enrolled in this
    // class on this date — never before they joined, never after they withdrew.
    Object.entries(records).forEach(([studentId, status]) => {
      const e = enrollment.get(classId, studentId);
      if (!e) return;
      const enrolledAt = String(e.enrolled_at || "").slice(0, 10);
      const withdrawnAt = e.withdrawn_at ? String(e.withdrawn_at).slice(0, 10) : null;
      if (enrolledAt && date < enrolledAt) return;
      if (withdrawnAt && date > withdrawnAt) return;
      insert.run(sessionId, studentId, status);
    });
    return sessionId;
  });

  const sessionId = upsert();
  res.json({ ok: true, sessionId });
});

// Notes a teacher leaves for a student about a specific class they're both in
// (progress notes, monthly reports, etc.) — visible later on that student's profile.
router.get("/notes", (req, res) => {
  const id = teacherId(req);
  const { studentId, classId } = req.query;
  if (!studentId || !classId) return res.status(400).json({ error: "الطالب والفصل مطلوبان" });
  const owns = db.prepare("SELECT 1 FROM class_teachers WHERE class_id = ? AND teacher_id = ?").get(classId, id);
  if (!owns) return res.status(403).json({ error: "هذا الفصل غير مسند إليك" });

  const notes = db
    .prepare(
      `SELECT sn.*, t.name as teacher_name FROM student_notes sn
       LEFT JOIN teachers t ON t.id = sn.teacher_id
       WHERE sn.student_id = ? AND sn.class_id = ?
       ORDER BY sn.created_at DESC`
    )
    .all(studentId, classId);
  res.json(notes);
});

router.post("/notes", (req, res) => {
  const id = teacherId(req);
  const { studentId, classId, note } = req.body || {};
  if (!studentId || !classId || !note || !note.trim()) {
    return res.status(400).json({ error: "الطالب والفصل ونص الملاحظة مطلوبة" });
  }
  const owns = db.prepare("SELECT 1 FROM class_teachers WHERE class_id = ? AND teacher_id = ?").get(classId, id);
  if (!owns) return res.status(403).json({ error: "هذا الفصل غير مسند إليك" });
  const enrolled = db.prepare("SELECT 1 FROM class_students WHERE class_id = ? AND student_id = ?").get(classId, studentId);
  if (!enrolled) return res.status(400).json({ error: "هذا الطالب غير مسجل في هذا الفصل" });

  const cls = db
    .prepare("SELECT cl.name as class_name, c.name as course_name FROM classes cl LEFT JOIN courses c ON c.id = cl.course_id WHERE cl.id = ?")
    .get(classId);
  const info = db
    .prepare(
      `INSERT INTO student_notes (student_id, class_id, teacher_id, class_name, course_name, note)
       VALUES (?,?,?,?,?,?)`
    )
    .run(studentId, classId, id, cls ? cls.class_name : null, cls ? cls.course_name : null, note.trim());
  res.json({ id: info.lastInsertRowid });
});

// A teacher may only remove their own notes, never another teacher's.
router.delete("/notes/:noteId", (req, res) => {
  const id = teacherId(req);
  const info = db.prepare("DELETE FROM student_notes WHERE id = ? AND teacher_id = ?").run(req.params.noteId, id);
  if (info.changes === 0) return res.status(404).json({ error: "الملاحظة غير موجودة أو لا يمكنك حذفها" });
  res.json({ ok: true });
});

// A teacher may only manage exams for classes they're assigned to.
function ownsClass(classId, id) {
  return !!db.prepare("SELECT 1 FROM class_teachers WHERE class_id = ? AND teacher_id = ?").get(classId, id);
}

router.get("/exams", (req, res) => {
  const id = teacherId(req);
  const { classId } = req.query;
  if (!classId) return res.status(400).json({ error: "معرّف الفصل مطلوب" });
  if (!ownsClass(classId, id)) return res.status(403).json({ error: "هذا الفصل غير مسند إليك" });

  const exams = db
    .prepare(
      `SELECT e.*,
        (SELECT COUNT(*) FROM exam_results er WHERE er.exam_id = e.id AND er.score IS NOT NULL) as gradedCount,
        (SELECT AVG(score) FROM exam_results er WHERE er.exam_id = e.id AND er.score IS NOT NULL) as average
       FROM exams e WHERE e.class_id = ? ORDER BY e.exam_date DESC, e.id DESC`
    )
    .all(classId);
  res.json(exams);
});

router.post("/exams", (req, res) => {
  const id = teacherId(req);
  const { classId, title, examDate, totalMarks, notes } = req.body || {};
  if (!classId || !title) return res.status(400).json({ error: "الفصل وعنوان الامتحان مطلوبان" });
  if (!ownsClass(classId, id)) return res.status(403).json({ error: "هذا الفصل غير مسند إليك" });

  const tm = Number(totalMarks);
  const info = db
    .prepare("INSERT INTO exams (class_id, title, exam_date, total_marks, notes) VALUES (?,?,?,?,?)")
    .run(classId, title, examDate || null, isNaN(tm) || tm <= 0 ? 100 : tm, notes || null);
  res.json({ id: info.lastInsertRowid });
});

router.get("/exams/:examId", (req, res) => {
  const id = teacherId(req);
  const exam = db
    .prepare(
      `SELECT e.*, cl.name as class_name FROM exams e JOIN classes cl ON cl.id = e.class_id WHERE e.id = ?`
    )
    .get(req.params.examId);
  if (!exam) return res.status(404).json({ error: "الامتحان غير موجود" });
  if (!ownsClass(exam.class_id, id)) return res.status(403).json({ error: "هذا الفصل غير مسند إليك" });

  const roster = db
    .prepare(
      `SELECT s.id, s.name FROM class_students cs JOIN students s ON s.id = cs.student_id
       WHERE cs.class_id = ?
         AND s.archived_at IS NULL
         AND (
           cs.withdrawn_at IS NULL
           OR (? IS NOT NULL AND substr(cs.withdrawn_at,1,10) >= ?)
           OR EXISTS (SELECT 1 FROM exam_results er WHERE er.exam_id = ? AND er.student_id = s.id)
         )
       ORDER BY s.name COLLATE NOCASE`
    )
    .all(exam.class_id, exam.exam_date || null, exam.exam_date || null, exam.id);
  const results = db.prepare("SELECT * FROM exam_results WHERE exam_id = ?").all(req.params.examId);
  const resultMap = Object.fromEntries(results.map((r) => [r.student_id, r]));
  const rosterWithScores = roster.map((s) => ({
    studentId: s.id, studentName: s.name,
    score: resultMap[s.id] ? resultMap[s.id].score : null,
    note: resultMap[s.id] ? resultMap[s.id].note : null,
  }));
  const graded = rosterWithScores.filter((r) => r.score !== null && r.score !== undefined);
  const average = graded.length ? round2(graded.reduce((s, r) => s + r.score, 0) / graded.length) : null;

  res.json({ ...exam, roster: rosterWithScores, gradedCount: graded.length, totalStudents: roster.length, average });
});

router.post("/exams/:examId/results", (req, res) => {
  const id = teacherId(req);
  const exam = db.prepare("SELECT class_id FROM exams WHERE id = ?").get(req.params.examId);
  if (!exam) return res.status(404).json({ error: "الامتحان غير موجود" });
  if (!ownsClass(exam.class_id, id)) return res.status(403).json({ error: "هذا الفصل غير مسند إليك" });

  const { results } = req.body || {};
  if (!results || typeof results !== "object") return res.status(400).json({ error: "النتائج مطلوبة" });

  const examRow = db.prepare("SELECT id, class_id, total_marks FROM exams WHERE id = ?").get(req.params.examId);
  const parsed = [];
  for (const [studentId, r] of Object.entries(results)) {
    const enrolled = db
      .prepare("SELECT 1 FROM class_students WHERE class_id = ? AND student_id = ?")
      .get(examRow.class_id, studentId);
    if (!enrolled) return res.status(400).json({ error: "أحد الطلاب غير مسجل في فصل هذا الامتحان" });
    const check = parseExamScore(r && r.score, examRow.total_marks);
    if (!check.ok) return res.status(400).json({ error: check.error });
    parsed.push({ studentId, score: check.value, note: r && r.note ? String(r.note) : null });
  }

  const save = db.transaction(() => {
    parsed.forEach(({ studentId, score, note }) => {
      db.prepare(
        `INSERT INTO exam_results (exam_id, student_id, score, note, updated_at)
         VALUES (?,?,?,?,CURRENT_TIMESTAMP)
         ON CONFLICT(exam_id, student_id) DO UPDATE SET score = excluded.score, note = excluded.note, updated_at = CURRENT_TIMESTAMP`
      ).run(examRow.id, studentId, score, note);
    });
  });
  save();
  res.json({ ok: true });
});

// This teacher's own weekly schedule — only sessions for classes they're assigned to,
// excluding classes that have since closed.
router.get("/schedule", (req, res) => {
  const id = teacherId(req);
  const slots = db
    .prepare(
      `SELECT ss.*, cl.name as class_name, cl.room, t.name as teacher_name, c.name as course_name
       FROM schedule_slots ss
       JOIN classes cl ON cl.id = ss.class_id
       JOIN class_teachers ct ON ct.class_id = ss.class_id
       LEFT JOIN teachers t ON t.id = cl.teacher_id
       LEFT JOIN courses c ON c.id = cl.course_id
       WHERE ct.teacher_id = ? AND cl.status != 'closed' AND cl.archived_at IS NULL
       ORDER BY ss.day_of_week, ss.start_time`
    )
    .all(id);
  res.json(slots);
});

module.exports = router;
