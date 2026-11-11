// Study tools S3 — assignments: targeting one class, the three kinds and how each is
// completed, what the teacher sees, feedback, late flags, points and due reminders.
const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { startServer } = require("./helpers");

let S, admin, tA, tB, s1, s2, s3, s4;
const A = (m, p, b) => S.req(m, p, b, admin);
const T = (m, p, b) => S.req(m, p, b, tA);
const day = (n) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const today = day(0);
const PNG = Buffer.from("89504e470d0a1a0a0000000d4948445200000001", "hex");
let setId, deckId, qTf, qText;

before(async () => {
  S = await startServer({ STUDY_REMINDER_INTERVAL_MS: "400" });
  admin = await S.login("admin", S.adminPassword);
  await A("POST", "/courses", { name: "إنكليزي", fee: 1 });
  await A("POST", "/teachers", { name: "معلم أ", phone: "0990000001" });
  await A("POST", "/teachers", { name: "معلم ب", phone: "0990000002" });
  await A("POST", "/classes", { name: "صباحي", courseId: 1, teacherId: 1 }); // 1 — teacher A
  await A("POST", "/classes", { name: "مسائي", courseId: 1, teacherId: 2 }); // 2 — teacher B
  for (const [n, p] of [["سالم", "0990000011"], ["ليلى", "0990000022"], ["عمر", "0990000033"], ["هدى", "0990000044"]]) await A("POST", "/students", { name: n, phone: p });
  await A("POST", "/classes/1/students", { studentId: 1, enrolledAt: today });
  await A("POST", "/classes/1/students", { studentId: 2, enrolledAt: today });
  await A("POST", "/classes/2/students", { studentId: 3, enrolledAt: today });
  await A("POST", "/classes/1/students", { studentId: 4, enrolledAt: today });
  tA = await S.login("معلم أ", "000001");
  tB = await S.login("معلم ب", "000002");
  s1 = await S.login("سالم", "000011");
  s2 = await S.login("ليلى", "000022");
  s3 = await S.login("عمر", "000033");
  s4 = await S.login("هدى", "000044");
  setId = (await T("POST", "/practice-manage/sets", { courseId: 1, title: "تدريب", status: "published" })).body.id;
  qTf = (await T("POST", `/practice-manage/sets/${setId}/questions`, { type: "truefalse", prompt: "1+1=2", answer: true })).body.id;
  qText = (await T("POST", `/practice-manage/sets/${setId}/questions`, { type: "text", prompt: "cat?", answers: ["قطة"] })).body.id;
  deckId = (await T("POST", "/study-manage/decks", { courseId: 1, title: "كلمات", status: "published" })).body.id;
  await T("POST", `/study-manage/decks/${deckId}/cards`, { front: "a", back: "b" });
  await T("POST", `/study-manage/decks/${deckId}/cards`, { type: "reverse", front: "c", back: "d" });
});
after(async () => { if (S) await S.stop(); });

const ids = {};
describe("creating", () => {
  test("a teacher assigns only to the classes they teach", async () => {
    assert.deepEqual((await T("GET", "/assignments-manage/classes?courseId=1")).body.map((c) => c.id), [1]);
    assert.equal((await T("POST", "/assignments-manage", { classId: 2, kind: "submission", title: "x" })).status, 404);
    assert.equal((await S.req("POST", "/assignments-manage", { classId: 1, kind: "submission", title: "x" }, s1)).status, 403);
  });
  test("validation: kind, material from the same course and published, dates", async () => {
    assert.equal((await T("POST", "/assignments-manage", { classId: 1, kind: "essay", title: "x" })).status, 400);
    assert.equal((await T("POST", "/assignments-manage", { classId: 1, kind: "practice", title: "x" })).status, 400);
    assert.equal((await T("POST", "/assignments-manage", { classId: 1, kind: "deck", title: "x", deckId: 999 })).status, 400);
    assert.equal((await T("POST", "/assignments-manage", { classId: 1, kind: "submission", title: "x", dueDate: "tomorrow" })).status, 400);
    const draft = (await T("POST", "/practice-manage/sets", { courseId: 1, title: "مسودة" })).body.id;
    assert.equal((await T("POST", "/assignments-manage", { classId: 1, kind: "practice", title: "x", practiceSetId: draft })).status, 400);
  });
  test("three assignments are created and the class's students are notified", async () => {
    ids.practice = (await T("POST", "/assignments-manage", { classId: 1, kind: "practice", title: "حل التدريب", practiceSetId: setId, minScore: 60, dueDate: day(3) })).body.id;
    ids.deck = (await T("POST", "/assignments-manage", { classId: 1, kind: "deck", title: "ادرس الكلمات", deckId, dueDate: day(5) })).body.id;
    ids.sub = (await T("POST", "/assignments-manage", { classId: 1, kind: "submission", title: "ارسم وجهًا", instructions: "صوّر رسمتك", dueDate: day(-1) })).body.id;
    assert.ok(ids.practice && ids.deck && ids.sub);
    const n = (await S.req("GET", "/notifications", undefined, s1)).body.items.filter((x) => x.type === "assignment");
    assert.equal(n.length, 3);
    assert.equal((await S.req("GET", "/notifications", undefined, s3)).body.items.filter((x) => x.type === "assignment").length, 0);
  });
});

