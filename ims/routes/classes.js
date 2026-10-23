const express = require("express");
const { db } = require("../db/db");
const { loadCourseDiscounts, discountSource } = require("../utils/discounts");
const audit = require("../utils/audit");
const { nowInstant } = require("../utils/clock");
const { todayISO, monthsList, monthlyBillingSchedule, applyDiscount, discountForMonth, earliestCutoff } = require("../utils/dates");
const { classPayHistory, setClassMonthPay } = require("../utils/payroll");

const router = express.Router();

function withCounts(row) {
  const enrolled = db.prepare("SELECT COUNT(*) as c FROM class_students WHERE class_id = ?").get(row.id).c;
  return { ...row, enrolled };
}

router.get("/", (req, res) => {
  const rows = db
    .prepare(
      `SELECT cl.*, c.name as course_name, c.fee_type as course_fee_type, c.delivery_mode as course_delivery_mode, t.name as teacher_name
       FROM classes cl
       LEFT JOIN courses c ON c.id = cl.course_id
       LEFT JOIN teachers t ON t.id = cl.teacher_id
       WHERE cl.archived_at IS NULL
       ORDER BY cl.name COLLATE NOCASE`
    )
    .all();
  res.json(rows.map(withCounts));
});

router.get("/:id", (req, res) => {
  const row = db
    .prepare(
      `SELECT cl.*, c.name as course_name, c.fee as course_fee, c.fee_type as course_fee_type, c.delivery_mode as course_delivery_mode, t.name as teacher_name
       FROM classes cl
       LEFT JOIN courses c ON c.id = cl.course_id
       LEFT JOIN teachers t ON t.id = cl.teacher_id
       WHERE cl.id = ?`
    )
    .get(req.params.id);
  if (!row) return res.status(404).json({ error: "الفصل غير موجود" });

  const roster = db
    .prepare(
      `SELECT s.id, s.name, s.phone, s.status, s.discount_type, s.discount_value,
              s.discount_scope, s.discount_start_month, s.discount_end_month,
              cs.enrolled_at, cs.withdrawn_at
       FROM class_students cs
       JOIN students s ON s.id = cs.student_id
       WHERE cs.class_id = ? AND s.archived_at IS NULL ORDER BY s.name COLLATE NOCASE`
    )
    .all(req.params.id);

  const teachers = db
    .prepare(
      `SELECT t.id, t.name FROM class_teachers ct
       JOIN teachers t ON t.id = ct.teacher_id
       WHERE ct.class_id = ? ORDER BY t.name COLLATE NOCASE`
    )
    .all(req.params.id);

  let monthlyLedger = null;
  if (row.course_fee_type === "monthly" && roster.length) {
    const today = row.closed_at || todayISO();
    const earliest = roster.reduce((min, s) => (s.enrolled_at < min ? s.enrolled_at : min), roster[0].enrolled_at);
    const months = monthsList(earliest, today);
    const paidRows = db
      .prepare(
        `SELECT student_id, month, COALESCE(SUM(amount),0) as total FROM payments
         WHERE class_id = ? AND month IS NOT NULL GROUP BY student_id, month`
      )
      .all(req.params.id);
    const paidMap = {};
    paidRows.forEach((p) => { paidMap[p.student_id + "|" + p.month] = p.total; });
    const fee = Number(row.course_fee || 0);
    const courseDiscounts = loadCourseDiscounts();

    monthlyLedger = {
      months,
      rows: roster.map((s) => {
        // Each student's own billing schedule: their enrollment month is prorated
        // by which week they registered in; every month after that is billed in full
        // until either the class closes or they withdraw, whichever comes first —
        // that final month is prorated by week too (mirrored: later withdrawal = more
        // owed). Then any personal discount they have is applied on top.
        const studentEnd = earliestCutoff(row.closed_at, s.withdrawn_at);
        const src = discountSource(s, s.id, row.course_id, courseDiscounts);
        const schedule = monthlyBillingSchedule(s.enrolled_at, studentEnd, fee, s.withdrawn_at).map((x) => {
          const d = discountForMonth(src, x.month);
          return { ...x, amountDue: applyDiscount(x.amountDue, d.type, d.value) };
        });
        const dueMap = Object.fromEntries(schedule.map((x) => [x.month, x.amountDue]));
        return {
          studentId: s.id,
          studentName: s.name,
          cells: months.map((m) => {
            const amountDue = dueMap[m];
            if (amountDue === undefined) return { month: m, status: "na", paidAmount: 0, amountDue: 0 };
            const paidAmt = paidMap[s.id + "|" + m] || 0;
            return {
              month: m,
              amountDue,
              paidAmount: paidAmt,
              status: amountDue > 0 && paidAmt >= amountDue ? "paid" : paidAmt > 0 ? "partial" : "due",
            };
          }),
        };
      }),
    };
  }

  res.json({ ...row, roster, teachers, monthlyLedger });
});

