const express = require("express");
const { db } = require("../db/db");

const router = express.Router();

// Everything currently archived, in one place, with enough context for someone to tell
// whether they want it back. Counts of the attached history are included precisely
// because the point of archiving (rather than deleting) is that the history survived —
// this makes that visible before restoring.
router.get("/", (req, res) => {
  const students = db
    .prepare(
      `SELECT s.id, s.name, s.phone, s.status, s.archived_at,
              (SELECT COUNT(*) FROM payments p WHERE p.student_id = s.id) as paymentCount,
              (SELECT COUNT(*) FROM class_students cs WHERE cs.student_id = s.id) as enrollmentCount
       FROM students s WHERE s.archived_at IS NOT NULL ORDER BY s.archived_at DESC`
    )
    .all();

  const teachers = db
    .prepare(
      `SELECT t.id, t.name, t.phone, t.status, t.archived_at,
              (SELECT COUNT(*) FROM teacher_payments tp WHERE tp.teacher_id = t.id) as paymentCount,
              (SELECT COUNT(*) FROM attendance_sessions a WHERE a.teacher_id = t.id) as sessionCount
       FROM teachers t WHERE t.archived_at IS NOT NULL ORDER BY t.archived_at DESC`
    )
    .all();

  const courses = db
    .prepare(
      `SELECT c.id, c.name, c.fee, c.fee_type, c.archived_at,
              (SELECT COUNT(*) FROM classes cl WHERE cl.course_id = c.id) as classCount
       FROM courses c WHERE c.archived_at IS NOT NULL ORDER BY c.archived_at DESC`
    )
    .all();

  const classes = db
    .prepare(
      `SELECT cl.id, cl.name, cl.archived_at, co.name as course_name,
              (SELECT COUNT(*) FROM class_students cs WHERE cs.class_id = cl.id) as studentCount,
              (SELECT COUNT(*) FROM attendance_sessions a WHERE a.class_id = cl.id) as sessionCount
       FROM classes cl LEFT JOIN courses co ON co.id = cl.course_id
       WHERE cl.archived_at IS NOT NULL ORDER BY cl.archived_at DESC`
    )
    .all();

  res.json({
    students,
    teachers,
    courses,
    classes,
    total: students.length + teachers.length + courses.length + classes.length,
  });
});

module.exports = router;
