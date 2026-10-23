// LMS phase 7 — quizzes: authoring, a full attempt from a student account, server-side
// grading, answer secrecy, attempts/time limits, manual grading, and module unlocking.
const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const Database = require("better-sqlite3");
const { startServer } = require("./helpers");

let S, admin, teacher, otherTeacher, st, st2, outsider;
const A = (m, p, b) => S.req(m, p, b, admin);
const T = (m, p, b) => S.req(m, p, b, teacher);
const ST = (m, p, b) => S.req(m, p, b, st);
const today = new Date().toISOString().slice(0, 10);
let QUIZ, Q;

before(async () => {
  S = await startServer();
  admin = await S.login("admin", S.adminPassword);
  await A("POST", "/courses", { name: "بايثون", fee: 1, deliveryMode: "online", contentStatus: "published" }); // 1
  await A("POST", "/courses", { name: "رسم", fee: 1, deliveryMode: "online", contentStatus: "published" });   // 2
  await A("POST", "/teachers", { name: "معلم", phone: "0990000001" });
  await A("POST", "/teachers", { name: "معلم آخر", phone: "0990000002" });
  await A("POST", "/classes", { name: "PY", courseId: 1, teacherId: 1 });
  await A("POST", "/classes", { name: "ART", courseId: 2, teacherId: 2 });
  await A("POST", "/classes", { name: "PY2", courseId: 1, teacherId: 2 });
  for (const [n, p] of [["طالب", "0990000011"], ["طالبة", "0990000022"], ["غريب", "0990000033"]]) await A("POST", "/students", { name: n, phone: p });
  await A("POST", "/classes/1/students", { studentId: 1, enrolledAt: today });
  await A("POST", "/classes/3/students", { studentId: 2, enrolledAt: today }); // other teacher's class, same course
  await A("POST", "/classes/2/students", { studentId: 3, enrolledAt: today });
  teacher = await S.login("معلم", "000001");
  otherTeacher = await S.login("معلم آخر", "000002");
  st = await S.login("طالب", "000011");
  st2 = await S.login("طالبة", "000022");
  outsider = await S.login("غريب", "000033");
  await A("POST", "/curriculum/courses/1/modules", { title: "الوحدة 1", status: "published" }); // 1
  await A("POST", "/curriculum/courses/1/modules", { title: "الوحدة 2", status: "published" }); // 2
  await A("POST", "/curriculum/modules/1/lessons", { title: "درس 1", status: "published" });
  await A("POST", "/curriculum/modules/2/lessons", { title: "درس 2", status: "published" });
});
after(async () => { if (S) await S.stop(); });

describe("authoring", () => {
  test("teacher creates a quiz with three question types; validation enforced", async () => {
    const r = await T("POST", "/quizzes", { courseId: 1, moduleId: 1, title: "اختبار الوحدة 1", passPercent: 60, maxAttempts: 2, status: "published" });
    assert.equal(r.status, 200);
    QUIZ = r.body.id;
    Q = {};
    Q.mcq = (await T("POST", `/quizzes/${QUIZ}/questions`, { type: "mcq", prompt: "ناتج 2+2؟", options: ["3", "4", "5"], correct: 1, points: 2 })).body.id;
    Q.tf = (await T("POST", `/quizzes/${QUIZ}/questions`, { type: "true_false", prompt: "بايثون لغة برمجة", correct: true, points: 1 })).body.id;
    Q.text = (await T("POST", `/quizzes/${QUIZ}/questions`, { type: "text", prompt: "اشرح المتغير", points: 2 })).body.id;
    assert.ok(Q.mcq && Q.tf && Q.text);
    const bad = [
      { type: "mcq", prompt: "x", options: ["a"], correct: 0 },
      { type: "mcq", prompt: "x", options: ["a", "b"], correct: 5 },
      { type: "true_false", prompt: "x", correct: "yes" },
      { type: "essay", prompt: "x" },
      { type: "text", prompt: "", points: 1 },
      { type: "text", prompt: "x", points: -1 },
    ];
    for (const b of bad) assert.equal((await T("POST", `/quizzes/${QUIZ}/questions`, b)).status, 400, JSON.stringify(b));
    assert.equal((await T("POST", "/quizzes", { courseId: 1, title: "x", passPercent: 150 })).status, 400);
    assert.equal((await T("POST", "/quizzes", { courseId: 1, moduleId: 999, title: "x" })).status, 400);
  });
  test("teachers of other courses and students cannot author or read the quiz (with answers)", async () => {
    assert.equal((await S.req("POST", "/quizzes", { courseId: 2, title: "x" }, teacher)).status, 404);
    assert.equal((await S.req("GET", `/quizzes/${QUIZ}`, undefined, st)).status, 403);
    assert.equal((await S.req("POST", `/quizzes/${QUIZ}/questions`, { type: "text", prompt: "x" }, st)).status, 403);
    assert.equal((await S.req("GET", "/quizzes?courseId=1", undefined, otherTeacher)).status, 200, "teaches a class of course 1 too");
  });
});

