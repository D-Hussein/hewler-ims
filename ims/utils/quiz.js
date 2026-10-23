// Online quiz engine (LMS phase 7): validation, attempt lifecycle and grading.
//
// Integrity rules:
//   * correct answers (quiz_questions.correct_json) never leave the server for a student
//     before the attempt is submitted, and afterwards only when show_answers allows it;
//   * an attempt's question set and maximum score are fixed when it starts;
//   * the deadline is computed and enforced by the server clock (plus a short grace for
//     network latency); an expired attempt is finalised with whatever was saved;
//   * a submitted attempt is immutable for the student — re-submitting returns the same
//     result; only a teacher's manual grade of TEXT answers can change its score;
//   * the number of attempts is enforced with a UNIQUE(quiz, student, attempt_no) row, so
//     two simultaneous "start" clicks cannot create an extra attempt.

const { db } = require("../db/db");
const { nowInstant } = require("./clock");
const v = require("./lmsValidate");
const lmsAccess = require("./lmsAccess");
const lmsProgress = require("./lmsProgress");

const QUESTION_TYPES = ["mcq", "true_false", "text"];
const SHOW_ANSWERS = ["after_submit", "never"];
const GRACE_MS = 30 * 1000;
const MAX_TEXT_ANSWER = 5000;

function parseQuiz(b, current) {
  const has = (k) => b[k] !== undefined;
  const cur = current || {};
  const num = (raw, min, max, field, fallback, integer) => {
    if (raw === undefined) return { ok: true, value: fallback };
    if (raw === null || raw === "") return { ok: true, value: null };
    const n = Number(raw);
    if (!Number.isFinite(n) || n < min || n > max || (integer && !Number.isInteger(n))) return { ok: false, error: `${field} يجب أن يكون بين ${min} و${max}` };
    return { ok: true, value: n };
  };
  const checks = {
    title: () => (has("title") || !current ? v.text(b.title, { field: "عنوان الاختبار", max: v.LIMITS.title, required: true }) : { ok: true, value: cur.title }),
    description: () => (has("description") ? v.text(b.description, { field: "الوصف", max: v.LIMITS.description }) : { ok: true, value: cur.description || null }),
    passPercent: () => num(b.passPercent, 0, 100, "نسبة النجاح", cur.pass_percent ?? 50),
    maxAttempts: () => num(b.maxAttempts, 0, 50, "عدد المحاولات (0 = غير محدود)", cur.max_attempts ?? 1, true),
    timeLimitMinutes: () => num(b.timeLimitMinutes, 1, 600, "مدة الاختبار بالدقائق", current ? cur.time_limit_minutes : null, true),
    showAnswers: () => (has("showAnswers") ? v.oneOf(b.showAnswers, SHOW_ANSWERS, "عرض الإجابات", "after_submit") : { ok: true, value: cur.show_answers || "after_submit" }),
    required: () => ({ ok: true, value: has("required") ? (b.required ? 1 : 0) : cur.required ?? 1 }),
    status: () => (has("status") ? v.oneOf(b.status, v.CONTENT_STATUSES, "حالة النشر", "draft") : { ok: true, value: cur.status || "draft" }),
  };
  const values = {};
  for (const [k, fn] of Object.entries(checks)) {
    const r = fn();
    if (!r.ok) return r;
    values[k] = r.value;
  }
  if (values.passPercent === null) values.passPercent = 50;
  if (values.maxAttempts === null) values.maxAttempts = 1;
  return { ok: true, values };
}

