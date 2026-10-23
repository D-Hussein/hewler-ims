// In-app notifications (LMS phase 8). Nothing is sent outside the platform: there is no
// e-mail/SMS/WhatsApp integration, so a notification is a row the user sees under 🔔.
// Writing one must never break the action that triggered it.

const { db } = require("../db/db");
const { nowInstant } = require("./clock");

// The login account of a student / of teachers, if they have one.
function userOfStudent(studentId) {
  const r = db.prepare("SELECT id FROM users WHERE linked_student_id = ? AND role = 'student'").get(studentId);
  return r ? r.id : null;
}
function usersOfTeachers(teacherIds) {
  if (!teacherIds.length) return [];
  return db
    .prepare(`SELECT id FROM users WHERE role = 'teacher' AND linked_teacher_id IN (${teacherIds.map(() => "?").join(",")})`)
    .all(...teacherIds)
    .map((r) => r.id);
}
// Teachers of the classes through which a student takes a course.
function teacherUsersForStudentCourse(studentId, courseId) {
  const ids = db
    .prepare(
      `SELECT DISTINCT ct.teacher_id FROM class_students cs JOIN classes cl ON cl.id = cs.class_id
       JOIN class_teachers ct ON ct.class_id = cl.id WHERE cs.student_id = ? AND cl.course_id = ? AND cl.archived_at IS NULL`
    )
    .all(studentId, courseId)
    .map((r) => r.teacher_id);
  return usersOfTeachers(ids);
}

function notify(userIds, { type, title, body, link }) {
  try {
    const ids = [...new Set(userIds.filter(Boolean))];
    if (!ids.length) return 0;
    const stmt = db.prepare("INSERT INTO notifications (user_id, type, title, body, link, created_at) VALUES (?,?,?,?,?,?)");
    const now = nowInstant();
    db.transaction(() => ids.forEach((id) => stmt.run(id, type, String(title).slice(0, 200), body ? String(body).slice(0, 300) : null, link || null, now)))();
    return ids.length;
  } catch (e) {
    console.error("[notify] تعذّر إنشاء الإشعار:", e.message);
    return 0;
  }
}

module.exports = { notify, userOfStudent, usersOfTeachers, teacherUsersForStudentCourse };