router.post("/", (req, res) => {
  const b = req.body || {};
  if (!b.name || !b.courseId) return res.status(400).json({ error: "اسم الفصل والكورس مطلوبان" });
  const info = db
    .prepare("INSERT INTO classes (name, course_id, teacher_id, schedule, room, capacity) VALUES (?,?,?,?,?,?)")
    .run(b.name, b.courseId, b.teacherId || null, b.schedule || null, b.room || null, b.capacity || null);
  if (b.teacherId) {
    db.prepare("INSERT OR IGNORE INTO class_teachers (class_id, teacher_id) VALUES (?, ?)").run(info.lastInsertRowid, b.teacherId);
  }
  res.json({ id: info.lastInsertRowid });
});

router.put("/:id", (req, res) => {
  const b = req.body || {};
  if (!b.name || !b.courseId) return res.status(400).json({ error: "اسم الفصل والكورس مطلوبان" });
  const info = db
    .prepare("UPDATE classes SET name=?, course_id=?, teacher_id=?, schedule=?, room=?, capacity=? WHERE id=?")
    .run(b.name, b.courseId, b.teacherId || null, b.schedule || null, b.room || null, b.capacity || null, req.params.id);
  if (info.changes === 0) return res.status(404).json({ error: "الفصل غير موجود" });
  if (b.teacherId) {
    db.prepare("INSERT OR IGNORE INTO class_teachers (class_id, teacher_id) VALUES (?, ?)").run(req.params.id, b.teacherId);
  }
  res.json({ ok: true });
});

// Restores an archived class, bringing back its roster, attendance history and
// schedule slots — none of which were ever deleted.
router.post("/:id/restore", (req, res) => {
  const cls = db.prepare("SELECT * FROM classes WHERE id = ?").get(req.params.id);
  if (!cls) return res.status(404).json({ error: "الفصل غير موجود" });
  if (!cls.archived_at) return res.status(400).json({ error: "هذا الفصل غير مؤرشف" });
  db.prepare("UPDATE classes SET archived_at = NULL WHERE id = ?").run(req.params.id);
  audit.record(req, {
    action: audit.ACTIONS.CLASS_RESTORE, entity: "class", entityId: req.params.id,
    summary: `استعادة الفصل "${cls.name}" من الأرشيف`,
  });
  res.json({ ok: true, restored: true });
});

// Archives a class. A hard delete cascaded into attendance_sessions (and therefore
// attendance_records) and class_students, destroying the attendance history and every
// enrolment record — and it also orphaned payments (payments.class_id ON DELETE SET
// NULL), breaking the link between a paid month and the class it paid for.
router.delete("/:id", (req, res) => {
  const cls = db.prepare("SELECT id, archived_at FROM classes WHERE id = ?").get(req.params.id);
  if (!cls) return res.status(404).json({ error: "الفصل غير موجود" });
  if (cls.archived_at) return res.json({ ok: true, archived: true, alreadyArchived: true });

  db.prepare("UPDATE classes SET archived_at = ? WHERE id = ?").run(nowInstant(), req.params.id);
  audit.record(req, { action: audit.ACTIONS.CLASS_ARCHIVE, entity: "class", entityId: req.params.id, summary: "أرشفة" });
  res.json({ ok: true, archived: true });
});

