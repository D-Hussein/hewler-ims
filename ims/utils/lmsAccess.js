// LMS authorization helpers — the single place that decides who may manage or view
// online course content. Every LMS route goes through these; never re-implement the
// checks inline.
//
// Teachers are assigned to CLASSES (class_teachers), not courses, while the curriculum
// belongs to the COURSE. A teacher may therefore manage a course's curriculum when they
// teach at least one non-archived class of that course.

const { db } = require("../db/db");

const MANAGER_ROLES = ["admin", "staff"];

function isManagerRole(user) {
  return !!user && MANAGER_ROLES.includes(user.role);
}

// Courses this user may manage content for. Returns null for "every course".
function managedCourseIds(user) {
  if (isManagerRole(user)) return null;
  if (!user || user.role !== "teacher" || !user.linkedTeacherId) return [];
  return db
    .prepare(
      `SELECT DISTINCT cl.course_id AS id FROM class_teachers ct
       JOIN classes cl ON cl.id = ct.class_id
       WHERE ct.teacher_id = ? AND cl.archived_at IS NULL AND cl.course_id IS NOT NULL`
    )
    .all(user.linkedTeacherId)
    .map((r) => r.id);
}

function canManageCourse(user, courseId) {
  const id = Number(courseId);
  if (!Number.isInteger(id) || id <= 0) return false;
  const course = db.prepare("SELECT id, archived_at FROM courses WHERE id = ?").get(id);
  if (!course || course.archived_at) return false;
  const ids = managedCourseIds(user);
  return ids === null || ids.includes(id);
}

// Resolve the course a piece of content belongs to (null when it does not exist).
function courseOfModule(moduleId) {
  const r = db.prepare("SELECT course_id FROM course_modules WHERE id = ?").get(moduleId);
  return r ? r.course_id : null;
}
function courseOfLesson(lessonId) {
  const r = db
    .prepare("SELECT m.course_id FROM lessons l JOIN course_modules m ON m.id = l.module_id WHERE l.id = ?")
    .get(lessonId);
  return r ? r.course_id : null;
}
function courseOfAttachment(attachmentId) {
  const r = db
    .prepare(
      `SELECT m.course_id FROM lesson_attachments a
       JOIN lessons l ON l.id = a.lesson_id JOIN course_modules m ON m.id = l.module_id
       WHERE a.id = ?`
    )
    .get(attachmentId);
  return r ? r.course_id : null;
}

module.exports = {
  isManagerRole,
  managedCourseIds,
  canManageCourse,
  courseOfModule,
  courseOfLesson,
  courseOfAttachment,
};
