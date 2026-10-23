// Quiz management and grading (LMS phase 7) for admin/staff (any course) and teachers
// (courses of their own classes; attempts only of students in their own classes).

const express = require("express");
const { db } = require("../db/db");
const audit = require("../utils/audit");
const { nowInstant } = require("../utils/clock");
const access = require("../utils/lmsAccess");
const quizEngine = require("../utils/quiz");
const { notify, userOfStudent } = require("../utils/notify");

const router = express.Router();
const NOT_FOUND = { error: "الاختبار غير موجود" };

function loadQuiz(req, res, id) {
  const q = db.prepare("SELECT * FROM quizzes WHERE id = ?").get(id);
  if (!q || !access.canManageCourse(req.user, q.course_id)) { res.status(404).json(NOT_FOUND); return null; }
  return q;
}
function loadQuestion(req, res) {
  const qq = db.prepare("SELECT * FROM quiz_questions WHERE id = ?").get(req.params.questionId);
  if (!qq) { res.status(404).json({ error: "السؤال غير موجود" }); return null; }
  const quiz = loadQuiz(req, res, qq.quiz_id);
  return quiz ? { quiz, question: qq } : null;
}
// Teachers may only see/grade attempts of students in the classes they teach.
function visibleStudent(req, courseId, studentId) {
  if (access.isManagerRole(req.user)) return true;
  return !!db
    .prepare(
      `SELECT 1 FROM class_students cs JOIN classes cl ON cl.id = cs.class_id
       JOIN class_teachers ct ON ct.class_id = cl.id
       WHERE cs.student_id = ? AND cl.course_id = ? AND ct.teacher_id = ?`
    )
    .get(studentId, courseId, req.user.linkedTeacherId);
}
function moduleOk(courseId, moduleId) {
  if (moduleId === null || moduleId === undefined || moduleId === "") return { ok: true, value: null };
  const m = db.prepare("SELECT * FROM course_modules WHERE id = ?").get(moduleId);
  if (!m || m.course_id !== courseId || m.archived_at) return { ok: false, error: "الوحدة غير صالحة لهذا الكورس" };
  return { ok: true, value: m.id };
}
function questionView(q, answered) {
  return {
    id: q.id, type: q.type, prompt: q.prompt, points: q.points, position: q.position,
    options: q.options_json ? JSON.parse(q.options_json) : null,
    correct: q.correct_json === null ? null : JSON.parse(q.correct_json),
    archivedAt: q.archived_at, locked: !!answered,
  };
}
const hasAttempts = (quizId) => !!db.prepare("SELECT 1 FROM quiz_attempts WHERE quiz_id = ?").get(quizId);
const questionUsed = (qid) => !!db.prepare("SELECT 1 FROM quiz_answers WHERE question_id = ?").get(qid);

router.get("/", (req, res) => {
  const courseId = Number(req.query.courseId);
  if (!access.canManageCourse(req.user, courseId)) return res.status(404).json({ error: "الكورس غير موجود" });
  const rows = db
    .prepare(
      `SELECT q.*,
         (SELECT COUNT(*) FROM quiz_questions x WHERE x.quiz_id = q.id AND x.archived_at IS NULL) as questionCount,
         (SELECT COUNT(*) FROM quiz_attempts a WHERE a.quiz_id = q.id AND a.status != 'in_progress') as submittedCount,
         (SELECT COUNT(*) FROM quiz_attempts a WHERE a.quiz_id = q.id AND a.status = 'submitted') as awaitingGrading
       FROM quizzes q WHERE q.course_id = ? ${req.query.includeArchived === "1" ? "" : "AND q.archived_at IS NULL"} ORDER BY q.id`
    )
    .all(courseId);
  res.json(rows);
});

router.post("/", (req, res) => {
  const b = req.body || {};
  const courseId = Number(b.courseId);
  if (!access.canManageCourse(req.user, courseId)) return res.status(404).json({ error: "الكورس غير موجود" });
  const m = moduleOk(courseId, b.moduleId);
  if (!m.ok) return res.status(400).json({ error: m.error });
  const p = quizEngine.parseQuiz(b, null);
  if (!p.ok) return res.status(400).json({ error: p.error });
  const x = p.values;
  const info = db
    .prepare(
      `INSERT INTO quizzes (course_id, module_id, title, description, pass_percent, max_attempts, time_limit_minutes, show_answers, required, status, created_by)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`
    )
    .run(courseId, m.value, x.title, x.description, x.passPercent, x.maxAttempts, x.timeLimitMinutes, x.showAnswers, x.required, x.status, req.user.id);
  res.json({ id: info.lastInsertRowid });
});

router.get("/:id", (req, res) => {
  const quiz = loadQuiz(req, res, req.params.id);
  if (!quiz) return;
  const questions = db.prepare("SELECT * FROM quiz_questions WHERE quiz_id = ? ORDER BY archived_at IS NOT NULL, position, id").all(quiz.id);
  res.json({ ...quiz, hasAttempts: hasAttempts(quiz.id), questions: questions.map((q) => questionView(q, questionUsed(q.id))) });
});

