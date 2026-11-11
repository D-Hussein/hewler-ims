// Student practice (/api/practice): self-checking practice sets, answered one question at
// a time with immediate feedback. The FIRST answer to a question decides the score; a
// wrong question comes back at the end of the session for another try (not scored).

const express = require("express");
const { db } = require("../db/db");
const requireAuth = require("../middleware/auth");
const { requireRole } = requireAuth;
const { nowInstant, todayISO } = require("../utils/clock");
const access = require("../utils/studyAccess");
const P = require("../utils/practice");
const points = require("../utils/points");
const hooks = require("../utils/assignments");

const router = express.Router();
router.use(requireAuth, requireRole("student"));
router.use((req, res, next) => {
  if (!req.user.linkedStudentId) return res.status(400).json({ error: "هذا الحساب غير مرتبط بسجل طالب" });
  req.sid = req.user.linkedStudentId;
  next();
});
const NOT_FOUND = { error: "غير موجود أو غير متاح لك" };

function bestOf(sid, setId) {
  return db.prepare("SELECT MAX(score_percent) best, COUNT(*) n, MAX(finished_at) last FROM practice_attempts WHERE student_id = ? AND set_id = ? AND finished_at IS NOT NULL").get(sid, setId);
}

router.get("/sets", (req, res) => {
  const ids = access.studentCourseIds(req.sid);
  if (!ids.length) return res.json([]);
  const rows = db.prepare(
    `SELECT s.*, c.name AS course_name, (SELECT COUNT(*) FROM practice_questions q WHERE q.set_id = s.id AND q.archived_at IS NULL) AS question_count
     FROM practice_sets s JOIN courses c ON c.id = s.course_id
     WHERE s.status = 'published' AND s.archived_at IS NULL AND s.course_id IN (${ids.map(() => "?").join(",")}) ORDER BY c.name, s.id DESC`
  ).all(...ids);
  res.json(rows.filter((s) => s.question_count > 0).map((s) => {
    const b = bestOf(req.sid, s.id);
    return { id: s.id, title: s.title, description: s.description, courseId: s.course_id, courseName: s.course_name, questionCount: s.question_count, bestScore: b.best, attempts: b.n, lastAt: b.last };
  }));
});

function attemptView(a, set) {
  const order = JSON.parse(a.question_order);
  const qs = new Map(db.prepare(`SELECT * FROM practice_questions WHERE id IN (${order.map(() => "?").join(",") || "NULL"})`).all(...order).map((q) => [q.id, q]));
  const answers = new Map(db.prepare("SELECT * FROM practice_answers WHERE attempt_id = ?").all(a.id).map((x) => [x.question_id, x]));
  return {
    id: a.id, setId: set.id, title: set.title, courseId: set.course_id, assignmentId: a.assignment_id, startedAt: a.started_at, finishedAt: a.finished_at,
    total: a.total, correct: a.correct, scorePercent: a.score_percent,
    questions: order.filter((id) => qs.has(id)).map((id) => {
      const q = qs.get(id); const ans = answers.get(id);
      return { ...P.studentView(q, a.id), answered: !!ans, wasCorrect: ans ? !!ans.correct : null, solution: ans ? P.solutionView(q) : null };
    }),
  };
}

// Start (or resume) an attempt. An unfinished attempt younger than a day is resumed so a
// reload or a dropped connection never loses progress.
function startAttempt(sid, set, assignmentId) {
  const open = db.prepare(
    "SELECT * FROM practice_attempts WHERE student_id = ? AND set_id = ? AND finished_at IS NULL AND IFNULL(assignment_id,0) = ? AND started_at >= ? ORDER BY id DESC LIMIT 1"
  ).get(sid, set.id, assignmentId || 0, new Date(Date.now() - 86400000).toISOString());
  if (open) return open;
  const qs = P.activeQuestions(set.id);
  if (!qs.length) return null;
  let order = qs.map((q) => q.id);
  if (set.shuffle) order = P.seededOrder(order.length, Date.now() % 100000).map((i) => order[i]);
  const id = db.prepare("INSERT INTO practice_attempts (set_id, student_id, assignment_id, question_order, started_at, total) VALUES (?,?,?,?,?,?)")
    .run(set.id, sid, assignmentId || null, JSON.stringify(order), nowInstant(), order.length).lastInsertRowid;
  return db.prepare("SELECT * FROM practice_attempts WHERE id = ?").get(id);
}

