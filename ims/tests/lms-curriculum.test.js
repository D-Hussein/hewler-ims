// LMS phase 2 — curriculum: modules → lessons → attachments, ordering, publishing,
// archiving, and teacher/course authorization.
const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { startServer } = require("./helpers");

let S, admin, teacherA, teacherB, student;
const A = (m, p, b) => S.req(m, p, b, admin);
const T = (m, p, b) => S.req(m, p, b, teacherA);

async function upload(token, lessonId, filename, buf, extraQuery = "") {
  const res = await fetch(`${S.base}/curriculum/lessons/${lessonId}/attachments?filename=${encodeURIComponent(filename)}${extraQuery}`, {
    method: "PUT",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/octet-stream" },
    body: buf,
  });
  return { status: res.status, body: await res.json() };
}

before(async () => {
  S = await startServer({ ATTACHMENT_MAX_MB: "1" });
  admin = await S.login("admin", S.adminPassword);
  await A("POST", "/courses", { name: "بايثون", fee: 10, deliveryMode: "online" }); // 1
  await A("POST", "/courses", { name: "رسم", fee: 10, deliveryMode: "online" });    // 2
  await A("POST", "/teachers", { name: "معلم أ", phone: "0990000001" });           // 1
  await A("POST", "/teachers", { name: "معلم ب", phone: "0990000002" });           // 2
  await A("POST", "/classes", { name: "PY", courseId: 1, teacherId: 1 });          // 1
  await A("POST", "/classes", { name: "ART", courseId: 2, teacherId: 2 });         // 2
  await A("POST", "/students", { name: "طالب", phone: "0990000003" });
  teacherA = await S.login("معلم أ", "000001");
  teacherB = await S.login("معلم ب", "000002");
  student = await S.login("طالب", "000003");
});
after(async () => { if (S) await S.stop(); });

describe("curriculum structure", () => {
  test("admin builds modules and lessons with positions", async () => {
    assert.equal((await A("POST", "/curriculum/courses/1/modules", { title: "الوحدة 1: الأساسيات" })).body.id, 1);
    assert.equal((await A("POST", "/curriculum/courses/1/modules", { title: "الوحدة 2: الدوال", description: "وصف" })).body.id, 2);
    for (const t of ["مقدمة", "المتغيرات", "الشروط"]) {
      assert.equal((await A("POST", "/curriculum/modules/1/lessons", { title: t, durationMinutes: 15 })).status, 200);
    }
    await A("POST", "/curriculum/modules/2/lessons", { title: "تعريف دالة" });
    const c = (await A("GET", "/curriculum/courses/1")).body;
    assert.deepEqual(c.modules.map((m) => [m.title, m.position]), [["الوحدة 1: الأساسيات", 1], ["الوحدة 2: الدوال", 2]]);
    assert.deepEqual(c.modules[0].lessons.map((l) => [l.title, l.position, l.status]), [["مقدمة", 1, "draft"], ["المتغيرات", 2, "draft"], ["الشروط", 3, "draft"]]);
  });

  test("lesson fields are validated", async () => {
    assert.equal((await A("POST", "/curriculum/modules/1/lessons", { title: "" })).status, 400);
    assert.equal((await A("POST", "/curriculum/modules/1/lessons", { title: "x", durationMinutes: -3 })).status, 400);
    assert.equal((await A("POST", "/curriculum/modules/1/lessons", { title: "x", status: "live" })).status, 400);
    assert.equal((await A("POST", "/curriculum/modules/1/lessons", { title: "x", releaseMode: "scheduled" })).status, 400, "scheduled needs a date");
    assert.equal((await A("POST", "/curriculum/modules/1/lessons", { title: "x".repeat(201) })).status, 400);
    assert.equal((await A("PUT", "/curriculum/lessons/1", { availableAt: "tomorrow" })).status, 400);
  });

  test("reorder lessons and modules; incomplete or foreign order rejected", async () => {
    assert.equal((await A("POST", "/curriculum/modules/1/lessons/reorder", { order: [3, 1, 2] })).status, 200);
    let c = (await A("GET", "/curriculum/courses/1")).body;
    assert.deepEqual(c.modules[0].lessons.map((l) => l.title), ["الشروط", "مقدمة", "المتغيرات"]);
    assert.equal((await A("POST", "/curriculum/modules/1/lessons/reorder", { order: [3, 1] })).status, 400);
    assert.equal((await A("POST", "/curriculum/modules/1/lessons/reorder", { order: [3, 1, 4] })).status, 400, "lesson 4 is in another module");
    assert.equal((await A("POST", "/curriculum/modules/1/lessons/reorder", { order: [3, 3, 1] })).status, 400);
    assert.equal((await A("POST", "/curriculum/courses/1/modules/reorder", { order: [2, 1] })).status, 200);
    c = (await A("GET", "/curriculum/courses/1")).body;
    assert.deepEqual(c.modules.map((m) => m.id), [2, 1]);
    await A("POST", "/curriculum/courses/1/modules/reorder", { order: [1, 2] });
    await A("POST", "/curriculum/modules/1/lessons/reorder", { order: [1, 2, 3] });
  });

  test("edit, publish and move a lesson within the course only", async () => {
    assert.equal((await A("PUT", "/curriculum/lessons/1", { title: "مقدمة الكورس", status: "published", tags: "intro,basics" })).status, 200);
    assert.equal((await A("PUT", "/curriculum/lessons/3", { moduleId: 2 })).status, 200);
    let c = (await A("GET", "/curriculum/courses/1")).body;
    assert.deepEqual(c.modules[1].lessons.map((l) => l.title), ["تعريف دالة", "الشروط"]);
    assert.equal(c.modules[0].lessons[0].status, "published");
    // a module of another course is refused
    await A("POST", "/curriculum/courses/2/modules", { title: "وحدة رسم" }); // module 3, course 2
    assert.equal((await A("PUT", "/curriculum/lessons/3", { moduleId: 3 })).status, 400);
    const actions = (await A("GET", "/audit?limit=50")).body.map((x) => x.action);
    assert.ok(actions.includes("lms.lesson_release"));
  });

  test("archive keeps the lesson (restorable), hides it from the default view", async () => {
    assert.equal((await A("POST", "/curriculum/lessons/2/archive")).status, 200);
    let c = (await A("GET", "/curriculum/courses/1")).body;
    assert.ok(!c.modules[0].lessons.some((l) => l.id === 2));
    c = (await A("GET", "/curriculum/courses/1?includeArchived=1")).body;
    assert.ok(c.modules[0].lessons.find((l) => l.id === 2).archived_at);
    // archived lesson is not part of the reorder set
    assert.equal((await A("POST", "/curriculum/modules/1/lessons/reorder", { order: [1] })).status, 200);
    assert.equal((await A("POST", "/curriculum/lessons/2/restore")).status, 200);
    c = (await A("GET", "/curriculum/courses/1")).body;
    assert.deepEqual(c.modules[0].lessons.map((l) => l.id), [1, 2]);
  });

  test("archived module blocks new lessons; restore re-appends it", async () => {
    await A("POST", "/curriculum/modules/2/archive");
    assert.equal((await A("POST", "/curriculum/modules/2/lessons", { title: "x" })).status, 400);
    assert.equal((await A("GET", "/curriculum/courses/1")).body.modules.length, 1);
    assert.equal((await A("POST", "/curriculum/modules/2/restore")).status, 200);
    assert.equal((await A("GET", "/curriculum/courses/1")).body.modules.length, 2);
  });
});