function parseQuestion(b) {
  const type = b.type;
  if (!QUESTION_TYPES.includes(type)) return { ok: false, error: "نوع السؤال غير صالح" };
  const prompt = v.text(b.prompt, { field: "نص السؤال", max: 2000, required: true });
  if (!prompt.ok) return prompt;
  const points = Number(b.points === undefined || b.points === "" ? 1 : b.points);
  if (!Number.isFinite(points) || points <= 0 || points > 100) return { ok: false, error: "درجة السؤال يجب أن تكون بين 0 و100" };
  let options = null;
  let correct = null;
  if (type === "mcq") {
    if (!Array.isArray(b.options) || b.options.length < 2 || b.options.length > 8) return { ok: false, error: "سؤال الاختيار من متعدد يحتاج من 2 إلى 8 خيارات" };
    options = [];
    for (const o of b.options) {
      const t = v.text(o, { field: "الخيار", max: 500, required: true });
      if (!t.ok) return t;
      options.push(t.value);
    }
    const c = Number(b.correct);
    if (!Number.isInteger(c) || c < 0 || c >= options.length) return { ok: false, error: "حدد الإجابة الصحيحة" };
    correct = c;
  } else if (type === "true_false") {
    if (typeof b.correct !== "boolean") return { ok: false, error: "حدد الإجابة الصحيحة (صح أو خطأ)" };
    correct = b.correct;
  }
  return { ok: true, values: { type, prompt: prompt.value, options, correct, points } };
}

// ---------- student-facing views (never include correct answers) ----------

function questionForStudent(q, answerRow) {
  return {
    id: q.id, type: q.type, prompt: q.prompt, points: q.points,
    options: q.type === "mcq" ? JSON.parse(q.options_json) : q.type === "true_false" ? ["صح", "خطأ"] : null,
    answer: answerRow && answerRow.answer_json !== null ? JSON.parse(answerRow.answer_json) : null,
  };
}

function attemptQuestions(attemptId) {
  return db
    .prepare(
      `SELECT q.*, a.answer_json, a.is_correct, a.points_awarded, a.feedback, a.position as a_position
       FROM quiz_answers a JOIN quiz_questions q ON q.id = a.question_id
       WHERE a.attempt_id = ? ORDER BY a.position, q.id`
    )
    .all(attemptId);
}

// Result view after submission. Correct answers only when the quiz allows it.
function attemptResult(attempt, quiz) {
  const reveal = quiz.show_answers === "after_submit" && attempt.status !== "in_progress";
  return {
    id: attempt.id, attemptNo: attempt.attempt_no, status: attempt.status,
    startedAt: attempt.started_at, submittedAt: attempt.submitted_at, deadlineAt: attempt.deadline_at,
    score: attempt.status === "graded" ? attempt.score : null, maxScore: attempt.max_score,
    percent: attempt.status === "graded" ? attempt.percent : null,
    passed: attempt.status === "graded" ? !!attempt.passed : null,
    questions: attempt.status === "in_progress" ? null : attemptQuestions(attempt.id).map((q) => ({
      ...questionForStudent(q, q),
      isCorrect: q.is_correct === null ? null : !!q.is_correct,
      pointsAwarded: q.points_awarded,
      feedback: q.feedback,
      correct: reveal && q.type !== "text" ? JSON.parse(q.correct_json) : undefined,
    })),
  };
}

// ---------- validation of a student's answer to one question ----------

function normaliseAnswer(q, raw) {
  if (raw === null || raw === undefined || raw === "") return { ok: true, value: null };
  if (q.type === "mcq") {
    const n = Number(raw);
    const len = JSON.parse(q.options_json).length;
    if (!Number.isInteger(n) || n < 0 || n >= len) return { ok: false, error: "إجابة غير صالحة" };
    return { ok: true, value: n };
  }
  if (q.type === "true_false") {
    if (typeof raw !== "boolean") return { ok: false, error: "إجابة غير صالحة" };
    return { ok: true, value: raw };
  }
  if (typeof raw !== "string") return { ok: false, error: "إجابة غير صالحة" };
  if (raw.length > MAX_TEXT_ANSWER) return { ok: false, error: `الإجابة أطول من ${MAX_TEXT_ANSWER} حرف` };
  return { ok: true, value: raw };
}

function isExpired(attempt, now = Date.now()) {
  return !!attempt.deadline_at && now > Date.parse(attempt.deadline_at) + GRACE_MS;
}