describe("students", () => {
  test("only the class's students see them", async () => {
    assert.equal((await S.req("GET", "/assignments", undefined, s1)).body.length, 3);
    assert.equal((await S.req("GET", "/assignments", undefined, s3)).body.length, 0);
    assert.equal((await S.req("GET", `/assignments/${ids.sub}`, undefined, s3)).status, 404);
  });
  test("practice: below the minimum score is not done; the best score counts", async () => {
    const run = async (tok, textAnswer) => {
      const att = (await S.req("POST", `/practice/sets/${setId}/attempts`, { assignmentId: ids.practice }, tok)).body;
      await S.req("POST", `/practice/attempts/${att.id}/answers`, { questionId: qTf, response: true }, tok);
      await S.req("POST", `/practice/attempts/${att.id}/answers`, { questionId: qText, response: textAnswer }, tok);
      return (await S.req("POST", `/practice/attempts/${att.id}/finish`, {}, tok)).body;
    };
    let f = await run(s1, "كلب");
    assert.equal(f.scorePercent, 50);
    let a = (await S.req("GET", `/assignments/${ids.practice}`, undefined, s1)).body;
    assert.deepEqual([a.done, a.scorePercent], [false, 50]);
    f = await run(s1, "قطة");
    assert.equal(f.points, 10); // assignment done (the practice_done points were already given today)
    a = (await S.req("GET", `/assignments/${ids.practice}`, undefined, s1)).body;
    assert.deepEqual([a.done, a.scorePercent, a.late, a.attempts], [true, 100, false, 2]);
    // practising the same set outside the assignment does not touch it
    assert.equal((await S.req("POST", `/practice/sets/${setId}/attempts`, { assignmentId: ids.deck }, s1)).status, 404);
    assert.equal((await S.req("POST", `/practice/sets/${setId}/attempts`, { assignmentId: ids.practice }, s3)).status, 404);
  });
  test("deck: subscribes the student; done when every card direction was studied", async () => {
    const q = (await S.req("GET", `/study/review?deckId=${deckId}`, undefined, s2)).body;
    assert.equal(q.items.length, 3); // a + c→d + d→c
    for (const it of q.items.slice(0, 2)) await S.req("POST", "/study/review", { cardId: it.cardId, direction: it.direction, rating: 3 }, s2);
    let a = (await S.req("GET", `/assignments/${ids.deck}`, undefined, s2)).body;
    assert.deepEqual([a.done, a.progress], [false, 67]);
    const last = await S.req("POST", "/study/review", { cardId: q.items[2].cardId, direction: q.items[2].direction, rating: 1 }, s2);
    assert.equal(last.body.points, 1 + 10);
    a = (await S.req("GET", `/assignments/${ids.deck}`, undefined, s2)).body;
    assert.deepEqual([a.done, a.progress, a.scorePercent], [true, 100, 100]);
  });
  test("submission: own media only, late flag, locked after review", async () => {
    const up = async (tok) => (await (await fetch(`${S.base}/media?kind=image`, { method: "PUT", headers: { Authorization: "Bearer " + tok }, body: PNG })).json()).id;
    const other = await up(s2);
    assert.equal((await S.req("POST", `/assignments/${ids.sub}/submit`, { imageId: other }, s1)).status, 400);
    assert.equal((await S.req("POST", `/assignments/${ids.sub}/submit`, {}, s1)).status, 400);
    const mine = await up(s1);
    const r = await S.req("POST", `/assignments/${ids.sub}/submit`, { text: "هذه رسمتي", imageId: mine }, s1);
    assert.equal(r.status, 200); assert.equal(r.body.points, 10);
    const a = (await S.req("GET", `/assignments/${ids.sub}`, undefined, s1)).body;
    assert.equal(a.done, true); assert.equal(a.late, true); assert.ok(a.submission.image.startsWith("/api/media/"));
    // re-submitting before review is allowed and does not pay again
    assert.equal((await S.req("POST", `/assignments/${ids.sub}/submit`, { text: "نسخة أفضل", imageId: mine }, s1)).body.points, 0);
  });
});

