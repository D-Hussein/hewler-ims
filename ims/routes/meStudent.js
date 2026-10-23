const express = require("express");
const { db } = require("../db/db");
const { loadCourseDiscounts, discountSource } = require("../utils/discounts");
const requireAuth = require("../middleware/auth");
const { requireRole } = requireAuth;
const { monthlyBillingSchedule, applyDiscount, discountForMonth, monthLabel, round2, earliestCutoff } = require("../utils/dates");

const router = express.Router();
router.use(requireAuth, requireRole("student"));

router.get("/", (req, res) => {
  const studentId = req.user.linkedStudentId;
  if (!studentId) return res.status(400).json({ error: "هذا الحساب غير مرتبط بسجل طالب" });
  const row = db.prepare("SELECT * FROM students WHERE id = ?").get(studentId);
  if (!row) return res.status(404).json({ error: "سجل الطالب غير موجود" });

  const classes = db
    .prepare(
      `SELECT cl.id, cl.name, cl.schedule, cl.status, cl.closed_at, cs.enrolled_at, cs.withdrawn_at,
              cl.course_id, c.name as course_name, c.fee, c.fee_type, c.delivery_mode as course_delivery_mode, t.name as teacher_name
       FROM class_students cs
       JOIN classes cl ON cl.id = cs.class_id
       LEFT JOIN courses c ON c.id = cl.course_id
       LEFT JOIN teachers t ON t.id = cl.teacher_id
       WHERE cs.student_id = ? AND cl.archived_at IS NULL
       ORDER BY cl.name COLLATE NOCASE`
    )
    .all(studentId);

  let due = 0;
  const courseDiscounts = loadCourseDiscounts();
  const classesWithMonthly = classes.map((c) => {
    const endDate = earliestCutoff(c.closed_at, c.withdrawn_at);
    const src = discountSource(row, row.id, c.course_id, courseDiscounts);
    const oneTimeDiscount = discountForMonth(src, null);
    const effectiveFee = applyDiscount(Number(c.fee || 0), oneTimeDiscount.type, oneTimeDiscount.value);
    if (c.fee_type === "monthly") {
      const schedule = monthlyBillingSchedule(c.enrolled_at, endDate, c.fee, c.withdrawn_at).map((m) => {
        const d = discountForMonth(src, m.month);
        return { ...m, amountDue: applyDiscount(m.amountDue, d.type, d.value) };
      });
      due += schedule.reduce((s, m) => s + m.amountDue, 0);
      const paidRows = db
        .prepare(
          `SELECT month, COALESCE(SUM(amount),0) as total FROM payments
           WHERE student_id = ? AND class_id = ? AND month IS NOT NULL GROUP BY month`
        )
        .all(studentId, c.id);
      const paidMap = Object.fromEntries(paidRows.map((p) => [p.month, p.total]));
      const monthlyStatus = schedule.map(({ month, amountDue }) => {
        const paidAmt = paidMap[month] || 0;
        return {
          month, amountDue, paidAmount: paidAmt,
          status: amountDue > 0 && paidAmt >= amountDue ? "paid" : paidAmt > 0 ? "partial" : "due",
        };
      });
      return { ...c, effectiveFee, monthlyStatus };
    }
    due += effectiveFee;
    return { ...c, effectiveFee, monthlyStatus: null };
  });

  const paid = db.prepare("SELECT COALESCE(SUM(amount),0) as total FROM payments WHERE student_id = ?").get(studentId).total;
  const balance = round2(due - paid);
  const allPayments = db.prepare("SELECT * FROM payments WHERE student_id = ? ORDER BY date DESC, id DESC").all(studentId);
  const payments = allPayments.slice(0, 3);

  // A student should never be confronted with a scary lifetime total. Instead:
  //  - if nothing but the current/latest month is outstanding (no older backlog),
  //    just show that latest month's status per class;
  //  - if there's a real backlog (an older month still unpaid), list exactly which
  //    months those are and the total that needs to be paid to catch up.
  const monthlyClasses = classesWithMonthly.filter((c) => c.fee_type === "monthly" && c.monthlyStatus && c.monthlyStatus.length);
  const previousUnpaid = [];
  const lastMonthEntries = [];
  monthlyClasses.forEach((c) => {
    const status = c.monthlyStatus;
    const lastIdx = status.length - 1;
    status.forEach((m, idx) => {
      const remaining = round2(m.amountDue - m.paidAmount);
      const entry = { className: c.name, courseName: c.course_name, month: m.month, monthLabel: monthLabel(m.month), amountDue: m.amountDue, paidAmount: m.paidAmount, remaining, status: m.status };
      if (idx === lastIdx) lastMonthEntries.push(entry);
      else if (remaining > 0) previousUnpaid.push(entry);
    });
  });
  const lastMonthDue = lastMonthEntries.filter((e) => e.remaining > 0);

  let feeSummary;
  if (balance <= 0) {
    feeSummary = { hasBacklog: false, message: "جميع الرسوم مدفوعة", totalDue: 0, items: lastMonthEntries };
  } else if (previousUnpaid.length > 0 || lastMonthDue.length > 0) {
    const dueItems = [...previousUnpaid, ...lastMonthDue];
    const labels = [...new Set(dueItems.map((e) => e.monthLabel))];
    const totalDue = round2(dueItems.reduce((s, e) => s + e.remaining, 0));
    feeSummary = {
      hasBacklog: previousUnpaid.length > 0,
      message: labels.length === 1 ? `رسوم شهر ${labels[0]} تستحق الدفع` : `رسوم أشهر ${labels.join("، ")} تستحق الدفع`,
      totalDue,
      items: dueItems,
    };
  } else {
    // Balance is positive but not explained by a monthly class (e.g. an unpaid
    // one-time course fee) — still report the true total, just without a month list.
    feeSummary = { hasBacklog: true, message: "يوجد مبلغ مستحق الدفع", totalDue: balance, items: [] };
  }

  const attendanceRows = db.prepare("SELECT status FROM attendance_records WHERE student_id = ?").all(studentId);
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
    .all(studentId);

  const notes = db
    .prepare(
      `SELECT sn.*, t.name as teacher_name FROM student_notes sn
       LEFT JOIN teachers t ON t.id = sn.teacher_id
       WHERE sn.student_id = ?
       ORDER BY sn.created_at DESC`
    )
    .all(studentId);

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
    .all(studentId);

  const discountLabel = (() => {
    if (!row.discount_type || row.discount_type === "none" || !(row.discount_value > 0)) return null;
    const amount = row.discount_type === "percent" ? `${row.discount_value}%` : "$" + row.discount_value;
    if (row.discount_scope !== "range") return amount;
    if (row.discount_start_month === row.discount_end_month) return `${amount} (${monthLabel(row.discount_start_month)})`;
    return `${amount} (${monthLabel(row.discount_start_month)}–${monthLabel(row.discount_end_month)})`;
  })();

  res.json({
    name: row.name, phone: row.phone, email: row.email, status: row.status, discountLabel,
    classes: classesWithMonthly, due: round2(due), paid, balance, payments, feeSummary, attendancePct, completions, notes, examResults,
  });
});

// This student's own weekly schedule — only sessions for classes they're actively
// enrolled in (not withdrawn from, and the class hasn't closed).
router.get("/schedule", (req, res) => {
  const studentId = req.user.linkedStudentId;
  if (!studentId) return res.status(400).json({ error: "هذا الحساب غير مرتبط بسجل طالب" });
  const slots = db
    .prepare(
      `SELECT ss.*, cl.name as class_name, cl.room, t.name as teacher_name, c.name as course_name
       FROM schedule_slots ss
       JOIN classes cl ON cl.id = ss.class_id
       JOIN class_students cs ON cs.class_id = ss.class_id
       LEFT JOIN teachers t ON t.id = cl.teacher_id
       LEFT JOIN courses c ON c.id = cl.course_id
       WHERE cs.student_id = ? AND cs.withdrawn_at IS NULL AND cl.status != 'closed' AND cl.archived_at IS NULL
       ORDER BY ss.day_of_week, ss.start_time`
    )
    .all(studentId);
  res.json(slots);
});

module.exports = router;