// Saves answers into an in-progress attempt. Returns { ok } or { ok:false, status, error }.
function saveAnswers(attempt, answers) {
  if (attempt.status !== "in_progress") return { ok: false, status: 409, error: "تم تسليم هذه المحاولة ولا يمكن تعديلها" };
  if (isExpired(attempt)) return { ok: false, status: 409, error: "انتهى وقت الاختبار" };
  if (!answers || typeof answers !== "object" || Array.isArray(answers)) return { ok: false, status: 400, error: "الإجابات غير صالحة" };
  const qs = new Map(attemptQuestions(attempt.id).map((q) => [String(q.id), q]));
  const parsed = [];
  for (const [qid, raw] of Object.entries(answers)) {
    const q = qs.get(String(qid));
    if (!q) return { ok: false, status: 400, error: "سؤال غير موجود في هذه المحاولة" };
    const r = normaliseAnswer(q, raw);
    if (!r.ok) return { ok: false, status: 400, error: r.error };
    parsed.push([q.id, r.value]);
  }
  const stmt = db.prepare("UPDATE quiz_answers SET answer_json = ? WHERE attempt_id = ? AND question_id = ?");
  db.transaction(() => parsed.forEach(([qid, val]) => stmt.run(val === null ? null : JSON.stringify(val), attempt.id, qid)))();
  return { ok: true };
}

// Grades the automatic questions, totals the score and closes the attempt. Text answers
// that were actually written leave the attempt "submitted" (awaiting a teacher); an
// empty text answer simply scores 0.
function computeTotals(attemptId, quiz) {
  const rows = attemptQuestions(attemptId);
  const max = rows.reduce((s, q) => s + q.points, 0);
  const pending = rows.some((q) => q.type === "text" && q.points_awarded === null);
  const score = rows.reduce((s, q) => s + (q.points_awarded || 0), 0);
  const percent = max > 0 ? Math.round((score / max) * 10000) / 100 : 0;
  return { max, score, percent, pending, passed: !pending && percent >= quiz.pass_percent ? 1 : 0 };
}

function finalise(attempt, quiz) {
  return db.transaction(() => {
    const fresh = db.prepare("SELECT * FROM quiz_attempts WHERE id = ?").get(attempt.id);
    if (fresh.status !== "in_progress") return fresh; // already submitted: idempotent
    const now = nowInstant();
    const upd = db.prepare("UPDATE quiz_answers SET is_correct = ?, points_awarded = ? WHERE attempt_id = ? AND question_id = ?");
    for (const q of attemptQuestions(attempt.id)) {
      const ans = q.answer_json === null ? null : JSON.parse(q.answer_json);
      if (q.type === "text") {
        if (ans === null || String(ans).trim() === "") upd.run(0, 0, attempt.id, q.id);
        continue; // written answers wait for manual grading
      }
      const ok = ans !== null && JSON.stringify(ans) === q.correct_json;
      upd.run(ok ? 1 : 0, ok ? q.points : 0, attempt.id, q.id);
    }
    const t = computeTotals(attempt.id, quiz);
    db.prepare(
      `UPDATE quiz_attempts SET submitted_at = ?, status = ?, score = ?, max_score = ?, percent = ?, passed = ?, graded_at = ? WHERE id = ?`
    ).run(now, t.pending ? "submitted" : "graded", t.score, t.max, t.percent, t.passed, t.pending ? null : now, attempt.id);
    return db.prepare("SELECT * FROM quiz_attempts WHERE id = ?").get(attempt.id);
  })();
}