router.put("/:id", (req, res) => {
  const quiz = loadQuiz(req, res, req.params.id);
  if (!quiz) return;
  const b = req.body || {};
  const m = b.moduleId !== undefined ? moduleOk(quiz.course_id, b.moduleId) : { ok: true, value: quiz.module_id };
  if (!m.ok) return res.status(400).json({ error: m.error });
  const p = quizEngine.parseQuiz(b, quiz);
  if (!p.ok) return res.status(400).json({ error: p.error });
  const x = p.values;
  db.prepare(
    `UPDATE quizzes SET module_id=?, title=?, description=?, pass_percent=?, max_attempts=?, time_limit_minutes=?, show_answers=?, required=?, status=?, updated_at=? WHERE id=?`
  ).run(m.value, x.title, x.description, x.passPercent, x.maxAttempts, x.timeLimitMinutes, x.showAnswers, x.required, x.status, nowInstant(), quiz.id);
  if (quiz.pass_percent !== x.passPercent && hasAttempts(quiz.id)) {
    audit.record(req, { action: audit.ACTIONS.QUIZ_SETTINGS, entity: "quiz", entityId: quiz.id, summary: `تغيير نسبة نجاح اختبار عليه محاولات: "${quiz.title}"`, before: { passPercent: quiz.pass_percent }, after: { passPercent: x.passPercent } });
  }
  res.json({ ok: true });
});

router.post("/:id/archive", (req, res) => {
  const quiz = loadQuiz(req, res, req.params.id);
  if (!quiz) return;
  db.prepare("UPDATE quizzes SET archived_at = ?, updated_at = ? WHERE id = ?").run(nowInstant(), nowInstant(), quiz.id);
  // A module that required this quiz would otherwise stay locked forever.
  const freed = db.prepare("UPDATE course_modules SET prerequisite_quiz_id = NULL WHERE prerequisite_quiz_id = ?").run(quiz.id).changes;
  audit.record(req, { action: audit.ACTIONS.LMS_CONTENT_ARCHIVE, entity: "quiz", entityId: quiz.id, summary: `أرشفة الاختبار "${quiz.title}"${freed ? ` وإلغاء اشتراطه لفتح ${freed} وحدة` : ""}` });
  res.json({ ok: true, unlinkedModules: freed });
});

router.post("/:id/restore", (req, res) => {
  const quiz = loadQuiz(req, res, req.params.id);
  if (!quiz) return;
  db.prepare("UPDATE quizzes SET archived_at = NULL, updated_at = ? WHERE id = ?").run(nowInstant(), quiz.id);
  res.json({ ok: true });
});

// ---------- questions ----------

router.post("/:id/questions", (req, res) => {
  const quiz = loadQuiz(req, res, req.params.id);
  if (!quiz) return;
  const p = quizEngine.parseQuestion(req.body || {});
  if (!p.ok) return res.status(400).json({ error: p.error });
  const x = p.values;
  const next = db.prepare("SELECT COALESCE(MAX(position), 0) + 1 n FROM quiz_questions WHERE quiz_id = ?").get(quiz.id).n;
  const info = db
    .prepare("INSERT INTO quiz_questions (quiz_id, type, prompt, options_json, correct_json, points, position) VALUES (?,?,?,?,?,?,?)")
    .run(quiz.id, x.type, x.prompt, x.options ? JSON.stringify(x.options) : null, x.correct === null ? null : JSON.stringify(x.correct), x.points, next);
  res.json({ id: info.lastInsertRowid });
});

// A question that already appears in an attempt is frozen: changing it would silently
// change what past attempts meant. Archive it and add a new one instead.
router.put("/questions/:questionId", (req, res) => {
  const r = loadQuestion(req, res);
  if (!r) return;
  if (questionUsed(r.question.id)) return res.status(409).json({ error: "لا يمكن تعديل سؤال ظهر في محاولات سابقة — أرشفه وأضف سؤالًا جديدًا" });
  const p = quizEngine.parseQuestion({ type: r.question.type, ...(req.body || {}) });
  if (!p.ok) return res.status(400).json({ error: p.error });
  const x = p.values;
  db.prepare("UPDATE quiz_questions SET type=?, prompt=?, options_json=?, correct_json=?, points=? WHERE id=?")
    .run(x.type, x.prompt, x.options ? JSON.stringify(x.options) : null, x.correct === null ? null : JSON.stringify(x.correct), x.points, r.question.id);
  res.json({ ok: true });
});

router.post("/questions/:questionId/archive", (req, res) => {
  const r = loadQuestion(req, res);
  if (!r) return;
  db.prepare("UPDATE quiz_questions SET archived_at = ? WHERE id = ?").run(nowInstant(), r.question.id);
  res.json({ ok: true });
});
router.post("/questions/:questionId/restore", (req, res) => {
  const r = loadQuestion(req, res);
  if (!r) return;
  db.prepare("UPDATE quiz_questions SET archived_at = NULL WHERE id = ?").run(r.question.id);
  res.json({ ok: true });
});

