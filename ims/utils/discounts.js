// Per-course student discounts.
//
// Billing everywhere calls discountForMonth(row, month), which only reads a row's
// discount_type / discount_value / discount_scope / discount_start_month /
// discount_end_month. A per-course discount is stored with exactly those column names,
// so choosing WHICH row to hand over is the whole feature — the maths is untouched.
//
// Rule: a discount set for a specific course REPLACES the student's general discount
// for that course only (it does not stack). Every other course keeps the general one.

const { db } = require("../db/db");

// One query per request: every per-course discount, keyed "studentId:courseId".
function loadCourseDiscounts() {
  const map = new Map();
  db.prepare("SELECT * FROM student_course_discounts").all()
    .forEach((r) => map.set(`${r.student_id}:${r.course_id}`, r));
  return map;
}

// The row whose discount_* settings govern this student's fees on this course.
function discountSource(studentRow, studentId, courseId, map) {
  if (map && courseId != null) {
    const override = map.get(`${studentId}:${courseId}`);
    if (override) return override;
  }
  return studentRow;
}

module.exports = { loadCourseDiscounts, discountSource };