describe("teacher report", () => {
  test("per student: done, score, late — and nothing for another teacher", async () => {
    const r = (await T("GET", `/assignments-manage/${ids.sub}`)).body;
    const by = Object.fromEntries(r.students.map((x) => [x.name, x]));
    assert.equal(r.students.length, 3);
    assert.deepEqual([by["سالم"].done, by["سالم"].late, by["سالم"].submission.text], [true, true, "نسخة أفضل"]);
    assert.deepEqual([by["ليلى"].done, by["ليلى"].overdue], [false, true]);
    assert.equal((await S.req("GET", `/assignments-manage/${ids.sub}`, undefined, tB)).status, 404);
    const list = (await T("GET", "/assignments-manage?courseId=1")).body;
    assert.deepEqual(list.map((x) => [x.kind, x.done, x.students]).sort(), [["deck", 1, 3], ["practice", 1, 3], ["submission", 1, 3]]);
  });
  test("feedback and score on a hand-in; audited; the student can no longer change it", async () => {
    assert.equal((await T("POST", `/assignments-manage/${ids.sub}/review/2`, { feedback: "x" })).status, 404); // nothing handed in
    assert.equal((await T("POST", `/assignments-manage/${ids.sub}/review/1`, { scorePercent: 120 })).status, 400);
    assert.equal((await T("POST", `/assignments-manage/${ids.sub}/review/1`, { feedback: "أحسنت، انتبه للظل", scorePercent: 90 })).status, 200);
    const a = (await S.req("GET", `/assignments/${ids.sub}`, undefined, s1)).body;
    assert.deepEqual([a.feedback, a.scorePercent], ["أحسنت، انتبه للظل", 90]);
    assert.equal((await S.req("POST", `/assignments/${ids.sub}/submit`, { text: "تعديل" }, s1)).status, 400);
    const log = (await A("GET", "/audit?limit=20")).body;
    const rows = Array.isArray(log) ? log : log.items || log.rows || [];
    assert.ok(rows.some((x) => x.action === "assignment.review"), "audited");
  });
  test("archiving hides it from students", async () => {
    await T("POST", `/assignments-manage/${ids.deck}/archive`);
    assert.equal((await S.req("GET", "/assignments", undefined, s1)).body.length, 2);
    assert.equal((await S.req("GET", `/assignments/${ids.deck}`, undefined, s1)).status, 404);
  });
});

describe("reminders", () => {
  test("one reminder per unfinished student for work due today or tomorrow", async () => {
    const id = (await T("POST", "/assignments-manage", { classId: 1, kind: "submission", title: "واجب الغد", dueDate: day(1) })).body.id;
    await S.req("POST", `/assignments/${id}/submit`, { text: "تم" }, s4);
    await new Promise((r) => setTimeout(r, 1500));
    const due = async (tok) => (await S.req("GET", "/notifications", undefined, tok)).body.items.filter((x) => x.type === "assignment_due" && x.link.endsWith(`/${id}`)).length;
    assert.equal(await due(s1), 1);
    assert.equal(await due(s2), 1);
    assert.equal(await due(s4), 0); // already handed in
    assert.equal(await due(s3), 0); // other class
  });
});
