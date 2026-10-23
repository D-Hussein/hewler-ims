// Progress calculations (LMS phase 6). Read-only: progress rows are written only by the
// learner API (routes/learn.js) from the logged-in student's identity.
//
// Definitions (documented in docs/ONLINE_LEARNING_IMPLEMENTATION_PLAN.md):
//   * a lesson is STARTED when the student first opens it, COMPLETED only when the student
//     explicitly confirms it ("أنهيت هذا الدرس") while the lesson is open to them —
//     merely viewing a page never completes it, and no watch time sent by the browser is
//     trusted;
//   * the denominator is the course's currently published, non-archived lessons in
//     published, non-archived modules — archiving a lesson removes it from the
//     percentage but keeps the student's row;
//   * a module is complete when all its counted lessons are complete;
//   * a course is complete when every counted lesson is complete AND every required quiz
//     is passed (quiz requirement plugged in by phase 7 via setCourseRequirements).

const { db } = require("../db/db");

let extraRequirements = () => ({ total: 0, met: 0 });
function setCourseRequirements(fn) { extraRequirements = fn; }

function countedLessons(courseId) {
  return db
    .prepare(
      `SELECT l.id, l.module_id FROM lessons l JOIN course_modules m ON m.id = l.module_id
       WHERE m.course_id = ? AND m.status = 'published' AND m.archived_at IS NULL
         AND l.status = 'published' AND l.archived_at IS NULL`
    )
    .all(courseId);
}

function summarise(lessons, rows, req) {
  const byLesson = new Map(rows.map((r) => [r.lesson_id, r]));
  const modules = new Map();
  let completed = 0;
  let started = 0;
  let last = null;
  let lastCompletion = null;
  for (const l of lessons) {
    const r = byLesson.get(l.id);
    if (!modules.has(l.module_id)) modules.set(l.module_id, { total: 0, done: 0 });
    const m = modules.get(l.module_id);
    m.total++;
    if (r) {
      if (r.started_at) started++;
      if (r.completed_at) {
        completed++; m.done++;
        if (!lastCompletion || r.completed_at > lastCompletion) lastCompletion = r.completed_at;
      }
      if (r.last_activity_at && (!last || r.last_activity_at > last)) last = r.last_activity_at;
    }
  }
  const total = lessons.length;
  const modulesCompleted = [...modules.values()].filter((m) => m.total > 0 && m.done === m.total).length;
  const isComplete = total > 0 && completed === total && req.met >= req.total;
  return {
    totalLessons: total,
    completedLessons: completed,
    startedLessons: started,
    percent: total ? Math.round((completed / total) * 100) : 0,
    totalModules: modules.size,
    completedModules: modulesCompleted,
    requirements: req,
    lastActivityAt: last,
    courseCompleted: isComplete,
    completedAt: isComplete ? lastCompletion : null,
  };
}

function studentCourseProgress(studentId, courseId) {
  const lessons = countedLessons(courseId);
  const rows = lessons.length
    ? db.prepare(`SELECT * FROM lesson_progress WHERE student_id = ? AND lesson_id IN (${lessons.map(() => "?").join(",")})`)
      .all(studentId, ...lessons.map((l) => l.id))
    : [];
  return summarise(lessons, rows, extraRequirements(studentId, courseId));
}

// Students of a course for a report. For a teacher only the students of the classes they
// teach; for admin/staff everyone enrolled in any non-archived class of the course.
function courseStudents(courseId, teacherId) {
  return db
    .prepare(
      `SELECT s.id, s.name, s.status, MIN(cs.enrolled_at) as enrolled_at,
              GROUP_CONCAT(DISTINCT cl.name) as class_names,
              MAX(CASE WHEN cs.withdrawn_at IS NULL THEN 0 ELSE 1 END) as any_withdrawn,
              MIN(CASE WHEN cs.withdrawn_at IS NULL THEN 0 ELSE 1 END) as all_withdrawn
       FROM class_students cs
       JOIN classes cl ON cl.id = cs.class_id
       JOIN students s ON s.id = cs.student_id
       WHERE cl.course_id = ? AND cl.archived_at IS NULL AND s.archived_at IS NULL
         ${teacherId ? "AND cl.id IN (SELECT class_id FROM class_teachers WHERE teacher_id = ?)" : ""}
       GROUP BY s.id ORDER BY s.name COLLATE NOCASE`
    )
    .all(...(teacherId ? [courseId, teacherId] : [courseId]));
}

function courseReport(courseId, teacherId) {
  const lessons = countedLessons(courseId);
  const students = courseStudents(courseId, teacherId);
  const ids = lessons.map((l) => l.id);
  const rowsFor = ids.length
    ? db.prepare(`SELECT * FROM lesson_progress WHERE student_id = ? AND lesson_id IN (${ids.map(() => "?").join(",")})`)
    : null;
  const perLesson = new Map(ids.map((id) => [id, { started: 0, completed: 0 }]));
  const rows = students.map((s) => {
    const prog = rowsFor ? rowsFor.all(s.id, ...ids) : [];
    prog.forEach((r) => {
      const pl = perLesson.get(r.lesson_id);
      if (r.started_at) pl.started++;
      if (r.completed_at) pl.completed++;
    });
    return {
      studentId: s.id, name: s.name, classNames: s.class_names, withdrawn: !!s.all_withdrawn,
      ...summarise(lessons, prog, extraRequirements(s.id, courseId)),
    };
  });
  const lessonMeta = ids.length
    ? db.prepare(
      `SELECT l.id, l.title, m.title as module_title FROM lessons l JOIN course_modules m ON m.id = l.module_id
       WHERE l.id IN (${ids.map(() => "?").join(",")}) ORDER BY m.position, m.id, l.position, l.id`
    ).all(...ids)
    : [];
  const active = rows.filter((r) => !r.withdrawn);
  return {
    students: rows,
    lessons: lessonMeta.map((l) => ({ id: l.id, title: l.title, moduleTitle: l.module_title, ...perLesson.get(l.id) })),
    summary: {
      students: active.length,
      averagePercent: active.length ? Math.round(active.reduce((s, r) => s + r.percent, 0) / active.length) : 0,
      completedCourse: active.filter((r) => r.courseCompleted).length,
      totalLessons: lessons.length,
    },
  };
}

module.exports = { setCourseRequirements, countedLessons, studentCourseProgress, courseReport };