router.post("/:id/questions/reorder", (req, res) => {
  const quiz = loadQuiz(req, res, req.params.id);
  if (!quiz) return;
  const order = (req.body || {}).order;
  const ids = db.prepare("SELECT id FROM quiz_questions WHERE quiz_id = ? AND archived_at IS NULL").all(quiz.id).map((x) => x.id);
  const sent = Array.isArray(order) ? order.map(Number) : [];
  if (sent.length !== ids.length || new Set(sent).size !== sent.length || !sent.every((x) => ids.includes(x))) {
    return res.status(400).json({ error: "الترتيب لا يطابق الأسئلة الحالية" });
  }
  const stmt = db.prepare("UPDATE quiz_questions SET position = ? WHERE id = ?");
  db.transaction(() => sent.forEach((id, i) => stmt.run(i + 1, id)))();
  res.json({ ok: true });
});

// ---------- attempts & grading ----------

router.get("/:id/attempts", (req, res) => {
  const quiz = loadQuiz(req, res, req.params.id);
  if (!quiz) return;
  const rows = db
    .prepare(
      `SELECT a.*, s.name as student_name FROM quiz_attempts a JOIN students s ON s.id = a.student_id
       WHERE a.quiz_id = ? ORDER BY a.status = 'submitted' DESC, a.submitted_at DESC, a.id DESC`
    )
    .all(quiz.id)
    .map((a) => ({ ...quizEngine.finaliseIfExpired(a, quiz), student_name: a.student_name }))
    .filter((a) => visibleStudent(req, quiz.course_id, a.student_id));
  res.json(rows.map((a) => ({
    id: a.id, studentId: a.student_id, studentName: a.student_name, attemptNo: a.attempt_no, status: a.status,
    startedAt: a.started_at, submittedAt: a.submitted_at, score: a.score, maxScore: a.max_score, percent: a.percent, passed: a.passed === null ? null : !!a.passed,
  })));
});

function loadAttempt(req, res) {
  const a = db.prepare("SELECT * FROM quiz_attempts WHERE id = ?").get(req.params.attemptId);
  if (!a) { res.status(404).json({ error: "المحاولة غير موجودة" }); return null; }
  const quiz = loadQuiz(req, res, a.quiz_id);
  if (!quiz) return null;
  if (!visibleStudent(req, quiz.course_id, a.student_id)) { res.status(404).json({ error: "المحاولة غير موجودة" }); return null; }
  return { attempt: quizEngine.finaliseIfExpired(a, quiz), quiz };
}

router.get("/attempts/:attemptId", (req, res) => {
  const r = loadAttempt(req, res);
  if (!r) return;
  const student = db.prepare("SELECT name FROM students WHERE id = ?").get(r.attempt.student_id);
  const questions = quizEngine.attemptQuestions(r.attempt.id).map((q) => ({
    ...questionView(q, true), answer: q.answer_json === null ? null : JSON.parse(q.answer_json),
    isCorrect: q.is_correct === null ? null : !!q.is_correct, pointsAwarded: q.points_awarded, feedback: q.feedback,
  }));
  res.json({ ...r.attempt, passed: r.attempt.passed === null ? null : !!r.attempt.passed, studentName: student && student.name, quiz: { id: r.quiz.id, title: r.quiz.title, passPercent: r.quiz.pass_percent }, questions });
});

router.post("/attempts/:attemptId/grade", (req, res) => {
  const r = loadAttempt(req, res);
  if (!r) return;
  const wasGraded = r.attempt.status === "graded";
  const out = quizEngine.gradeText(r.attempt, r.quiz, (req.body || {}).grades, req.user.id);
  if (!out.ok) return res.status(out.status).json({ error: out.error });
  audit.record(req, {
    action: wasGraded ? audit.ACTIONS.QUIZ_REGRADE : audit.ACTIONS.QUIZ_GRADE, entity: "quiz_attempt", entityId: r.attempt.id,
    summary: `${wasGraded ? "إعادة تصحيح" : "تصحيح"} محاولة في "${r.quiz.title}"`,
    before: { score: r.attempt.score, status: r.attempt.status }, after: { score: out.attempt.score, status: out.attempt.status, passed: out.attempt.passed },
  });
  if (out.attempt.status === "graded") {
    notify([userOfStudent(r.attempt.student_id)], {
      type: "quiz.graded", title: `صُحّحت محاولتك في "${r.quiz.title}"`,
      body: `النتيجة ${out.attempt.percent}% — ${out.attempt.passed ? "ناجح" : "لم تجتز"}`, link: `#/take/${r.quiz.id}`,
    });
  }
  res.json({ ok: true, status: out.attempt.status, score: out.attempt.score, percent: out.attempt.percent, passed: !!out.attempt.passed });
});

module.exports = router;