router.post("/sets/:id/attempts", (req, res) => {
  const set = P.setForStudent(req.sid, req.params.id);
  if (!set) return res.status(404).json(NOT_FOUND);
  let assignmentId = null;
  if (req.body && req.body.assignmentId) {
    const a = hooks.assignmentForStudent(req.sid, req.body.assignmentId);
    if (!a || a.kind !== "practice" || a.practice_set_id !== set.id) return res.status(404).json(NOT_FOUND);
    assignmentId = a.id;
  }
  const a = startAttempt(req.sid, set, assignmentId);
  if (!a) return res.status(400).json({ error: "لا توجد أسئلة في هذا التدريب" });
  res.json(attemptView(a, set));
});

function ownAttempt(req, res) {
  const a = db.prepare("SELECT * FROM practice_attempts WHERE id = ? AND student_id = ?").get(req.params.id, req.sid);
  if (!a) { res.status(404).json(NOT_FOUND); return null; }
  const set = db.prepare("SELECT * FROM practice_sets WHERE id = ?").get(a.set_id);
  return { a, set };
}

router.get("/attempts/:id", (req, res) => {
  const x = ownAttempt(req, res); if (!x) return;
  res.json(attemptView(x.a, x.set));
});

router.post("/attempts/:id/answers", (req, res) => {
  const x = ownAttempt(req, res); if (!x) return;
  const { a, set } = x;
  if (a.finished_at) return res.status(400).json({ error: "انتهت هذه المحاولة" });
  if (!P.setForStudent(req.sid, set.id)) return res.status(404).json(NOT_FOUND);
  const qid = Number((req.body || {}).questionId);
  if (!JSON.parse(a.question_order).includes(qid)) return res.status(404).json(NOT_FOUND);
  const q = db.prepare("SELECT * FROM practice_questions WHERE id = ?").get(qid);
  const response = (req.body || {}).response;
  const raw = JSON.stringify(response === undefined ? null : response);
  if (raw.length > 5000) return res.status(400).json({ error: "الإجابة طويلة جدًا" });
  const correct = P.grade(q, response);
  const prev = db.prepare("SELECT * FROM practice_answers WHERE attempt_id = ? AND question_id = ?").get(a.id, qid);
  let earned = 0;
  if (prev) {
    db.prepare("UPDATE practice_answers SET retries = retries + 1 WHERE attempt_id = ? AND question_id = ?").run(a.id, qid);
  } else {
    db.transaction(() => {
      db.prepare("INSERT INTO practice_answers (attempt_id, question_id, response_json, correct, answered_at) VALUES (?,?,?,?,?)").run(a.id, qid, raw, correct ? 1 : 0, nowInstant());
      if (correct) {
        db.prepare("UPDATE practice_attempts SET correct = correct + 1 WHERE id = ?").run(a.id);
        earned = points.award(req.sid, set.course_id, "practice_correct", `q${qid}`);
      }
    })();
  }
  res.json({ correct, firstTry: !prev, points: earned, solution: P.solutionView(q) });
});

router.post("/attempts/:id/finish", (req, res) => {
  const x = ownAttempt(req, res); if (!x) return;
  const { a, set } = x;
  if (a.finished_at) return res.json(attemptView(a, set));
  const answered = db.prepare("SELECT COUNT(*) n, COALESCE(SUM(correct),0) c FROM practice_answers WHERE attempt_id = ?").get(a.id);
  if (answered.n < a.total && !(req.body && req.body.force)) return res.status(400).json({ error: "لم تُجب عن كل الأسئلة بعد", answered: answered.n, total: a.total });
  const score = a.total ? Math.round((answered.c / a.total) * 100) : 0;
  let earned = 0;
  db.transaction(() => {
    db.prepare("UPDATE practice_attempts SET finished_at = ?, correct = ?, score_percent = ? WHERE id = ?").run(nowInstant(), answered.c, score, a.id);
    earned = points.award(req.sid, set.course_id, "practice_done", `s${set.id}:${todayISO()}`);
    if (a.assignment_id) earned += hooks.onPracticeFinished(req.sid, a.assignment_id, score);
  })();
  const done = db.prepare("SELECT * FROM practice_attempts WHERE id = ?").get(a.id);
  res.json({ ...attemptView(done, set), points: earned });
});

module.exports = router;