describe("teacher authorization", () => {
  test("teacher sees only the courses of their classes", async () => {
    const list = (await T("GET", "/curriculum/courses")).body;
    assert.deepEqual(list.map((c) => c.id), [1]);
    assert.equal((await A("GET", "/curriculum/courses")).body.length, 2);
  });
  test("teacher can manage their course", async () => {
    assert.equal((await T("POST", "/curriculum/courses/1/modules", { title: "وحدة من المعلم" })).status, 200);
    assert.equal((await T("PUT", "/curriculum/lessons/1", { durationMinutes: 20 })).status, 200);
  });
  test("teacher cannot touch another teacher's course (by course, module, lesson id)", async () => {
    assert.equal((await T("GET", "/curriculum/courses/2")).status, 403);
    assert.equal((await T("POST", "/curriculum/courses/2/modules", { title: "x" })).status, 403);
    assert.equal((await T("PUT", "/curriculum/modules/3", { title: "hacked" })).status, 404);
    assert.equal((await T("POST", "/curriculum/modules/3/lessons", { title: "x" })).status, 404);
    assert.equal((await T("POST", "/curriculum/modules/3/archive")).status, 404);
    const b = await S.req("POST", "/curriculum/modules/3/lessons", { title: "درس رسم" }, teacherB);
    assert.equal(b.status, 200);
    assert.equal((await T("PUT", `/curriculum/lessons/${b.body.id}`, { title: "hacked" })).status, 404);
    assert.equal((await T("POST", "/curriculum/courses/2/modules/reorder", { order: [3] })).status, 403);
    assert.equal((await A("GET", "/curriculum/courses/2")).body.modules[0].title, "وحدة رسم");
  });
  test("teacher cannot publish a whole course (admin approval)", async () => {
    assert.equal((await T("POST", "/curriculum/courses/1/content-status", { contentStatus: "published" })).status, 403);
    assert.equal((await A("POST", "/curriculum/courses/1/content-status", { contentStatus: "published" })).status, 200);
    assert.equal((await A("GET", "/courses")).body.find((c) => c.id === 1).content_status, "published");
  });
  test("a teacher removed from the class loses access", async () => {
    await A("DELETE", "/classes/1/teachers/1");
    assert.equal((await T("GET", "/curriculum/courses/1")).status, 403);
    await A("POST", "/classes/1/teachers", { teacherId: 1 });
    assert.equal((await T("GET", "/curriculum/courses/1")).status, 200);
  });
  test("students and anonymous callers are refused", async () => {
    assert.equal((await S.req("GET", "/curriculum/courses", undefined, student)).status, 403);
    assert.equal((await S.req("GET", "/curriculum/courses")).status, 401);
  });
});