describe("taking a quiz (student)", () => {
  let attemptId;
  test("the quiz appears in the outline with its rules", async () => {
    const c = (await ST("GET", "/learn/courses/1")).body;
    const q = c.modules[0].quizzes[0];
    assert.deepEqual([q.title, q.passPercent, q.maxAttempts, q.attemptsLeft, q.questionCount, q.passed], ["اختبار الوحدة 1", 60, 2, 2, 3, false]);
  });
  test("starting returns the questions WITHOUT correct answers", async () => {
    const r = await ST("POST", `/learn/quizzes/${QUIZ}/start`);
    assert.equal(r.status, 200);
    attemptId = r.body.attempt.id;
    const raw = JSON.stringify(r.body);
    assert.ok(!/correct/i.test(raw), "no correct-answer field of any kind: " + raw);
    assert.deepEqual(r.body.attempt.questions.map((q) => q.type), ["mcq", "true_false", "text"]);
    // starting again resumes the same attempt
    assert.equal((await ST("POST", `/learn/quizzes/${QUIZ}/start`)).body.attempt.id, attemptId);
    assert.equal((await ST("POST", `/learn/quizzes/${QUIZ}/start`)).body.resumed, true);
  });
  test("autosave validates answers against the attempt's own questions", async () => {
    assert.equal((await ST("PUT", `/learn/attempts/${attemptId}/answers`, { answers: { [Q.mcq]: 1 } })).status, 200);
    assert.equal((await ST("PUT", `/learn/attempts/${attemptId}/answers`, { answers: { [Q.mcq]: 7 } })).status, 400);
    assert.equal((await ST("PUT", `/learn/attempts/${attemptId}/answers`, { answers: { [Q.tf]: "true" } })).status, 400);
    assert.equal((await ST("PUT", `/learn/attempts/${attemptId}/answers`, { answers: { 99999: 1 } })).status, 400);
    assert.equal((await ST("PUT", `/learn/attempts/${attemptId}/answers`, { answers: { [Q.text]: "x".repeat(5001) } })).status, 400);
    // the saved answer comes back when the page reloads (connection loss)
    const back = (await ST("GET", `/learn/attempts/${attemptId}`)).body;
    assert.equal(back.questions.find((q) => q.id === Q.mcq).answer, 1);
  });
  test("other students cannot see, save or submit this attempt", async () => {
    assert.equal((await S.req("GET", `/learn/attempts/${attemptId}`, undefined, st2)).status, 404);
    assert.equal((await S.req("PUT", `/learn/attempts/${attemptId}/answers`, { answers: { [Q.mcq]: 0 } }, st2)).status, 404);
    assert.equal((await S.req("POST", `/learn/attempts/${attemptId}/submit`, {}, outsider)).status, 404);
    assert.equal((await S.req("GET", `/learn/quizzes/${QUIZ}`, undefined, outsider)).status, 404);
  });
  test("submit grades automatically; text answer awaits the teacher; result hidden until graded", async () => {
    const r = await ST("POST", `/learn/attempts/${attemptId}/submit`, { answers: { [Q.tf]: false, [Q.text]: "المتغير اسم يشير إلى قيمة" } });
    assert.equal(r.status, 200);
    const a = r.body.attempt;
    assert.equal(a.status, "submitted");
    assert.equal(a.percent, null);
    const byId = Object.fromEntries(a.questions.map((q) => [q.id, q]));
    assert.deepEqual([byId[Q.mcq].isCorrect, byId[Q.tf].isCorrect, byId[Q.text].isCorrect], [true, false, null]);
    assert.equal(byId[Q.mcq].correct, 1, "after submission the answers may be shown (show_answers=after_submit)");
  });
  test("submitted answers are immutable; resubmitting returns the same result", async () => {
    assert.equal((await ST("PUT", `/learn/attempts/${attemptId}/answers`, { answers: { [Q.tf]: true } })).status, 409);
    const again = await ST("POST", `/learn/attempts/${attemptId}/submit`, { answers: { [Q.tf]: true } });
    assert.equal(again.body.alreadySubmitted, true);
    assert.equal(again.body.attempt.questions.find((q) => q.id === Q.tf).isCorrect, false);
  });
  test("the next module is gated by this quiz and stays locked until it is passed", async () => {
    assert.equal((await A("PUT", "/curriculum/modules/2", { prerequisiteQuizId: QUIZ })).status, 200);
    assert.equal((await A("PUT", "/curriculum/modules/1", { prerequisiteQuizId: QUIZ })).status, 400, "a module cannot require its own quiz");
    assert.equal((await A("PUT", "/curriculum/modules/2", { prerequisiteQuizId: 99999 })).status, 400);
    const c = (await ST("GET", "/learn/courses/1")).body;
    assert.equal(c.modules[1].locked, true);
    assert.equal(c.modules[1].lock.quizId, QUIZ);
    const lessonId = c.modules[1].lessons[0].id;
    assert.equal((await ST("GET", `/learn/lessons/${lessonId}`)).status, 403);
  });
  test("teacher grading: 1/2 on the text answer → 3/5 = 60% → passed → module unlocks", async () => {
    const list = (await T("GET", `/quizzes/${QUIZ}/attempts`)).body;
    assert.deepEqual(list.map((x) => [x.studentName, x.status]), [["طالب", "submitted"]]);
    const detail = (await T("GET", `/quizzes/attempts/${attemptId}`)).body;
    assert.equal(detail.questions.find((q) => q.id === Q.text).answer, "المتغير اسم يشير إلى قيمة");
    assert.equal((await T("POST", `/quizzes/attempts/${attemptId}/grade`, { grades: { [Q.text]: { points: 3 } } })).status, 400, "above the question's points");
    assert.equal((await T("POST", `/quizzes/attempts/${attemptId}/grade`, { grades: { [Q.mcq]: { points: 0 } } })).status, 400, "auto questions are not hand-graded");
    const g = await T("POST", `/quizzes/attempts/${attemptId}/grade`, { grades: { [Q.text]: { points: 1, feedback: "جيد، ينقصه مثال" } } });
    assert.deepEqual([g.status, g.body.status, g.body.percent, g.body.passed], [200, "graded", 60, true]);
    const c = (await ST("GET", "/learn/courses/1")).body;
    assert.equal(c.modules[1].locked, false);
    assert.equal((await ST("GET", `/learn/lessons/${c.modules[1].lessons[0].id}`)).status, 200);
    const res = (await ST("GET", `/learn/attempts/${attemptId}`)).body;
    assert.equal(res.questions.find((q) => q.id === Q.text).feedback, "جيد، ينقصه مثال");
  });
  test("re-grading can change the outcome (and is audited); passing again needs a new grade", async () => {
    const g = await A("POST", `/quizzes/attempts/${attemptId}/grade`, { grades: { [Q.text]: { points: 0 } } });
    assert.deepEqual([g.body.percent, g.body.passed], [40, false]);
    assert.equal((await ST("GET", "/learn/courses/1")).body.modules[1].locked, true, "unlock follows the current result");
    await A("POST", `/quizzes/attempts/${attemptId}/grade`, { grades: { [Q.text]: { points: 1 } } });
    const actions = (await A("GET", "/audit?limit=50")).body.map((x) => x.action);
    assert.ok(actions.includes("quiz.grade") && actions.includes("quiz.regrade"));
  });
  test("a passed quiz cannot be retaken; a used question is frozen", async () => {
    assert.equal((await ST("POST", `/learn/quizzes/${QUIZ}/start`)).status, 409);
    assert.equal((await T("PUT", `/quizzes/questions/${Q.mcq}`, { prompt: "ناتج 3+3؟", options: ["6", "7"], correct: 0 })).status, 409);
  });
  test("a teacher only sees attempts of their own classes' students", async () => {
    // طالبة (class PY2, other teacher) takes the quiz
    const r = await S.req("POST", `/learn/quizzes/${QUIZ}/start`, {}, st2);
    await S.req("POST", `/learn/attempts/${r.body.attempt.id}/submit`, { answers: { [Q.mcq]: 0, [Q.tf]: true } }, st2);
    const mine = (await T("GET", `/quizzes/${QUIZ}/attempts`)).body.map((x) => x.studentName);
    assert.deepEqual(mine, ["طالب"]);
    const theirs = (await S.req("GET", `/quizzes/${QUIZ}/attempts`, undefined, otherTeacher)).body.map((x) => x.studentName);
    assert.deepEqual(theirs, ["طالبة"]);
    assert.equal((await T("GET", `/quizzes/attempts/${r.body.attempt.id}`)).status, 404);
    assert.equal((await A("GET", `/quizzes/${QUIZ}/attempts`)).body.length, 2);
  });
});

