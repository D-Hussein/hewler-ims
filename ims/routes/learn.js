// Student learning API (LMS phase 5): the only way a student reaches course content.
//
// Every endpoint resolves the student from the JWT (never from the request) and runs
// the access engine in utils/lmsAccess.js on every request. A lesson the student may not
// know about (other course, draft, archived, no active enrolment) answers 404; a lesson
// in their course that is still locked answers 403 with the reason — and in neither case
// is any content, video or attachment of that lesson returned.

const express = require("express");
const { db } = require("../db/db");
const requireAuth = require("../middleware/auth");
const { requireRole } = requireAuth;
const access = require("../utils/lmsAccess");
const video = require("../utils/video");
const attachments = require("../utils/attachments");
const { nowInstant } = require("../utils/clock");

const router = express.Router();
router.use(requireAuth, requireRole("student"));
router.use((req, res, next) => {
  if (!req.user.linkedStudentId) return res.status(400).json({ error: "هذا الحساب غير مرتبط بسجل طالب" });
  next();
});

const NOT_FOUND = { error: "الدرس غير موجود أو غير متاح لك" };

function lockView(lock) {
  if (!lock) return null;
  return { reason: lock.reason, unlockAt: lock.unlockAt || null, requiresLessonId: lock.requiresLessonId || null, quizId: lock.quizId || null };
}

function outlineSummary(outline) {
  const all = outline.modules.flatMap((m) => m.lessons);
  const completed = all.filter((x) => x.completed).length;
  return { totalLessons: all.length, completedLessons: completed, percent: all.length ? Math.round((completed / all.length) * 100) : 0 };
}

router.get("/courses", (req, res) => {
  const sid = req.user.linkedStudentId;
  const list = access.enrolledCourseIds(sid).map((id) => {
    const o = access.studentOutline(sid, id);
    return { id, name: o.course.name, description: o.course.description, delivery_mode: o.course.delivery_mode, ...outlineSummary(o) };
  });
  res.json(list);
});

router.get("/courses/:courseId", (req, res) => {
  const o = access.studentOutline(req.user.linkedStudentId, Number(req.params.courseId));
  if (!o) return res.status(404).json({ error: "الكورس غير موجود أو غير متاح لك" });
  res.json({
    id: o.course.id, name: o.course.name, description: o.course.description, delivery_mode: o.course.delivery_mode,
    ...outlineSummary(o),
    modules: o.modules.map((m) => ({
      id: m.module.id, title: m.module.title, description: m.module.description, locked: m.locked, lock: lockView(m.lock),
      lessons: m.lessons.map((x) => ({
        id: x.lesson.id, title: x.lesson.title, durationMinutes: x.lesson.duration_minutes,
        state: x.state, lock: lockView(x.lock), completed: x.completed,
      })),
    })),
  });
});

function studentAttachmentView(a) {
  return { id: a.id, kind: a.kind, title: a.title, originalName: a.original_name, mime: a.mime, sizeBytes: a.size_bytes, url: a.kind === "link" ? a.url : null };
}

router.get("/lessons/:lessonId", (req, res) => {
  const sid = req.user.linkedStudentId;
  const r = access.studentLessonAccess(sid, req.params.lessonId);
  if (r.status === 404) return res.status(404).json(NOT_FOUND);
  if (r.status === 403) return res.status(403).json({ error: "هذا الدرس مقفل حاليًا", lock: lockView(r.lock) });
  const l = r.entry.lesson;

  // Only a finished ("ready") video is ever handed to a student; for a signed provider
  // the URL is freshly signed on this request and expires on its own.
  let videoInfo = null;
  if (l.video_asset_id) {
    const a = db.prepare("SELECT * FROM video_assets WHERE id = ?").get(l.video_asset_id);
    const provider = a && video.get(a.provider);
    if (a && a.status === "ready" && provider && provider.configured()) videoInfo = { status: "ready", ...provider.playback(a) };
    else if (a) videoInfo = { status: "unavailable" };
  }
  const files = db
    .prepare("SELECT * FROM lesson_attachments WHERE lesson_id = ? AND archived_at IS NULL ORDER BY id")
    .all(l.id)
    .map(studentAttachmentView);

  // Opening a lesson records that it was started (never that it was completed).
  const now = nowInstant();
  db.prepare(
    `INSERT INTO lesson_progress (student_id, lesson_id, started_at, last_activity_at) VALUES (?,?,?,?)
     ON CONFLICT(student_id, lesson_id) DO UPDATE SET last_activity_at = excluded.last_activity_at`
  ).run(sid, l.id, now, now);

  const seq = r.outline.modules.flatMap((m) => m.lessons);
  const i = seq.findIndex((x) => x.lesson.id === l.id);
  const neighbour = (x) => (x ? { id: x.lesson.id, title: x.lesson.title, state: x.state } : null);
  res.json({
    id: l.id, title: l.title, description: l.description, durationMinutes: l.duration_minutes,
    module: { id: r.module.id, title: r.module.title },
    course: { id: r.outline.course.id, name: r.outline.course.name },
    completed: r.entry.completed,
    video: videoInfo,
    attachments: files,
    previous: neighbour(seq[i - 1]),
    next: neighbour(seq[i + 1]),
  });
});

router.get("/attachments/:id/download", (req, res) => {
  const a = db.prepare("SELECT * FROM lesson_attachments WHERE id = ? AND archived_at IS NULL").get(req.params.id);
  if (!a || a.kind !== "file") return res.status(404).json({ error: "الملف غير موجود" });
  const r = access.studentLessonAccess(req.user.linkedStudentId, a.lesson_id);
  if (r.status !== 200) return res.status(404).json({ error: "الملف غير موجود" });
  attachments.sendAttachment(res, a);
});

// Explicit completion by the student. Idempotent: completing twice keeps the first
// completion time and never double-counts. Only an OPEN lesson can be completed.
router.post("/lessons/:lessonId/complete", (req, res) => {
  const sid = req.user.linkedStudentId;
  const r = access.studentLessonAccess(sid, req.params.lessonId);
  if (r.status === 404) return res.status(404).json(NOT_FOUND);
  if (r.status === 403) return res.status(403).json({ error: "لا يمكن إكمال درس مقفل", lock: lockView(r.lock) });
  const now = nowInstant();
  db.prepare(
    `INSERT INTO lesson_progress (student_id, lesson_id, started_at, completed_at, last_activity_at) VALUES (?,?,?,?,?)
     ON CONFLICT(student_id, lesson_id) DO UPDATE SET
       completed_at = COALESCE(lesson_progress.completed_at, excluded.completed_at),
       started_at = COALESCE(lesson_progress.started_at, excluded.started_at),
       last_activity_at = excluded.last_activity_at`
  ).run(sid, r.entry.lesson.id, now, now, now);
  res.json({ ok: true, completed: true });
});

module.exports = router;
