// Study tools S2 — self-checking practice: validation, lenient grading, the answer key
// never reaching a student early, first-try scoring, points and access.
const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { startServer } = require("./helpers");

let S, admin, tA, tB, s1, s2, s3, setId;
const A = (m, p, b) => S.req(m, p, b, admin);
const T = (m, p, b) => S.req(m, p, b, tA);
const today = new Date().toISOString().slice(0, 10);
const Q = {};

before(async () => {
  S = await startServer();
  admin = await S.login("admin", S.adminPassword);
  await A("POST", "/courses", { name: "رياضيات", fee: 1 });
  await A("POST", "/courses", { name: "رسم", fee: 1 });
  await A("POST", "/teachers", { name: "معلم أ", phone: "0990000001" });
  await A("POST", "/teachers", { name: "معلم ب", phone: "0990000002" });
  await A("POST", "/classes", { name: "صف1", courseId: 1, teacherId: 1 });
  await A("POST", "/classes", { name: "صف2", courseId: 2, teacherId: 2 });
  for (const [n, p] of [["سالم", "0990000011"], ["ليلى", "0990000022"], ["عمر", "0990000033"]]) await A("POST", "/students", { name: n, phone: p });
  await A("POST", "/classes/1/students", { studentId: 1, enrolledAt: today });
  await A("POST", "/classes/1/students", { studentId: 2, enrolledAt: today });
  await A("POST", "/classes/2/students", { studentId: 3, enrolledAt: today });
  tA = await S.login("معلم أ", "000001");
  tB = await S.login("معلم ب", "000002");
  s1 = await S.login("سالم", "000011");
  s2 = await S.login("ليلى", "000022");
  s3 = await S.login("عمر", "000033");
});
after(async () => { if (S) await S.stop(); });

describe("authoring", () => {
  test("only the course's teacher manages its practice sets", async () => {
    assert.equal((await S.req("POST", "/practice-manage/sets", { courseId: 1, title: "x" }, tB)).status, 404);
    const r = await T("POST", "/practice-manage/sets", { courseId: 1, title: "تدريب الوحدة 1", status: "published", shuffle: false });
    assert.equal(r.status, 200); setId = r.body.id;
    assert.equal((await S.req("GET", `/practice-manage/sets/${setId}`, undefined, tB)).status, 404);
    assert.equal((await S.req("GET", `/practice-manage/sets/${setId}`, undefined, s1)).status, 403);
  });
  test("each question type is validated", async () => {
    const bad = [
      { type: "mcq", prompt: "?", options: ["a"], correct: [0] },
      { type: "mcq", prompt: "?", options: ["a", "b"], correct: [] },
      { type: "truefalse", prompt: "?" },
      { type: "text", prompt: "?", answers: [] },
      { type: "number", prompt: "?", answer: "abc" },
      { type: "order", prompt: "?", items: ["one"] },
      { type: "match", prompt: "?", pairs: [["a", "1"], ["b", ""]] },
      { type: "cloze", prompt: "no blanks" },
      { type: "essay", prompt: "?" },
      { type: "mcq", prompt: "", options: ["a", "b"], correct: [0] },
    ];
    for (const b of bad) assert.equal((await T("POST", `/practice-manage/sets/${setId}/questions`, b)).status, 400, JSON.stringify(b));
  });
  test("questions of every type are created", async () => {
    const add = async (k, b) => { const r = await T("POST", `/practice-manage/sets/${setId}/questions`, b); assert.equal(r.status, 200, JSON.stringify(r.body)); Q[k] = r.body.id; };
    await add("mcq", { type: "mcq", prompt: "2+2=?", options: ["3", "4", "5"], correct: [1], explanation: "اثنان واثنان أربعة" });
    await add("multi", { type: "mcq", prompt: "أعداد أولية؟", options: ["2", "4", "5", "9"], correct: [0, 2] });
    await add("tf", { type: "truefalse", prompt: "الصفر عدد زوجي", answer: true });
    await add("text", { type: "text", prompt: "عاصمة سوريا؟", answers: ["دمشق"] });
    await add("num", { type: "number", prompt: "π تقريبًا", answer: "3.14", tolerance: "0.01" });
    await add("order", { type: "order", prompt: "رتّب", items: ["واحد", "اثنان", "ثلاثة"] });
    await add("match", { type: "match", prompt: "وصّل", pairs: [["cat", "قطة"], ["dog", "كلب"], ["sun", "شمس"]] });
    await add("cloze", { type: "cloze", prompt: "I {{am}} a student, she {{is|'s}} here" });
  });
});