describe("attempt limits, timing and concurrency", () => {
  let TQ, q1;
  before(async () => {
    TQ = (await A("POST", "/quizzes", { courseId: 1, title: "اختبار موقوت", passPercent: 100, maxAttempts: 2, timeLimitMinutes: 1, status: "published", showAnswers: "never" })).body.id;
    q1 = (await A("POST", `/quizzes/${TQ}/questions`, { type: "true_false", prompt: "صح؟", correct: true })).body.id;
  });
  test("simultaneous starts create exactly one attempt", async () => {
    const rs = await Promise.all([1, 2, 3, 4].map(() => ST("POST", `/learn/quizzes/${TQ}/start`)));
    assert.ok(rs.every((r) => r.status === 200));
    assert.equal(new Set(rs.map((r) => r.body.attempt.id)).size, 1);
    assert.ok(rs[0].body.attempt.deadlineAt);
  });
  test("an expired attempt is closed with what was saved; late answers are refused", async () => {
    const a = (await ST("POST", `/learn/quizzes/${TQ}/start`)).body.attempt;
    await ST("PUT", `/learn/attempts/${a.id}/answers`, { answers: { [q1]: false } });
    // move the deadline into the past (beyond the grace period) directly in the test DB
    const db = new Database(path.join(S.dataDir, "institute.db"));
    db.prepare("UPDATE quiz_attempts SET deadline_at = ? WHERE id = ?").run(new Date(Date.now() - 120000).toISOString(), a.id);
    db.close();
    assert.equal((await ST("PUT", `/learn/attempts/${a.id}/answers`, { answers: { [q1]: true } })).status, 409);
    const r = await ST("POST", `/learn/attempts/${a.id}/submit`, { answers: { [q1]: true } });
    assert.equal(r.body.alreadySubmitted, true);
    assert.deepEqual([r.body.attempt.status, r.body.attempt.percent, r.body.attempt.passed], ["graded", 0, false]);
    assert.equal(r.body.attempt.questions[0].correct, undefined, "show_answers=never hides the key even after submission");
  });
  test("second attempt allowed, third refused", async () => {
    const a2 = (await ST("POST", `/learn/quizzes/${TQ}/start`)).body.attempt;
    assert.equal(a2.attemptNo, 2);
    await ST("POST", `/learn/attempts/${a2.id}/submit`, { answers: { [q1]: false } });
    assert.equal((await ST("POST", `/learn/quizzes/${TQ}/start`)).status, 403);
    const info = (await ST("GET", `/learn/quizzes/${TQ}`)).body;
    assert.deepEqual([info.attemptsUsed, info.attemptsLeft, info.passed], [2, 0, false]);
  });
  test("required quiz not passed keeps the course incomplete even with all lessons done", async () => {
    const c = (await ST("GET", "/learn/courses/1")).body;
    for (const m of c.modules) for (const l of m.lessons) await ST("POST", `/learn/lessons/${l.id}/complete`);
    const p = (await ST("GET", "/learn/courses/1")).body;
    assert.equal(p.percent, 100);
    assert.equal(p.courseCompleted, false);
    assert.deepEqual(p.requirements, { total: 2, met: 1 });
  });
  test("archiving a gating quiz releases the module it was locking", async () => {
    await A("POST", "/quizzes/" + QUIZ + "/archive");
    const c = (await S.req("GET", "/learn/courses/1", undefined, st2)).body;
    assert.equal(c.modules.find((m) => m.title === "الوحدة 2").locked, false);
    await A("POST", "/quizzes/" + QUIZ + "/restore");
  });
  test("draft quizzes are invisible to students", async () => {
    const d = (await A("POST", "/quizzes", { courseId: 1, title: "مسودة" })).body.id;
    assert.equal((await ST("GET", `/learn/quizzes/${d}`)).status, 404);
    assert.equal((await ST("POST", `/learn/quizzes/${d}/start`)).status, 404);
  });
});