// Applies teacher grades to TEXT questions (first grading or a later re-grade).
// grades: { [questionId]: { points, feedback } }
function gradeText(attempt, quiz, grades, userId) {
  if (attempt.status === "in_progress") return { ok: false, status: 409, error: "لم يسلّم الطالب هذه المحاولة بعد" };
  if (!grades || typeof grades !== "object") return { ok: false, status: 400, error: "الدرجات مطلوبة" };
  const qs = new Map(attemptQuestions(attempt.id).map((q) => [String(q.id), q]));
  const parsed = [];
  for (const [qid, g] of Object.entries(grades)) {
    const q = qs.get(String(qid));
    if (!q) return { ok: false, status: 400, error: "سؤال غير موجود في هذه المحاولة" };
    if (q.type !== "text") return { ok: false, status: 400, error: "التصحيح اليدوي للأسئلة النصية فقط" };
    const p = Number(g && g.points);
    if (!Number.isFinite(p) || p < 0 || p > q.points) return { ok: false, status: 400, error: `درجة السؤال يجب أن تكون بين 0 و${q.points}` };
    const fb = v.text(g.feedback || null, { field: "الملاحظة", max: 2000 });
    if (!fb.ok) return { ok: false, status: 400, error: fb.error };
    parsed.push({ q, p, feedback: fb.value });
  }
  const now = nowInstant();
  db.transaction(() => {
    const upd = db.prepare("UPDATE quiz_answers SET points_awarded = ?, is_correct = ?, feedback = ?, graded_by = ?, graded_at = ? WHERE attempt_id = ? AND question_id = ?");
    parsed.forEach(({ q, p, feedback }) => upd.run(p, p >= q.points ? 1 : 0, feedback, userId, now, attempt.id, q.id));
    const t = computeTotals(attempt.id, quiz);
    db.prepare("UPDATE quiz_attempts SET status = ?, score = ?, percent = ?, passed = ?, graded_at = ? WHERE id = ?")
      .run(t.pending ? "submitted" : "graded", t.score, t.percent, t.passed, t.pending ? null : now, attempt.id);
  })();
  return { ok: true, attempt: db.prepare("SELECT * FROM quiz_attempts WHERE id = ?").get(attempt.id) };
}

function finaliseIfExpired(attempt, quiz) {
  if (attempt && attempt.status === "in_progress" && isExpired(attempt)) return finalise(attempt, quiz);
  return attempt;
}

// ---------- availability for a student ----------

// A published quiz is available when the student has an active enrolment and the
// quiz's module (if any) is published and currently unlocked for them.
function studentQuizAccess(studentId, quizId) {
  const quiz = db.prepare("SELECT * FROM quizzes WHERE id = ?").get(quizId);
  if (!quiz || quiz.archived_at || quiz.status !== "published") return { status: 404 };
  const outline = lmsAccess.studentOutline(studentId, quiz.course_id);
  if (!outline) return { status: 404 };
  if (quiz.module_id) {
    const m = outline.modules.find((x) => x.module.id === quiz.module_id);
    if (!m) return { status: 404 };
    if (m.locked) return { status: 403, lock: m.lock, quiz };
  }
  return { status: 200, quiz, outline };
}

function attemptsOf(studentId, quizId) {
  return db.prepare("SELECT * FROM quiz_attempts WHERE student_id = ? AND quiz_id = ? ORDER BY attempt_no").all(studentId, quizId);
}

function studentQuizSummary(studentId, quiz) {
  const attempts = attemptsOf(studentId, quiz.id).map((a) => finaliseIfExpired(a, quiz));
  const graded = attempts.filter((a) => a.status === "graded");
  const best = graded.reduce((b, a) => (b === null || a.percent > b ? a.percent : b), null);
  const inProgress = attempts.find((a) => a.status === "in_progress");
  return {
    id: quiz.id, title: quiz.title, description: quiz.description, moduleId: quiz.module_id,
    passPercent: quiz.pass_percent, maxAttempts: quiz.max_attempts, timeLimitMinutes: quiz.time_limit_minutes,
    required: !!quiz.required, questionCount: db.prepare("SELECT COUNT(*) c FROM quiz_questions WHERE quiz_id = ? AND archived_at IS NULL").get(quiz.id).c,
    attemptsUsed: attempts.length,
    attemptsLeft: quiz.max_attempts === 0 ? null : Math.max(0, quiz.max_attempts - attempts.length),
    bestPercent: best,
    passed: graded.some((a) => a.passed),
    awaitingGrading: attempts.some((a) => a.status === "submitted"),
    inProgressAttemptId: inProgress ? inProgress.id : null,
  };
}