describe("taking a practice", () => {
  let att;
  test("students of another course cannot see or start it; drafts are hidden", async () => {
    assert.equal((await S.req("POST", `/practice/sets/${setId}/attempts`, {}, s3)).status, 404);
    assert.deepEqual((await S.req("GET", "/practice/sets", undefined, s3)).body, []);
    const d = await T("POST", "/practice-manage/sets", { courseId: 1, title: "مسودة" });
    await T("POST", `/practice-manage/sets/${d.body.id}/questions`, { type: "truefalse", prompt: "x", answer: true });
    assert.equal((await S.req("POST", `/practice/sets/${d.body.id}/attempts`, {}, s1)).status, 404);
    assert.deepEqual((await S.req("GET", "/practice/sets", undefined, s1)).body.map((s) => s.id), [setId]);
  });
  test("the attempt carries no answer key", async () => {
    const r = await S.req("POST", `/practice/sets/${setId}/attempts`, {}, s1);
    assert.equal(r.status, 200); att = r.body;
    assert.equal(att.questions.length, 8);
    const text = JSON.stringify(att.questions);
    assert.ok(!/"(correct|answer|answers|pairs|tolerance)"/.test(text), "no answer-key fields");
    assert.ok(!text.includes("دمشق") && !text.includes("3.14") && !text.includes("{{am}}") && !text.includes("اثنان واثنان"), text);
    const cl = att.questions.find((q) => q.id === Q.cloze);
    assert.equal(cl.blanks, 2);
    // resuming returns the same attempt
    assert.equal((await S.req("POST", `/practice/sets/${setId}/attempts`, {}, s1)).body.id, att.id);
  });
  test("another student cannot read or answer this attempt", async () => {
    assert.equal((await S.req("GET", `/practice/attempts/${att.id}`, undefined, s2)).status, 404);
    assert.equal((await S.req("POST", `/practice/attempts/${att.id}/answers`, { questionId: Q.tf, response: true }, s2)).status, 404);
  });
  test("lenient grading and first-try scoring", async () => {
    const ans = (q, response) => S.req("POST", `/practice/attempts/${att.id}/answers`, { questionId: q, response }, s1);
    let r = await ans(Q.mcq, [0]);
    assert.equal(r.body.correct, false); assert.equal(r.body.solution.text, "4"); assert.equal(r.body.solution.explanation, "اثنان واثنان أربعة");
    r = await ans(Q.mcq, [1]); // retry after seeing the answer: correct but not scored
    assert.equal(r.body.correct, true); assert.equal(r.body.firstTry, false); assert.equal(r.body.points, 0);
    assert.equal((await ans(Q.multi, [2, 0])).body.correct, true);
    assert.equal((await ans(Q.tf, true)).body.correct, true);
    assert.equal((await ans(Q.text, "  دِمَشْق. ")).body.correct, true);
    assert.equal((await ans(Q.num, "٣٫١٤٥")).body.correct, true);
    assert.equal((await ans(Q.order, [0, 1, 2])).body.correct, true);
    assert.equal((await ans(Q.match, [[0, 0], [1, 1], [2, 2]])).body.correct, true);
    const c = await ans(Q.cloze, ["AM", "'s"]);
    assert.equal(c.body.correct, true); assert.equal(c.body.points, 2);
    assert.equal((await ans(999999, true)).status, 404);
  });
  test("finishing scores first tries only, awards points once, hides nothing afterwards", async () => {
    const f = await S.req("POST", `/practice/attempts/${att.id}/finish`, {}, s1);
    assert.equal(f.status, 200);
    assert.equal(f.body.scorePercent, Math.round((7 / 8) * 100));
    assert.ok(f.body.questions.every((q) => q.solution));
    assert.equal((await S.req("POST", `/practice/attempts/${att.id}/answers`, { questionId: Q.tf, response: true }, s1)).status, 400);
    // a second attempt today: correct answers are not paid again, and "done" only once per day
    const a2 = (await S.req("POST", `/practice/sets/${setId}/attempts`, {}, s1)).body;
    assert.notEqual(a2.id, att.id);
    const r = await S.req("POST", `/practice/attempts/${a2.id}/answers`, { questionId: Q.tf, response: true }, s1);
    assert.equal(r.body.points, 0);
    assert.equal((await S.req("POST", `/practice/attempts/${a2.id}/finish`, {}, s1)).status, 400); // unanswered
    const pts = (await S.req("GET", "/study/points", undefined, s1)).body.find((p) => p.courseId === 1).points;
    assert.equal(pts, 7 * 2 + 5);
  });
  test("teacher sees aggregate use only", async () => {
    const list = (await T("GET", "/practice-manage/sets?courseId=1")).body;
    const s = list.find((x) => x.id === setId);
    assert.equal(s.studentsTried, 1); assert.equal(s.averageScore, 88);
  });
  test("editing a question keeps recorded answers; archived questions leave new attempts", async () => {
    assert.equal((await T("PUT", `/practice-manage/questions/${Q.tf}`, { prompt: "الصفر عدد زوجي؟", answer: false })).status, 200);
    assert.equal((await S.req("GET", `/practice/attempts/${att.id}`, undefined, s1)).body.correct, 7);
    await T("POST", `/practice-manage/questions/${Q.match}/archive`);
    const a3 = (await S.req("POST", `/practice/sets/${setId}/attempts`, {}, s2)).body;
    assert.equal(a3.questions.length, 7);
  });
});
