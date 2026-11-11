// Study points: a per-course score the student earns by practising. Visible to the
// student and to the course's staff/teachers; never ranked against other students.
// Every award has a (reason, ref) key, so it is credited at most once.

const { db } = require("../db/db");
const { nowInstant } = require("./clock");

const POINTS = {
  review: 1,            // a flashcard review (once per card+direction per day)
  practice_correct: 2,  // a practice question answered correctly (once per question, ever)
  practice_done: 5,     // finishing a practice set (once per set per day)
  assignment_done: 10,  // completing an assignment (once per assignment)
};

function award(studentId, courseId, reason, ref) {
  const points = POINTS[reason];
  if (!points) return 0;
  const info = db
    .prepare("INSERT OR IGNORE INTO study_points (student_id, course_id, points, reason, ref, created_at) VALUES (?,?,?,?,?,?)")
    .run(studentId, courseId || null, points, reason, String(ref), nowInstant());
  return info.changes ? points : 0;
}

function totalsForStudent(studentId) {
  return db
    .prepare(
      `SELECT p.course_id AS courseId, c.name AS courseName, SUM(p.points) AS points FROM study_points p
       LEFT JOIN courses c ON c.id = p.course_id WHERE p.student_id = ? GROUP BY p.course_id ORDER BY points DESC`
    )
    .all(studentId);
}

function totalsForCourse(courseId) {
  return new Map(
    db.prepare("SELECT student_id, SUM(points) AS points FROM study_points WHERE course_id = ? GROUP BY student_id").all(courseId)
      .map((r) => [r.student_id, r.points])
  );
}

module.exports = { POINTS, award, totalsForStudent, totalsForCourse };
