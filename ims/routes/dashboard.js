const express = require("express");
const { db } = require("../db/db");
const { loadCourseDiscounts, discountSource } = require("../utils/discounts");
const { currentMonth } = require("../utils/clock");
const { todayISO, monthlyBillingSchedule, applyDiscount, discountForMonth, earliestCutoff } = require("../utils/dates");

const router = express.Router();

router.get("/", (req, res) => {
  const students = db.prepare("SELECT COUNT(*) as c FROM students WHERE archived_at IS NULL").get().c;
  const activeStudents = db.prepare("SELECT COUNT(*) as c FROM students WHERE status = 'active' AND archived_at IS NULL").get().c;
  const teachers = db.prepare("SELECT COUNT(*) as c FROM teachers WHERE archived_at IS NULL").get().c;
  const courses = db.prepare("SELECT COUNT(*) as c FROM courses WHERE archived_at IS NULL").get().c;
  const classes = db.prepare("SELECT COUNT(*) as c FROM classes WHERE archived_at IS NULL").get().c;

  const monthPrefix = currentMonth(); // TZ-01: institute-local month, not UTC
  const monthRevenue = db
    .prepare("SELECT COALESCE(SUM(amount),0) as t FROM payments WHERE date LIKE ?")
    .get(monthPrefix + "%").t;

  const today = todayISO();
  const enrollments = db
    .prepare(
      `SELECT cs.student_id, cl.course_id, cs.enrolled_at, cs.withdrawn_at, c.fee, c.fee_type, cl.closed_at,
              s.discount_type, s.discount_value, s.discount_scope, s.discount_start_month, s.discount_end_month
       FROM class_students cs
       JOIN classes cl ON cl.id = cs.class_id
       LEFT JOIN courses c ON c.id = cl.course_id
       JOIN students s ON s.id = cs.student_id
       WHERE s.archived_at IS NULL AND cl.archived_at IS NULL`
    )
    .all();
  let totalDue = 0;
  const courseDiscounts = loadCourseDiscounts();
  enrollments.forEach((e) => {
    const endDate = earliestCutoff(e.closed_at, e.withdrawn_at);
    const src = discountSource(e, e.student_id, e.course_id, courseDiscounts);
    if (e.fee_type === "monthly") {
      const schedule = monthlyBillingSchedule(e.enrolled_at, endDate, e.fee, e.withdrawn_at);
      totalDue += schedule.reduce((s, m) => {
        const d = discountForMonth(src, m.month);
        return s + applyDiscount(m.amountDue, d.type, d.value);
      }, 0);
    } else {
      const d = discountForMonth(src, null);
      totalDue += applyDiscount(Number(e.fee || 0), d.type, d.value);
    }
  });
  const totalPaid = db.prepare("SELECT COALESCE(SUM(amount),0) as t FROM payments").get().t;

  const todaySessions = db.prepare("SELECT id FROM attendance_sessions WHERE date = ?").all(today);
  let present = 0, total = 0;
  todaySessions.forEach((s) => {
    const recs = db.prepare("SELECT status FROM attendance_records WHERE session_id = ?").all(s.id);
    total += recs.length;
    present += recs.filter((r) => r.status === "present").length;
  });

  const recentPayments = db
    .prepare(
      `SELECT p.*, s.name as student_name FROM payments p
       JOIN students s ON s.id = p.student_id
       ORDER BY p.date DESC, p.id DESC LIMIT 6`
    )
    .all();

  res.json({
    students,
    activeStudents,
    teachers,
    courses,
    classes,
    monthRevenue,
    outstanding: Math.max(0, totalDue - totalPaid),
    todayAttendance: total ? Math.round((present / total) * 100) : null,
    recentPayments,
  });
});

module.exports = router;