// Closes a class permanently: freezes further tuition billing and teacher-pay accrual
// as of today, and records each currently-enrolled student's pass/fail outcome.
router.post("/:id/close", (req, res) => {
  const cls = db.prepare("SELECT * FROM classes WHERE id = ?").get(req.params.id);
  if (!cls) return res.status(404).json({ error: "الفصل غير موجود" });
  if (cls.status === "closed") return res.status(400).json({ error: "هذا الفصل مغلق بالفعل" });

  const { results } = req.body || {};
  if (!results || typeof results !== "object") return res.status(400).json({ error: "نتائج الطلاب مطلوبة" });

  const roster = db.prepare("SELECT student_id FROM class_students WHERE class_id = ? AND withdrawn_at IS NULL").all(req.params.id);
  const course = cls.course_id ? db.prepare("SELECT name FROM courses WHERE id = ?").get(cls.course_id) : null;
  const closedAt = todayISO();

  const doClose = db.transaction(() => {
    roster.forEach((r) => {
      const result = results[r.student_id] === "failed" ? "failed" : "passed";
      db.prepare(
        `INSERT INTO class_completions (student_id, class_id, class_name, course_name, result, closed_at)
         VALUES (?,?,?,?,?,?)`
      ).run(r.student_id, req.params.id, cls.name, course ? course.name : null, result, closedAt);
    });
    db.prepare("UPDATE classes SET status = 'closed', closed_at = ? WHERE id = ?").run(closedAt, req.params.id);
  });
  doClose();
  audit.record(req, {
    action: audit.ACTIONS.CLASS_CLOSE, entity: "class", entityId: req.params.id,
    summary: `إغلاق الفصل بتاريخ ${closedAt} وتسجيل نتائج ${roster.length} طالبًا`,
    after: { closedAt, studentCount: roster.length },
  });

  res.json({ ok: true, closedAt, studentCount: roster.length });
});

router.post("/:id/teachers", (req, res) => {
  const { teacherId } = req.body || {};
  if (!teacherId) return res.status(400).json({ error: "معرّف المعلم مطلوب" });
  const cls = db.prepare("SELECT status FROM classes WHERE id = ?").get(req.params.id);
  if (cls && cls.status === "closed") return res.status(400).json({ error: "هذا الفصل مغلق ولا يمكن التعديل عليه" });
  try {
    db.prepare("INSERT INTO class_teachers (class_id, teacher_id) VALUES (?, ?)").run(req.params.id, teacherId);
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: "هذا المعلم مُسند بالفعل لهذا الفصل" });
  }
});

router.delete("/:id/teachers/:teacherId", (req, res) => {
  db.prepare("DELETE FROM class_teachers WHERE class_id = ? AND teacher_id = ?").run(req.params.id, req.params.teacherId);
  res.json({ ok: true });
});

// Monthly pay for this class: a manually-set budget, split across however many lessons
// the class had that month, credited to whichever teacher taught each lesson.
router.get("/:id/pay-history", (req, res) => {
  res.json(classPayHistory(req.params.id));
});

router.post("/:id/pay", (req, res) => {
  const { month, amount, plannedSessions } = req.body || {};
  const amt = Number(amount);
  const planned = Number(plannedSessions);
  if (!month || !/^\d{4}-\d{2}$/.test(month)) return res.status(400).json({ error: "الشهر مطلوب بصيغة صحيحة" });
  if (isNaN(amt) || amt < 0) return res.status(400).json({ error: "المبلغ مطلوب" });
  if (isNaN(planned) || planned < 0 || !Number.isInteger(planned)) return res.status(400).json({ error: "عدد الحصص المقررة مطلوب (رقم صحيح)" });
  setClassMonthPay(req.params.id, month, amt, planned);
  res.json({ ok: true });
});

// Exams for this class — a lightweight list (details/results live at /api/exams/:id).
router.get("/:id/exams", (req, res) => {
  const exams = db
    .prepare(
      `SELECT e.*,
        (SELECT COUNT(*) FROM exam_results er WHERE er.exam_id = e.id AND er.score IS NOT NULL) as gradedCount,
        (SELECT AVG(score) FROM exam_results er WHERE er.exam_id = e.id AND er.score IS NOT NULL) as average
       FROM exams e WHERE e.class_id = ? ORDER BY e.exam_date DESC, e.id DESC`
    )
    .all(req.params.id);
  res.json(exams);
});

