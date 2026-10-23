// LMS phase 5 — release rules and access control, enforced server-side.
// Most tests here are NEGATIVE: they try to reach content a student must not see.
const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const Database = require("better-sqlite3");
const { startServer } = require("./helpers");
const { startMockBunny } = require("./mocks/bunny");

let S, B, admin, teacher, stA, stB, stC;
const A = (m, p, b) => S.req(m, p, b, admin);
const today = new Date().toISOString().slice(0, 10);
const day = (n) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const inSec = (s) => new Date(Date.now() + s * 1000).toISOString();
const pdf = Buffer.from("%PDF-1.4\nsecret handout\n%%EOF");
const L = {}; // lesson ids by name

async function lesson(moduleId, name, body) {
  const r = await A("POST", `/curriculum/modules/${moduleId}/lessons`, { title: name, status: "published", ...body });
  assert.equal(r.status, 200, name + " " + JSON.stringify(r.body));
  L[name] = r.body.id;
}

before(async () => {
  B = await startMockBunny();
  S = await startServer({ ...B.env, BUNNY_STREAM_TOKEN_KEY: "tok", BUNNY_STREAM_EMBED_BASE: "https://iframe.example" });
  admin = await S.login("admin", S.adminPassword);
  await A("POST", "/courses", { name: "بايثون", fee: 1, deliveryMode: "online", contentStatus: "published" }); // 1
  await A("POST", "/courses", { name: "رسم", fee: 1, deliveryMode: "online", contentStatus: "published" });   // 2
  await A("POST", "/courses", { name: "مسودة", fee: 1, deliveryMode: "online" });                             // 3 (draft content)
  await A("POST", "/teachers", { name: "معلم", phone: "0990000001" });
  await A("POST", "/classes", { name: "PY", courseId: 1, teacherId: 1 });  // 1
  await A("POST", "/classes", { name: "ART", courseId: 2 });               // 2
  await A("POST", "/classes", { name: "DR", courseId: 3 });                // 3
  await A("POST", "/classes", { name: "PY-B", courseId: 1 });              // 4 (for future-enrolment test)
  for (const [n, p] of [["أ", "0990000011"], ["ب", "0990000022"], ["ج", "0990000033"], ["د", "0990000044"]]) await A("POST", "/students", { name: n, phone: p });
  await A("POST", "/classes/1/students", { studentId: 1, enrolledAt: today }); // A in course 1
  await A("POST", "/classes/3/students", { studentId: 1, enrolledAt: today }); // A in draft course 3
  await A("POST", "/classes/2/students", { studentId: 2, enrolledAt: today }); // B in course 2 only
  await A("POST", "/classes/1/students", { studentId: 3, enrolledAt: day(-30) }); // C, withdraws below
  await A("POST", "/classes/1/students/3/withdraw", { withdrawnAt: day(-1) });
  await A("POST", "/classes/4/students", { studentId: 4, enrolledAt: day(5) }); // D starts in 5 days
  teacher = await S.login("معلم", "000001");
  stA = await S.login("أ", "000011");
  stB = await S.login("ب", "000022");
  stC = await S.login("ج", "000033");

  await A("POST", "/curriculum/courses/1/modules", { title: "الوحدة 1", status: "published" });                     // 1
  await A("POST", "/curriculum/courses/1/modules", { title: "الوحدة 2", status: "published", releaseAt: inSec(86400) }); // 2
  await A("POST", "/curriculum/courses/1/modules", { title: "وحدة مسودة" });                                       // 3
  await lesson(1, "open", { releaseMode: "immediate" });
  await lesson(1, "manual", { releaseMode: "manual" });
  await lesson(1, "future", { releaseMode: "scheduled", availableAt: inSec(86400) });
  await lesson(1, "past", { releaseMode: "scheduled", availableAt: inSec(-60) });
  await lesson(1, "chain", { releaseMode: "after_previous" });
  await lesson(1, "draft", { status: "draft" });
  await lesson(1, "soon", { releaseMode: "scheduled", availableAt: inSec(3) });
  await lesson(2, "laterModule", { releaseMode: "immediate" });
  await lesson(3, "inDraftModule", { releaseMode: "immediate" });
  await A("POST", "/curriculum/courses/2/modules", { title: "رسم 1", status: "published" });                        // 4
  await lesson(4, "artOpen", { releaseMode: "immediate" });
  await A("POST", "/curriculum/courses/3/modules", { title: "x", status: "published" });                           // 5
  await lesson(5, "draftCourseLesson", { releaseMode: "immediate" });

  await A("PUT", `/curriculum/lessons/${L.open}/video`, { provider: "youtube", reference: "dQw4w9WgXcQ" });
  await fetch(`${S.base}/curriculum/lessons/${L.open}/attachments?filename=handout.pdf`, {
    method: "PUT", headers: { Authorization: "Bearer " + admin, "Content-Type": "application/octet-stream" }, body: pdf,
  });
});
after(async () => { if (S) await S.stop(); if (B) await B.close(); });

