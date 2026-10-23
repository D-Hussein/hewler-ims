// LMS phase 6 — progress tracking: definitions, consistency, no double counting, no
// cross-student writes, role-scoped reports.
const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { startServer } = require("./helpers");

let S, admin, tA, tB, s1, s2, s3;
const A = (m, p, b) => S.req(m, p, b, admin);
const today = new Date().toISOString().slice(0, 10);

before(async () => {
  S = await startServer();
  admin = await S.login("admin", S.adminPassword);
  await A("POST", "/courses", { name: "بايثون", fee: 1, deliveryMode: "online", contentStatus: "published" });
  await A("POST", "/teachers", { name: "معلم أ", phone: "0990000001" });
  await A("POST", "/teachers", { name: "معلم ب", phone: "0990000002" });
  await A("POST", "/classes", { name: "صباحي", courseId: 1, teacherId: 1 });  // 1 — teacher A
  await A("POST", "/classes", { name: "مسائي", courseId: 1, teacherId: 2 });  // 2 — teacher B
  for (const [n, p] of [["سالم", "0990000011"], ["ليلى", "0990000022"], ["عمر", "0990000033"]]) await A("POST", "/students", { name: n, phone: p });
  await A("POST", "/classes/1/students", { studentId: 1, enrolledAt: today });
  await A("POST", "/classes/1/students", { studentId: 2, enrolledAt: today });
  await A("POST", "/classes/2/students", { studentId: 3, enrolledAt: today });
  tA = await S.login("معلم أ", "000001");
  tB = await S.login("معلم ب", "000002");
  s1 = await S.login("سالم", "000011");
  s2 = await S.login("ليلى", "000022");
  s3 = await S.login("عمر", "000033");
  await A("POST", "/curriculum/courses/1/modules", { title: "و1", status: "published" });
  await A("POST", "/curriculum/courses/1/modules", { title: "و2", status: "published" });
  for (const t of ["1", "2"]) await A("POST", "/curriculum/modules/1/lessons", { title: "د" + t, status: "published" });
  for (const t of ["3", "4"]) await A("POST", "/curriculum/modules/2/lessons", { title: "د" + t, status: "published" });
  await A("POST", "/curriculum/modules/2/lessons", { title: "مسودة", status: "draft" }); // never counted
});
after(async () => { if (S) await S.stop(); });

const mine = async (tok) => (await S.req("GET", "/learn/courses/1", undefined, tok)).body;
const complete = (tok, id) => S.req("POST", `/learn/lessons/${id}/complete`, {}, tok);

describe("progress definitions", () => {
  test("opening a lesson marks it started, never completed", async () => {
    assert.equal((await S.req("GET", "/learn/lessons/1", undefined, s1)).status, 200);
    const p = await mine(s1);
    assert.deepEqual([p.startedLessons, p.completedLessons, p.percent, p.totalLessons], [1, 0, 0, 4]);
    assert.ok(p.lastActivityAt);
  });
  test("explicit completion counts once, no matter how often it is sent", async () => {
    for (let i = 0; i < 3; i++) assert.equal((await complete(s1, 1)).status, 200);
    await Promise.all([complete(s1, 2), complete(s1, 2), complete(s1, 2)]);
    const p = await mine(s1);
    assert.deepEqual([p.completedLessons, p.percent, p.completedModules, p.courseCompleted], [2, 50, 1, false]);
  });
  test("completing every counted lesson completes the course (drafts excluded)", async () => {
    await complete(s1, 3); await complete(s1, 4);
    const p = await mine(s1);
    assert.deepEqual([p.completedLessons, p.percent, p.completedModules, p.totalModules, p.courseCompleted], [4, 100, 2, 2, true]);
    assert.ok(p.completedAt);
    const list = (await S.req("GET", "/learn/courses", undefined, s1)).body;
    assert.equal(list[0].percent, 100);
  });
  test("adding a lesson later lowers the percentage; archiving it restores it without losing rows", async () => {
    const r = await A("POST", "/curriculum/modules/2/lessons", { title: "د5", status: "published" });
    let p = await mine(s1);
    assert.deepEqual([p.percent, p.courseCompleted], [80, false]);
    await A("POST", `/curriculum/lessons/${r.body.id}/archive`);
    p = await mine(s1);
    assert.deepEqual([p.percent, p.courseCompleted], [100, true]);
  });
  test("one student's actions never change another student's progress", async () => {
    const p2 = await mine(s2);
    assert.deepEqual([p2.completedLessons, p2.startedLessons], [0, 0]);
    // the body is ignored — identity comes only from the token
    await S.req("POST", "/learn/lessons/1/complete", { studentId: 2 }, s1);
    assert.equal((await mine(s2)).completedLessons, 0);
  });
});

describe("reports", () => {
  test("admin sees every student of the course with consistent numbers", async () => {
    await complete(s3, 1);
    const r = (await A("GET", "/curriculum/courses/1/progress")).body;
    assert.deepEqual(r.students.map((x) => [x.name, x.completedLessons, x.percent]), [["ليلى", 0, 0], ["سالم", 4, 100], ["عمر", 1, 25]].sort((a, b) => a[0].localeCompare(b[0])));
    assert.equal(r.summary.students, 3);
    assert.equal(r.summary.completedCourse, 1);
    assert.equal(r.summary.averagePercent, Math.round((0 + 100 + 25) / 3));
    assert.deepEqual(r.lessons.map((l) => [l.title, l.completed]), [["د1", 2], ["د2", 1], ["د3", 1], ["د4", 1]]);
  });
  test("a teacher sees only the students of their own class", async () => {
    const a = (await S.req("GET", "/curriculum/courses/1/progress", undefined, tA)).body;
    assert.deepEqual(a.students.map((x) => x.name).sort(), ["سالم", "ليلى"].sort());
    const b = (await S.req("GET", "/curriculum/courses/1/progress", undefined, tB)).body;
    assert.deepEqual(b.students.map((x) => x.name), ["عمر"]);
    const ov = (await S.req("GET", "/curriculum/progress-overview", undefined, tB)).body;
    assert.deepEqual(ov.map((c) => [c.id, c.students]), [[1, 1]]);
  });
  test("per-student progress for the admin profile; forbidden for teachers and students", async () => {
    const r = (await A("GET", "/curriculum/students/1/progress")).body;
    assert.deepEqual(r.map((c) => [c.name, c.percent]), [["بايثون", 100]]);
    assert.equal((await S.req("GET", "/curriculum/students/1/progress", undefined, tA)).status, 403);
    assert.equal((await S.req("GET", "/curriculum/courses/1/progress", undefined, s1)).status, 403);
  });
  test("withdrawn students are flagged and excluded from averages", async () => {
    await A("POST", "/classes/2/students/3/withdraw", { withdrawnAt: today });
    const r = (await A("GET", "/curriculum/courses/1/progress")).body;
    assert.equal(r.students.find((x) => x.name === "عمر").withdrawn, true);
    assert.equal(r.summary.students, 2);
  });
});