// Starts (or resumes) an attempt.
function startAttempt(studentId, quiz) {
  const attempts = attemptsOf(studentId, quiz.id).map((a) => finaliseIfExpired(a, quiz));
  const open = attempts.find((a) => a.status === "in_progress");
  if (open) return { ok: true, attempt: open, resumed: true };
  if (attempts.some((a) => a.passed)) return { ok: false, status: 409, error: "لقد اجتزت هذا الاختبار بالفعل" };
  if (quiz.max_attempts > 0 && attempts.length >= quiz.max_attempts) return { ok: false, status: 403, error: "استنفدت عدد المحاولات المسموح" };
  const questions = db.prepare("SELECT * FROM quiz_questions WHERE quiz_id = ? AND archived_at IS NULL ORDER BY position, id").all(quiz.id);
  if (!questions.length) return { ok: false, status: 409, error: "لا توجد أسئلة في هذا الاختبار بعد" };
  const now = new Date();
  const deadline = quiz.time_limit_minutes ? new Date(now.getTime() + quiz.time_limit_minutes * 60000).toISOString() : null;
  try {
    const id = db.transaction(() => {
      const info = db.prepare(
        "INSERT INTO quiz_attempts (quiz_id, student_id, attempt_no, started_at, deadline_at, max_score) VALUES (?,?,?,?,?,?)"
      ).run(quiz.id, studentId, attempts.length + 1, now.toISOString(), deadline, questions.reduce((s, q) => s + q.points, 0));
      const ins = db.prepare("INSERT INTO quiz_answers (attempt_id, question_id, position) VALUES (?,?,?)");
      questions.forEach((q, i) => ins.run(info.lastInsertRowid, q.id, i));
      return info.lastInsertRowid;
    })();
    return { ok: true, attempt: db.prepare("SELECT * FROM quiz_attempts WHERE id = ?").get(id), resumed: false };
  } catch (e) {
    // A simultaneous start won the race for this attempt number: resume that one.
    if (String(e.code || "").startsWith("SQLITE_CONSTRAINT")) {
      const again = attemptsOf(studentId, quiz.id).find((a) => a.status === "in_progress");
      if (again) return { ok: true, attempt: again, resumed: true };
    }
    throw e;
  }
}

function attemptForStudent(attempt, quiz) {
  if (attempt.status !== "in_progress") return attemptResult(attempt, quiz);
  return {
    id: attempt.id, attemptNo: attempt.attempt_no, status: attempt.status, startedAt: attempt.started_at,
    deadlineAt: attempt.deadline_at, serverNow: nowInstant(), maxScore: attempt.max_score,
    questions: attemptQuestions(attempt.id).map((q) => questionForStudent(q, q)),
  };
}

// ---------- hooks into access & progress ----------

function hasPassed(studentId, quizId) {
  return !!db.prepare("SELECT 1 FROM quiz_attempts WHERE student_id = ? AND quiz_id = ? AND passed = 1").get(studentId, quizId);
}
lmsAccess.setQuizPassedResolver(hasPassed);

// Required, published quizzes that belong to the published part of the course.
function requiredQuizzes(courseId) {
  return db
    .prepare(
      `SELECT q.id FROM quizzes q LEFT JOIN course_modules m ON m.id = q.module_id
       WHERE q.course_id = ? AND q.required = 1 AND q.status = 'published' AND q.archived_at IS NULL
         AND (q.module_id IS NULL OR (m.status = 'published' AND m.archived_at IS NULL))`
    )
    .all(courseId)
    .map((r) => r.id);
}
lmsProgress.setCourseRequirements((studentId, courseId) => {
  const ids = requiredQuizzes(courseId);
  return { total: ids.length, met: ids.filter((id) => hasPassed(studentId, id)).length };
});

module.exports = {
  QUESTION_TYPES, GRACE_MS, parseQuiz, parseQuestion, saveAnswers, finalise, finaliseIfExpired, gradeText,
  studentQuizAccess, studentQuizSummary, startAttempt, attemptForStudent, attemptResult, attemptQuestions, hasPassed,
};
