// Who may use which study material.
//
// Study tools belong to a COURSE. A student uses a course's decks, practice sets and
// assignments while they have a current enrolment in one of its classes: student active
// and not archived; class not archived and not closed; enrolled on/before today and not
// withdrawn before today. (Unlike the online curriculum, this does not require the course
// content to be published — study tools work for on-site courses too.)
// Staff/teachers manage a course's material under the same rule as its curriculum
// (utils/lmsAccess.canManageCourse: teachers only for the courses of their classes).

const { db } = require("../db/db");
const { todayISO } = require("./clock");
const lmsAccess = require("./lmsAccess");

function studentCourseIds(studentId) {
  const st = db.prepare("SELECT status, archived_at FROM students WHERE id = ?").get(studentId);
  if (!st || st.archived_at || st.status !== "active") return [];
  const today = todayISO();
  return db
    .prepare(
      `SELECT DISTINCT cl.course_id AS id FROM class_students cs
       JOIN classes cl ON cl.id = cs.class_id JOIN courses c ON c.id = cl.course_id
       WHERE cs.student_id = ? AND cl.archived_at IS NULL AND cl.status != 'closed' AND c.archived_at IS NULL
         AND substr(cs.enrolled_at, 1, 10) <= ? AND (cs.withdrawn_at IS NULL OR substr(cs.withdrawn_at, 1, 10) >= ?)`
    )
    .all(studentId, today, today)
    .map((r) => r.id);
}

// The deck if this student may study it, else null. Personal decks: owner only.
// Institute decks: published, not archived, in one of the student's current courses.
function deckForStudent(studentId, deckId) {
  const d = db.prepare("SELECT * FROM study_decks WHERE id = ?").get(deckId);
  if (!d || d.archived_at) return null;
  if (d.owner_student_id) return d.owner_student_id === studentId ? d : null;
  if (d.status !== "published") return null;
  return studentCourseIds(studentId).includes(d.course_id) ? d : null;
}

// An institute deck the staff member / teacher may manage, else null.
function deckForManager(user, deckId) {
  const d = db.prepare("SELECT * FROM study_decks WHERE id = ?").get(deckId);
  if (!d || d.owner_student_id || !lmsAccess.canManageCourse(user, d.course_id)) return null;
  return d;
}

module.exports = { studentCourseIds, deckForStudent, deckForManager, canManageCourse: lmsAccess.canManageCourse, managedCourseIds: lmsAccess.managedCourseIds, isManagerRole: lmsAccess.isManagerRole };