describe("attachments", () => {
  const pdf = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(2000, 0x20), Buffer.from("\n%%EOF")]);
  test("upload a PDF, list it, download it byte-identical", async () => {
    const r = await upload(admin, 1, "../../ملخص الدرس.pdf", pdf, "&title=" + encodeURIComponent("الملخص"));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const att = (await A("GET", "/curriculum/courses/1")).body.modules[0].lessons[0].attachments[0];
    assert.equal(att.title, "الملخص");
    assert.equal(att.originalName, "ملخص الدرس.pdf", "path components stripped");
    assert.equal(att.sizeBytes, pdf.length);
    const res = await fetch(`${S.base}/curriculum/attachments/${att.id}/download`, { headers: { Authorization: "Bearer " + admin } });
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-disposition"), /^attachment;/);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.ok(Buffer.from(await res.arrayBuffer()).equals(pdf));
    // stored under a random name inside DATA_DIR/attachments, never the user's name
    const files = fs.readdirSync(path.join(S.dataDir, "attachments"));
    assert.equal(files.length, 1);
    assert.match(files[0], /^[a-f0-9]{32}\.pdf$/);
  });
  test("the same file uploaded twice is not duplicated", async () => {
    const r = await upload(admin, 1, "copy.pdf", pdf);
    assert.equal(r.body.duplicate, true);
    assert.equal((await A("GET", "/curriculum/courses/1")).body.modules[0].lessons[0].attachments.length, 1);
    assert.equal(fs.readdirSync(path.join(S.dataDir, "attachments")).length, 1);
  });
  test("wrong extension, spoofed content, oversize and empty bodies are refused", async () => {
    assert.equal((await upload(admin, 1, "evil.exe", Buffer.from("MZ...."))).status, 400);
    assert.equal((await upload(admin, 1, "evil.html", Buffer.from("<script>"))).status, 400);
    assert.equal((await upload(admin, 1, "fake.pdf", Buffer.from("<html><script>alert(1)</script>"))).status, 400);
    assert.equal((await upload(admin, 1, "big.pdf", Buffer.concat([Buffer.from("%PDF-"), Buffer.alloc(1024 * 1024 + 10)]))).status, 413);
    assert.equal((await upload(admin, 1, "empty.pdf", Buffer.alloc(0))).status, 411);
    const left = fs.readdirSync(path.join(S.dataDir, "attachments"));
    assert.equal(left.length, 1, "no partial or rejected files left behind: " + left);
  });
  test("links: only http(s) accepted", async () => {
    assert.equal((await A("POST", "/curriculum/lessons/1/attachment-links", { title: "مرجع", url: "https://docs.python.org/3/" })).status, 200);
    assert.equal((await A("POST", "/curriculum/lessons/1/attachment-links", { title: "x", url: "javascript:alert(1)" })).status, 400);
    assert.equal((await A("POST", "/curriculum/lessons/1/attachment-links", { title: "x", url: "data:text/html,hi" })).status, 400);
  });
  test("teacher of another course cannot upload, download or archive here", async () => {
    const att = (await A("GET", "/curriculum/courses/1")).body.modules[0].lessons[0].attachments[0];
    assert.equal((await upload(teacherB, 1, "x.pdf", pdf)).status, 404);
    assert.equal((await S.req("GET", `/curriculum/attachments/${att.id}/download`, undefined, teacherB)).status, 404);
    assert.equal((await S.req("POST", `/curriculum/attachments/${att.id}/archive`, undefined, teacherB)).status, 404);
    assert.equal((await upload(student, 1, "x.pdf", pdf)).status, 403);
  });
  test("archive and restore an attachment", async () => {
    const att = (await A("GET", "/curriculum/courses/1")).body.modules[0].lessons[0].attachments[0];
    assert.equal((await T("POST", `/curriculum/attachments/${att.id}/archive`)).status, 200);
    assert.equal((await A("GET", "/curriculum/courses/1")).body.modules[0].lessons[0].attachments.length, 1, "only the link remains");
    assert.equal((await T("POST", `/curriculum/attachments/${att.id}/restore`)).status, 200);
    assert.equal((await A("GET", "/curriculum/courses/1")).body.modules[0].lessons[0].attachments.length, 2);
  });
});