const get = (tok, p) => S.req("GET", p, undefined, tok);
const attId = async () => (await A("GET", "/curriculum/courses/1")).body.modules[0].lessons.find((l) => l.id === L.open).attachments[0].id;

describe("outline", () => {
  test("only published modules/lessons appear; locked ones carry a reason, never content", async () => {
    const r = await get(stA, "/learn/courses/1");
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.modules.map((m) => m.title), ["الوحدة 1", "الوحدة 2"]);
    const m1 = r.body.modules[0].lessons;
    assert.deepEqual(m1.map((l) => [l.title, l.state]), [
      ["open", "open"], ["manual", "locked"], ["future", "locked"], ["past", "open"], ["chain", "locked"], ["soon", "locked"],
    ]);
    assert.ok(m1[2].lock.unlockAt);
    assert.equal(m1[4].lock.requiresLessonId, L.past);
    assert.equal(r.body.modules[1].locked, true);
    const raw = JSON.stringify(r.body);
    assert.ok(!raw.includes("dQw4w9WgXcQ") && !raw.includes("handout"), "outline never carries content");
  });
  test("course list: only active, published enrolments", async () => {
    assert.deepEqual((await get(stA, "/learn/courses")).body.map((c) => c.id), [1]);
    assert.deepEqual((await get(stB, "/learn/courses")).body.map((c) => c.id), [2]);
    assert.deepEqual((await get(stC, "/learn/courses")).body, []);
  });
});

describe("lesson access", () => {
  test("open lesson returns content, video and attachments", async () => {
    const r = await get(stA, `/learn/lessons/${L.open}`);
    assert.equal(r.status, 200);
    assert.match(r.body.video.url, /youtube-nocookie\.com\/embed\/dQw4w9WgXcQ/);
    assert.equal(r.body.attachments.length, 1);
    assert.ok(!("stored_name" in r.body.attachments[0]));
    assert.ok(!JSON.stringify(r.body).match(/[a-f0-9]{32}\.pdf/), "storage name never exposed");
    const d = await fetch(`${S.base}/learn/attachments/${r.body.attachments[0].id}/download`, { headers: { Authorization: "Bearer " + stA } });
    assert.equal(d.status, 200);
    assert.ok(Buffer.from(await d.arrayBuffer()).equals(pdf));
  });
  test("locked lessons: 403 with reason and no content", async () => {
    for (const k of ["manual", "future", "chain", "laterModule"]) {
      const r = await get(stA, `/learn/lessons/${L[k]}`);
      assert.equal(r.status, 403, k);
      assert.ok(r.body.lock.reason);
      assert.equal(r.body.video, undefined);
    }
  });
  test("drafts, draft modules, draft courses, unknown and malformed ids: 404", async () => {
    for (const id of [L.draft, L.inDraftModule, L.draftCourseLesson, 99999, "abc", "1 OR 1=1", "../1"]) {
      assert.equal((await get(stA, `/learn/lessons/${encodeURIComponent(id)}`)).status, 404, String(id));
    }
    assert.equal((await get(stA, "/learn/courses/3")).status, 404, "draft course");
  });
  test("IDOR: a student of another course gets 404 for lesson, attachment, completion and outline", async () => {
    assert.equal((await get(stB, `/learn/lessons/${L.open}`)).status, 404);
    assert.equal((await get(stB, "/learn/courses/1")).status, 404);
    assert.equal((await get(stB, `/learn/attachments/${await attId()}/download`)).status, 404);
    assert.equal((await S.req("POST", `/learn/lessons/${L.open}/complete`, {}, stB)).status, 404);
    assert.equal((await get(stA, `/learn/lessons/${L.artOpen}`)).status, 404, "and vice versa");
  });
  test("a locked lesson cannot be completed; completion is idempotent", async () => {
    assert.equal((await S.req("POST", `/learn/lessons/${L.chain}/complete`, {}, stA)).status, 403);
    assert.equal((await S.req("POST", `/learn/lessons/${L.open}/complete`, {}, stA)).status, 200);
    assert.equal((await S.req("POST", `/learn/lessons/${L.open}/complete`, {}, stA)).status, 200);
    const c = (await get(stA, "/learn/courses/1")).body;
    assert.equal(c.completedLessons, 1);
  });
  test("after_previous unlocks only once the previous lesson is completed", async () => {
    assert.equal((await get(stA, `/learn/lessons/${L.chain}`)).status, 403);
    assert.equal((await S.req("POST", `/learn/lessons/${L.past}/complete`, {}, stA)).status, 200);
    assert.equal((await get(stA, `/learn/lessons/${L.chain}`)).status, 200);
  });
  test("manual lesson opens when the teacher unlocks it, closes again when re-locked", async () => {
    assert.equal((await S.req("PUT", `/curriculum/lessons/${L.manual}`, { manuallyUnlocked: true }, teacher)).status, 200);
    assert.equal((await get(stA, `/learn/lessons/${L.manual}`)).status, 200);
    await S.req("PUT", `/curriculum/lessons/${L.manual}`, { manuallyUnlocked: false }, teacher);
    assert.equal((await get(stA, `/learn/lessons/${L.manual}`)).status, 403);
  });
  test("scheduled lesson opens by itself when its time arrives", async () => {
    await new Promise((r) => setTimeout(r, 3200));
    assert.equal((await get(stA, `/learn/lessons/${L.soon}`)).status, 200);
  });
  test("module release date locks every lesson in it until then", async () => {
    await A("PUT", "/curriculum/modules/2", { releaseAt: inSec(-5) });
    assert.equal((await get(stA, `/learn/lessons/${L.laterModule}`)).status, 200);
  });
});

