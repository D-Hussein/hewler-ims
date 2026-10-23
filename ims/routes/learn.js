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
const progress = require("../utils/lmsProgress");
const quizEngine = require("../utils/quiz");
const discussions = require("../utils/discussions");
const live = require("../utils/live");
const { notify, teacherUsersForStudentCourse } = require("../utils/notify");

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

router.get("/courses", (req, res) => {
  const sid = req.user.linkedStudentId;
  const list = access.enrolledCourseIds(sid).map((id) => {
    const o = access.studentOutline(sid, id);
    return { id, name: o.course.name, description: o.course.description, delivery_mode: o.course.delivery_mode, ...progress.studentCourseProgress(sid, id) };
  });
  res.json(list);
});

function publishedQuizzes(courseId) {
  return db.prepare("SELECT * FROM quizzes WHERE course_id = ? AND status = 'published' AND archived_at IS NULL ORDER BY id").all(courseId);
}

router.get("/courses/:courseId", (req, res) => {
  const sid = req.user.linkedStudentId;
  const o = access.studentOutline(sid, Number(req.params.courseId));
  if (!o) return res.status(404).json({ error: "الكورس غير موجود أو غير متاح لك" });
  const quizzes = publishedQuizzes(o.course.id).map((q) => quizEngine.studentQuizSummary(sid, q));
  const quizzesOf = (moduleId, locked) => quizzes.filter((q) => q.moduleId === moduleId).map((q) => ({ ...q, locked }));
  res.json({
    id: o.course.id, name: o.course.name, description: o.course.description, delivery_mode: o.course.delivery_mode,
    ...progress.studentCourseProgress(req.user.linkedStudentId, o.course.id),
    modules: o.modules.map((m) => ({
      id: m.module.id, title: m.module.title, description: m.module.description, locked: m.locked, lock: lockView(m.lock),
      lessons: m.lessons.map((x) => ({
        id: x.lesson.id, title: x.lesson.title, durationMinutes: x.lesson.duration_minutes,
        state: x.state, lock: lockView(x.lock), completed: x.completed,
      })),
      quizzes: quizzesOf(m.module.id, m.locked),
    })),
    quizzes: quizzesOf(null, false),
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

// ---------- quizzes ----------

function quizGate(req, res) {
  const r = quizEngine.studentQuizAccess(req.user.linkedStudentId, req.params.quizId);
  if (r.status === 404) { res.status(404).json({ error: "الاختبار غير موجود أو غير متاح لك" }); return null; }
  if (r.status === 403) { res.status(403).json({ error: "هذا الاختبار مقفل حاليًا", lock: lockView(r.lock) }); return null; }
  return r.quiz;
}

router.get("/quizzes/:quizId", (req, res) => {
  const quiz = quizGate(req, res);
  if (!quiz) return;
  const sid = req.user.linkedStudentId;
  const attempts = db.prepare("SELECT * FROM quiz_attempts WHERE student_id = ? AND quiz_id = ? ORDER BY attempt_no").all(sid, quiz.id)
    .map((a) => quizEngine.finaliseIfExpired(a, quiz))
    .map((a) => ({ id: a.id, attemptNo: a.attempt_no, status: a.status, submittedAt: a.submitted_at, percent: a.status === "graded" ? a.percent : null, passed: a.status === "graded" ? !!a.passed : null }));
  res.json({ ...quizEngine.studentQuizSummary(sid, quiz), courseId: quiz.course_id, showAnswers: quiz.show_answers, attempts });
});

router.post("/quizzes/:quizId/start", (req, res) => {
  const quiz = quizGate(req, res);
  if (!quiz) return;
  const r = quizEngine.startAttempt(req.user.linkedStudentId, quiz);
  if (!r.ok) return res.status(r.status).json({ error: r.error });
  res.json({ resumed: r.resumed, attempt: quizEngine.attemptForStudent(r.attempt, quiz) });
});

// An attempt is reachable only by the student who owns it; its quiz must still be
// available to them (enrolment and module lock are re-checked).
function loadOwnAttempt(req, res) {
  const a = db.prepare("SELECT * FROM quiz_attempts WHERE id = ?").get(req.params.attemptId);
  if (!a || a.student_id !== req.user.linkedStudentId) { res.status(404).json({ error: "المحاولة غير موجودة" }); return null; }
  const r = quizEngine.studentQuizAccess(a.student_id, a.quiz_id);
  if (r.status !== 200) { res.status(404).json({ error: "المحاولة غير موجودة" }); return null; }
  return { attempt: quizEngine.finaliseIfExpired(a, r.quiz), quiz: r.quiz };
}

router.get("/attempts/:attemptId", (req, res) => {
  const r = loadOwnAttempt(req, res);
  if (!r) return;
  res.json(quizEngine.attemptForStudent(r.attempt, r.quiz));
});

// Autosave while answering (e.g. after every change), so a dropped connection loses
// nothing that was already sent.
router.put("/attempts/:attemptId/answers", (req, res) => {
  const r = loadOwnAttempt(req, res);
  if (!r) return;
  const out = quizEngine.saveAnswers(r.attempt, (req.body || {}).answers);
  if (!out.ok) return res.status(out.status).json({ error: out.error });
  res.json({ ok: true });
});

router.post("/attempts/:attemptId/submit", (req, res) => {
  const r = loadOwnAttempt(req, res);
  if (!r) return;
  if (r.attempt.status !== "in_progress") {
    return res.json({ alreadySubmitted: true, attempt: quizEngine.attemptResult(r.attempt, r.quiz) });
  }
  const answers = (req.body || {}).answers;
  if (answers) {
    const out = quizEngine.saveAnswers(r.attempt, answers);
    if (!out.ok) return res.status(out.status).json({ error: out.error });
  }
  const done = quizEngine.finalise(r.attempt, r.quiz);
  res.json({ alreadySubmitted: false, attempt: quizEngine.attemptResult(done, r.quiz) });
});

// ---------- lesson discussions ----------

function viewerOf(req) {
  return { userId: req.user.id, role: "student", name: req.user.name, studentId: req.user.linkedStudentId, manager: false };
}
// Discussion follows lesson access exactly: no access to the lesson → no discussion.
function openLesson(req, res, lessonId) {
  const r = access.studentLessonAccess(req.user.linkedStudentId, lessonId);
  if (r.status !== 200) { res.status(r.status === 403 ? 403 : 404).json(r.status === 403 ? { error: "هذا الدرس مقفل حاليًا" } : NOT_FOUND); return null; }
  return r;
}

router.get("/lessons/:lessonId/posts", (req, res) => {
  if (!openLesson(req, res, req.params.lessonId)) return;
  res.json(discussions.listThreads(Number(req.params.lessonId), viewerOf(req)));
});

router.post("/lessons/:lessonId/posts", (req, res) => {
  const r = openLesson(req, res, req.params.lessonId);
  if (!r) return;
  const b = req.body || {};
  const out = discussions.createPost({
    lessonId: r.entry.lesson.id, author: viewerOf(req), kind: b.kind, visibility: b.visibility, body: b.body, parentId: b.parentId,
  });
  if (!out.ok) return res.status(out.status).json({ error: out.error });
  const lesson = r.entry.lesson;
  const link = `#/lesson/${lesson.id}`;
  // New question → the student's own teachers. Reply → the thread's author (if someone
  // else), and the student's teachers when the author follows up on their own question.
  if (!out.parent && b.kind === "question") {
    notify(teacherUsersForStudentCourse(req.user.linkedStudentId, r.outline.course.id), { type: "question.new", title: `سؤال جديد في "${lesson.title}"`, body: `${req.user.name}: ${String(b.body).slice(0, 120)}`, link: `#/curriculum/${r.outline.course.id}` });
  } else if (out.parent) {
    if (out.parent.author_user_id && out.parent.author_user_id !== req.user.id) {
      notify([out.parent.author_user_id], { type: "post.reply", title: `رد جديد في "${lesson.title}"`, body: `${req.user.name}: ${String(b.body).slice(0, 120)}`, link: out.parent.author_role === "student" ? link : `#/curriculum/${r.outline.course.id}` });
    } else if (out.parent.kind === "question") {
      notify(teacherUsersForStudentCourse(req.user.linkedStudentId, r.outline.course.id), { type: "question.followup", title: `متابعة على سؤال في "${lesson.title}"`, body: String(b.body).slice(0, 120), link: `#/curriculum/${r.outline.course.id}` });
    }
  }
  res.json({ id: out.id });
});

function ownVisiblePost(req, res) {
  const p = db.prepare("SELECT * FROM lesson_posts WHERE id = ?").get(req.params.postId);
  if (!p || !openLesson(req, res, p.lesson_id)) { if (!res.headersSent) res.status(404).json({ error: "المشاركة غير موجودة" }); return null; }
  const thread = p.parent_id ? db.prepare("SELECT * FROM lesson_posts WHERE id = ?").get(p.parent_id) : p;
  if (!discussions.canSeeThread(thread, viewerOf(req))) { res.status(404).json({ error: "المشاركة غير موجودة" }); return null; }
  if (p.author_user_id !== req.user.id) { res.status(403).json({ error: "يمكنك تعديل مشاركاتك فقط" }); return null; }
  return p;
}

router.put("/posts/:postId", (req, res) => {
  const p = ownVisiblePost(req, res);
  if (!p) return;
  const out = discussions.editPost(p, viewerOf(req), (req.body || {}).body);
  if (!out.ok) return res.status(out.status).json({ error: out.error });
  res.json({ ok: true });
});

router.delete("/posts/:postId", (req, res) => {
  const p = ownVisiblePost(req, res);
  if (!p) return;
  discussions.softDelete(p, req.user.id);
  res.json({ ok: true });
});

// The author of a question may mark it resolved (or reopen it).
router.post("/posts/:postId/resolve", (req, res) => {
  const p = ownVisiblePost(req, res);
  if (!p) return;
  if (p.kind !== "question") return res.status(400).json({ error: "هذه ليست مشاركة سؤال" });
  const resolved = (req.body || {}).resolved !== false;
  db.prepare("UPDATE lesson_posts SET status = ?, updated_at = ? WHERE id = ?").run(resolved ? "resolved" : "open", nowInstant(), p.id);
  res.json({ ok: true });
});

// ---------- live lessons ----------

router.get("/live", (req, res) => {
  res.json(live.sessionsForStudent(req.user.linkedStudentId));
});

// Returns the meeting link only to an eligible student inside the join window, and
// notes the first/last time they opened it (evidence for the teacher, not attendance).
router.post("/live/:id/join", (req, res) => {
  const sid = req.user.linkedStudentId;
  const s = db.prepare("SELECT * FROM live_sessions WHERE id = ? AND published = 1").get(req.params.id);
  if (!s || !live.isEligible(sid, s)) return res.status(404).json({ error: "الدرس المباشر غير موجود" });
  const state = live.joinState(s);
  if (state !== "open") {
    const msg = { cancelled: "أُلغي هذا الدرس", not_yet: "لم يُفتح رابط الدرس بعد", ended: "انتهى هذا الدرس", no_link: "لم يُضف رابط الاجتماع بعد" }[state];
    return res.status(409).json({ error: msg, joinState: state });
  }
  const now = nowInstant();
  db.prepare(
    `INSERT INTO live_join_log (session_id, student_id, first_join_at, last_join_at) VALUES (?,?,?,?)
     ON CONFLICT(session_id, student_id) DO UPDATE SET last_join_at = excluded.last_join_at`
  ).run(s.id, sid, now, now);
  res.json({ meetUrl: s.meet_url });
});

module.exports = router;
