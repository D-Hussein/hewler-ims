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

// ---------- student side ----------
//
// A student may see a course's content only through an ACTIVE enrolment:
//   * the student row is not archived and is active;
//   * they are in a non-archived class of the course, have reached their enrolment date
//     and have not withdrawn before today;
//   * the class is not closed — unless the course keeps access after closure;
//   * the course itself is not archived and its curriculum is published.
// Everything is evaluated on the server for every request; nothing here trusts the
// browser beyond the authenticated identity in the JWT.

const { todayISO } = require("./clock");

function activeEnrolment(studentId, courseId) {
  const student = db.prepare("SELECT id, status, archived_at FROM students WHERE id = ?").get(studentId);
  if (!student || student.archived_at || student.status !== "active") return null;
  const course = db.prepare("SELECT * FROM courses WHERE id = ?").get(courseId);
  if (!course || course.archived_at || course.content_status !== "published") return null;
  const today = todayISO();
  const rows = db
    .prepare(
      `SELECT cl.id, cl.status FROM class_students cs JOIN classes cl ON cl.id = cs.class_id
       WHERE cs.student_id = ? AND cl.course_id = ? AND cl.archived_at IS NULL
         AND substr(cs.enrolled_at, 1, 10) <= ?
         AND (cs.withdrawn_at IS NULL OR substr(cs.withdrawn_at, 1, 10) >= ?)`
    )
    .all(studentId, courseId, today, today)
    .filter((r) => r.status !== "closed" || course.access_after_close);
  return rows.length ? { course, classIds: rows.map((r) => r.id) } : null;
}

// Ids of the courses a student can currently open.
function enrolledCourseIds(studentId) {
  const ids = db
    .prepare(
      `SELECT DISTINCT cl.course_id AS id FROM class_students cs JOIN classes cl ON cl.id = cs.class_id
       WHERE cs.student_id = ? AND cl.course_id IS NOT NULL`
    )
    .all(studentId)
    .map((r) => r.id);
  return ids.filter((id) => activeEnrolment(studentId, id));
}

// Hook for module prerequisites (a quiz that must be passed). Replaced in phase 7 by the
// quiz engine; until a quiz can be attached nothing calls it with a real id.
let quizPassed = () => false;
function setQuizPassedResolver(fn) { quizPassed = fn; }

// The whole published outline of a course for one student, in course order, with each
// lesson's state: "open" or "locked" (+ reason and, when known, unlockAt).
// Drafts and archived content are absent entirely. Returns null without enrolment.
function studentOutline(studentId, courseId, now = new Date()) {
  const enr = activeEnrolment(studentId, courseId);
  if (!enr) return null;
  const nowIso = now.toISOString();
  const modules = db
    .prepare("SELECT * FROM course_modules WHERE course_id = ? AND status = 'published' AND archived_at IS NULL ORDER BY position, id")
    .all(courseId);
  const lessonStmt = db.prepare("SELECT * FROM lessons WHERE module_id = ? AND status = 'published' AND archived_at IS NULL ORDER BY position, id");
  const done = new Set(
    db.prepare("SELECT lesson_id FROM lesson_progress WHERE student_id = ? AND completed_at IS NOT NULL").all(studentId).map((r) => r.lesson_id)
  );
  let previous = null; // previous lesson in course order
  const out = modules.map((m) => {
    let moduleLock = null;
    if (m.release_at && m.release_at > nowIso) moduleLock = { reason: "تفتح هذه الوحدة لاحقًا", unlockAt: m.release_at };
    else if (m.prerequisite_quiz_id && !quizPassed(studentId, m.prerequisite_quiz_id)) {
      moduleLock = { reason: "اجتز اختبار الوحدة السابقة لفتح هذه الوحدة", quizId: m.prerequisite_quiz_id };
    }
    const lessons = lessonStmt.all(m.id).map((l) => {
      let lock = moduleLock;
      if (!lock) {
        if (l.release_mode === "manual" && !l.manually_unlocked) lock = { reason: "سيفتح المعلم هذا الدرس قريبًا" };
        else if (l.release_mode === "scheduled" && (!l.available_at || l.available_at > nowIso)) lock = { reason: "يفتح هذا الدرس في موعد محدد", unlockAt: l.available_at };
        else if (l.release_mode === "after_previous" && previous && !done.has(previous.id)) lock = { reason: `أكمل درس "${previous.title}" أولًا`, requiresLessonId: previous.id };
      }
      previous = l;
      return { lesson: l, state: lock ? "locked" : "open", lock, completed: done.has(l.id) };
    });
    return { module: m, locked: !!moduleLock, lock: moduleLock, lessons };
  });
  return { course: enr.course, classIds: enr.classIds, modules: out };
}

// Decides access to one lesson. Returns { status: 404 } when the student must not even
// learn that the lesson exists (not enrolled, draft, archived, other course), { status:
// 403, lock } when it exists in their course but is locked, or { status: 200, entry }.
function studentLessonAccess(studentId, lessonId) {
  const courseId = courseOfLesson(lessonId);
  if (!courseId) return { status: 404 };
  const outline = studentOutline(studentId, courseId);
  if (!outline) return { status: 404 };
  for (const m of outline.modules) {
    const i = m.lessons.findIndex((x) => x.lesson.id === Number(lessonId));
    if (i === -1) continue;
    const entry = m.lessons[i];
    if (entry.state !== "open") return { status: 403, lock: entry.lock, outline };
    return { status: 200, entry, module: m.module, outline };
  }
  return { status: 404 };
}

module.exports = {
  activeEnrolment,
  enrolledCourseIds,
  studentOutline,
  studentLessonAccess,
  setQuizPassedResolver,
  isManagerRole,
  managedCourseIds,
  canManageCourse,
  courseOfModule,
  courseOfLesson,
  courseOfAttachment,
};