router.post("/:id/exams", (req, res) => {
  const b = req.body || {};
  if (!b.title) return res.status(400).json({ error: "عنوان الامتحان مطلوب" });
  const totalMarks = Number(b.totalMarks);
  const info = db
    .prepare("INSERT INTO exams (class_id, title, exam_date, total_marks, notes) VALUES (?,?,?,?,?)")
    .run(req.params.id, b.title, b.examDate || null, isNaN(totalMarks) || totalMarks <= 0 ? 100 : totalMarks, b.notes || null);
  res.json({ id: info.lastInsertRowid });
});

router.post("/:id/students", (req, res) => {
  const { studentId, enrolledAt } = req.body || {};
  if (!studentId) return res.status(400).json({ error: "معرّف الطالب مطلوب" });
  const cls = db.prepare("SELECT status FROM classes WHERE id = ?").get(req.params.id);
  if (cls && cls.status === "closed") return res.status(400).json({ error: "هذا الفصل مغلق ولا يمكن إضافة طلاب إليه" });
  const date = enrolledAt || todayISO();
  try {
    db.prepare("INSERT INTO class_students (class_id, student_id, enrolled_at) VALUES (?, ?, ?)").run(req.params.id, studentId, date);
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: "الطالب مسجل بالفعل في هذا الفصل" });
  }
});

router.put("/:id/students/:studentId", (req, res) => {
  const { enrolledAt } = req.body || {};
  if (!enrolledAt) return res.status(400).json({ error: "تاريخ التسجيل مطلوب" });
  const info = db
    .prepare("UPDATE class_students SET enrolled_at = ? WHERE class_id = ? AND student_id = ?")
    .run(enrolledAt, req.params.id, req.params.studentId);
  if (info.changes === 0) return res.status(404).json({ error: "هذا الطالب غير مسجل في هذا الفصل" });
  res.json({ ok: true });
});

router.delete("/:id/students/:studentId", (req, res) => {
  db.prepare("DELETE FROM class_students WHERE class_id = ? AND student_id = ?").run(req.params.id, req.params.studentId);
  res.json({ ok: true });
});

// Withdraws a student from a class as of a specific date, chosen by admin/staff.
// Unlike removing them outright, this keeps their enrollment on record — billing for
// this class simply stops accruing after the withdrawal date, with that final month
// prorated by week (the later in the month they leave, the more of it they owe for —
// the mirror of how the enrollment month is prorated).
router.post("/:id/students/:studentId/withdraw", (req, res) => {
  const { withdrawnAt } = req.body || {};
  if (!withdrawnAt) return res.status(400).json({ error: "تاريخ الانسحاب مطلوب" });
  const enrollment = db
    .prepare("SELECT enrolled_at FROM class_students WHERE class_id = ? AND student_id = ?")
    .get(req.params.id, req.params.studentId);
  if (!enrollment) return res.status(404).json({ error: "هذا الطالب غير مسجل في هذا الفصل" });
  if (withdrawnAt < String(enrollment.enrolled_at).slice(0, 10)) {
    return res.status(400).json({ error: "تاريخ الانسحاب لا يمكن أن يكون قبل تاريخ التسجيل" });
  }
  db.prepare("UPDATE class_students SET withdrawn_at = ? WHERE class_id = ? AND student_id = ?")
    .run(withdrawnAt, req.params.id, req.params.studentId);
  res.json({ ok: true });
});

// Reverses a withdrawal (e.g. entered by mistake) — the student becomes active in the
// class again, with no separate "undo" trail kept.
router.delete("/:id/students/:studentId/withdraw", (req, res) => {
  db.prepare("UPDATE class_students SET withdrawn_at = NULL WHERE class_id = ? AND student_id = ?")
    .run(req.params.id, req.params.studentId);
  res.json({ ok: true });
});

module.exports = router;