describe("enrolment state", () => {
  test("withdrawn student: no access, even with a direct id", async () => {
    assert.equal((await get(stC, `/learn/lessons/${L.open}`)).status, 404);
  });
  test("enrolment that starts in the future grants nothing yet", async () => {
    const stD = await S.login("د", "000044");
    assert.equal((await get(stD, "/learn/courses/1")).status, 404);
  });
  test("closed class revokes access unless the course keeps access after closure", async () => {
    await A("POST", "/classes/1/close", { results: {} });
    assert.equal((await get(stA, `/learn/lessons/${L.open}`)).status, 404);
    await A("PUT", "/courses/1", { name: "بايثون", fee: 1, accessAfterClose: true });
    assert.equal((await get(stA, `/learn/lessons/${L.open}`)).status, 200);
  });
  test("unpublishing the course hides everything immediately", async () => {
    await A("POST", "/curriculum/courses/1/content-status", { contentStatus: "draft" });
    assert.equal((await get(stA, `/learn/lessons/${L.open}`)).status, 404);
    assert.equal((await get(stA, `/learn/attachments/${await attId()}/download`)).status, 404);
    await A("POST", "/curriculum/courses/1/content-status", { contentStatus: "published" });
  });
  test("archived lesson disappears for students but its progress rows survive", async () => {
    await A("POST", `/curriculum/lessons/${L.open}/archive`);
    assert.equal((await get(stA, `/learn/lessons/${L.open}`)).status, 404);
    const db = new Database(path.join(S.dataDir, "institute.db"), { readonly: true });
    const row = db.prepare("SELECT completed_at FROM lesson_progress WHERE student_id = 1 AND lesson_id = ?").get(L.open);
    db.close();
    assert.ok(row && row.completed_at);
    await A("POST", `/curriculum/lessons/${L.open}/restore`);
  });
  test("archived attachment cannot be downloaded", async () => {
    const id = await attId();
    await A("POST", `/curriculum/attachments/${id}/archive`);
    assert.equal((await get(stA, `/learn/attachments/${id}/download`)).status, 404);
    await A("POST", `/curriculum/attachments/${id}/restore`);
  });
});

describe("video gating", () => {
  test("a video that is not ready is never handed out; once ready the URL is signed per request", async () => {
    await A("POST", `/curriculum/lessons/${L.past}/video/upload`, {});
    let r = await get(stA, `/learn/lessons/${L.past}`);
    assert.deepEqual(r.body.video, { status: "unavailable" });
    const v = (await A("GET", "/curriculum/courses/1")).body.modules[0].lessons.find((l) => l.id === L.past).video;
    B.state.videos[v.externalId].status = 4;
    await A("POST", `/curriculum/videos/${v.id}/refresh`);
    r = await get(stA, `/learn/lessons/${L.past}`);
    const u = new URL(r.body.video.url);
    assert.ok(u.searchParams.get("token") && Number(u.searchParams.get("expires")) > Date.now() / 1000);
    assert.equal(r.body.video.protected, true);
    // the signed URL is only obtainable through an access-checked request
    assert.equal((await get(stB, `/learn/lessons/${L.past}`)).status, 404);
  });
});

describe("role boundaries", () => {
  test("staff/teacher/anonymous cannot use the learner API", async () => {
    assert.equal((await get(teacher, "/learn/courses")).status, 403);
    assert.equal((await get(admin, "/learn/courses")).status, 403);
    assert.equal((await S.req("GET", "/learn/courses")).status, 401);
  });
  test("a student cannot use the management API", async () => {
    assert.equal((await S.req("PUT", `/curriculum/lessons/${L.manual}`, { manuallyUnlocked: true }, stA)).status, 403);
  });
});
