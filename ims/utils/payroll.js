const { db } = require("../db/db");
const { round2 } = require("./dates");

// --- Teacher pay model ---
// Pay is set manually per class, per month: a total budget for that class that month,
// AND how many lessons that budget is meant to cover (planned_sessions) — both set by
// the admin up front, so the per-lesson rate is fixed from day one of the month rather
// than shifting as lessons actually happen (dividing by lessons-so-far would otherwise
// hand the entire month's budget to whoever teaches the very first lesson). Whichever
// teacher actually taught a given lesson earns that lesson's fixed share. Editing a
// month's budget or planned count only ever affects that (class, month) — past months
// are untouched because each is its own independent record.

// The rate for one class in one month: budget ÷ the planned lesson count (not however
// many lessons have actually happened so far).
function classMonthRate(classId, month) {
  const row = db
    .prepare("SELECT amount, planned_sessions FROM class_monthly_pay WHERE class_id = ? AND month = ?")
    .get(classId, month);
  const amount = row ? Number(row.amount) : 0;
  const plannedSessions = row ? Number(row.planned_sessions) : 0;
  const sessionsGivenTotal = db
    .prepare("SELECT COUNT(*) as c FROM attendance_sessions WHERE class_id = ? AND date LIKE ?")
    .get(classId, month + "%").c;
  const perLesson = plannedSessions > 0 ? amount / plannedSessions : 0;
  // Payroll safety: when a class-month has no budget / no planned session count, the
  // per-lesson rate is 0 — which previously showed up as a confident "0.00 due" even
  // though lessons had been taught. That is missing configuration, not a real zero, so
  // it is reported as such and never presented as a settled figure.
  const unconfigured = plannedSessions <= 0 || amount <= 0;
  return { amount, plannedSessions, sessionsGivenTotal, perLesson, unconfigured };
}

// Per-teacher breakdown of who taught how many of that class's lessons that month, and
// what each of them earned at the fixed per-lesson rate.
function classMonthTeacherBreakdown(classId, month) {
  const { amount, plannedSessions, sessionsGivenTotal, perLesson, unconfigured } = classMonthRate(classId, month);
  const rows = db
    .prepare(
      `SELECT a.teacher_id, t.name as teacherName, COUNT(*) as sessionsGiven
       FROM attendance_sessions a
       LEFT JOIN teachers t ON t.id = a.teacher_id
       WHERE a.class_id = ? AND a.date LIKE ? AND a.teacher_id IS NOT NULL
       GROUP BY a.teacher_id
       ORDER BY t.name COLLATE NOCASE`
    )
    .all(classId, month + "%");
  const teacherBreakdown = rows.map((r) => ({
    teacherId: r.teacher_id,
    teacherName: r.teacherName || "—",
    sessionsGiven: r.sessionsGiven,
    earned: round2(perLesson * r.sessionsGiven),
  }));
  return {
    amount, plannedSessions, sessionsGivenTotal, perLesson, teacherBreakdown, unconfigured,
    overPlanned: plannedSessions > 0 && sessionsGivenTotal > plannedSessions,
    // What the class will actually pay out at the fixed rate vs the budget that was set.
    projectedPayout: round2(perLesson * sessionsGivenTotal),
    budgetOverrun: plannedSessions > 0 ? round2(Math.max(0, perLesson * sessionsGivenTotal - amount)) : 0,
  };
}

// Every month (sorted, most recent first) that has either a budget set or lessons
// recorded for a class, with the full breakdown for each — used for the class's pay
// history table.
function classPayHistory(classId) {
  const budgetMonths = db.prepare("SELECT month FROM class_monthly_pay WHERE class_id = ?").all(classId).map((r) => r.month);
  const sessionMonths = db
    .prepare("SELECT DISTINCT substr(date,1,7) as month FROM attendance_sessions WHERE class_id = ?")
    .all(classId)
    .map((r) => r.month);
  const months = Array.from(new Set([...budgetMonths, ...sessionMonths])).sort().reverse();
  return months.map((month) => ({ month, ...classMonthTeacherBreakdown(classId, month) }));
}

function setClassMonthPay(classId, month, amount, plannedSessions) {
  db.prepare(
    `INSERT INTO class_monthly_pay (class_id, month, amount, planned_sessions, updated_at)
     VALUES (?,?,?,?,CURRENT_TIMESTAMP)
     ON CONFLICT(class_id, month) DO UPDATE SET amount = excluded.amount, planned_sessions = excluded.planned_sessions, updated_at = CURRENT_TIMESTAMP`
  ).run(classId, month, amount, plannedSessions);
}

// What a teacher is owed in total: across every class and every month they've taught
// at least one lesson in, their share of that class-month's budget.
function computeTeacherPayroll(teacherId) {
  const teacher = db.prepare("SELECT * FROM teachers WHERE id = ?").get(teacherId);
  if (!teacher) return null;

  const rows = db
    .prepare(
      `SELECT class_id, substr(date,1,7) as month, COUNT(*) as sessionsGiven
       FROM attendance_sessions
       WHERE teacher_id = ?
       GROUP BY class_id, substr(date,1,7)
       ORDER BY month DESC`
    )
    .all(teacherId);

  let amountDue = 0;
  const breakdown = rows.map((r) => {
    const { amount, plannedSessions, perLesson, sessionsGivenTotal, unconfigured } = classMonthRate(r.class_id, r.month);
    const earned = round2(perLesson * r.sessionsGiven);
    amountDue += earned;
    const cls = db.prepare("SELECT name FROM classes WHERE id = ?").get(r.class_id);
    return {
      classId: r.class_id,
      className: cls ? cls.name : "—",
      month: r.month,
      sessionsGiven: r.sessionsGiven,
      plannedSessions,
      monthlyAmount: amount,
      perLesson: round2(perLesson),
      earned,
      // Flags for the UI — the amounts above are unchanged.
      unconfigured,
      overPlanned: plannedSessions > 0 && sessionsGivenTotal > plannedSessions,
    };
  });

  // Aggregate warnings so a screen can say "this figure is incomplete" rather than
  // presenting an understated total as final.
  const warnings = [];
  const unconfiguredRows = breakdown.filter((b) => b.unconfigured);
  if (unconfiguredRows.length) {
    warnings.push({
      type: "unconfigured_months",
      months: unconfiguredRows.map((b) => ({ className: b.className, month: b.month, sessionsGiven: b.sessionsGiven })),
      message: "توجد أشهر أعطى فيها المعلم حصصًا دون تحديد ميزانية الفصل أو عدد الحصص المقررة — المبلغ المعروض ناقص حتى تُضبط من صفحة الفصل.",
    });
  }
  const overRows = breakdown.filter((b) => b.overPlanned);
  if (overRows.length) {
    warnings.push({
      type: "over_planned",
      months: overRows.map((b) => ({ className: b.className, month: b.month, sessionsGiven: b.sessionsGiven, plannedSessions: b.plannedSessions })),
      message: "عدد الحصص المُعطاة تجاوز العدد المقرر في بعض الأشهر — مجموع رواتب الفصل سيتجاوز الميزانية المحددة له.",
    });
  }

  const paid = db.prepare("SELECT COALESCE(SUM(amount),0) as t FROM teacher_payments WHERE teacher_id = ?").get(teacherId).t;
  return {
    teacher,
    amountDue: round2(amountDue),
    paid,
    remaining: round2(amountDue - paid),
    breakdown,
    warnings,
    incomplete: unconfiguredRows.length > 0,
  };
}

module.exports = { classMonthRate, classMonthTeacherBreakdown, classPayHistory, setClassMonthPay, computeTeacherPayroll };
