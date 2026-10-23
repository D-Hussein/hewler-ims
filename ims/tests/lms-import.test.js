// LMS phase 3 — bulk curriculum import (CSV / JSON): preview, validation, atomicity,
// idempotent re-import, draft-by-default.
const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { startServer } = require("./helpers");

let S, admin, teacher, otherTeacher;
const A = (m, p, b) => S.req(m, p, b, admin);

const CSV = [
  "module_key,module_title,module_description,lesson_key,lesson_title,lesson_description,duration_minutes,release_mode,available_at,tags,link_title,link_url",
  'm1,الوحدة 1,"أساسيات, ومقدمة",l1,مقدمة,"درس ""تمهيدي""",10,,,intro,التوثيق,https://docs.python.org/3/',
  "m1,الوحدة 1,,l2,المتغيرات,,15,immediate,,,,",
  "m1,الوحدة 1,,l3,الشروط,,20,scheduled,2030-01-01T09:00:00+03:00,,,",
  "m2,الوحدة 2,,l1,الدوال,,25,after_previous,,,,",
].join("\r\n");

async function counts(courseId) {
  const c = (await A("GET", `/curriculum/courses/${courseId}?includeArchived=1`)).body;
  return { modules: c.modules.length, lessons: c.modules.reduce((s, m) => s + m.lessons.length, 0), c };
}

before(async () => {
  S = await startServer();
  admin = await S.login("admin", S.adminPassword);
  await A("POST", "/courses", { name: "بايثون", fee: 10, deliveryMode: "online" }); // 1
  await A("POST", "/courses", { name: "رسم", fee: 10, deliveryMode: "online" });    // 2
  await A("POST", "/teachers", { name: "معلم", phone: "0990000001" });
  await A("POST", "/teachers", { name: "معلم آخر", phone: "0990000002" });
  await A("POST", "/classes", { name: "PY", courseId: 1, teacherId: 1 });
  await A("POST", "/classes", { name: "ART", courseId: 2, teacherId: 2 });
  teacher = await S.login("معلم", "000001");
  otherTeacher = await S.login("معلم آخر", "000002");
});
after(async () => { if (S) await S.stop(); });

describe("curriculum import", () => {
  test("preview reports the plan and writes nothing", async () => {
    const r = await S.req("POST", "/curriculum/courses/1/import/preview", { format: "csv", content: CSV }, teacher);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.dryRun, true);
    assert.deepEqual(r.body.modules, { created: 2, updated: 0, skipped: 0 });
    assert.deepEqual(r.body.lessons, { created: 4, updated: 0, skipped: 0 });
    assert.deepEqual(r.body.links, { created: 1, skipped: 0 });
    assert.deepEqual(await counts(1).then((c) => [c.modules, c.lessons]), [0, 0]);
  });

  test("commit imports as drafts, in file order, manual release by default", async () => {
    const r = await S.req("POST", "/curriculum/courses/1/import/commit", { format: "csv", content: CSV }, teacher);
    assert.equal(r.status, 200);
    const { c } = await counts(1);
    assert.deepEqual(c.modules.map((m) => [m.title, m.position, m.status]), [["الوحدة 1", 1, "draft"], ["الوحدة 2", 2, "draft"]]);
    const l = c.modules[0].lessons;
    assert.deepEqual(l.map((x) => [x.title, x.position, x.status, x.release_mode]), [
      ["مقدمة", 1, "draft", "manual"], ["المتغيرات", 2, "draft", "immediate"], ["الشروط", 3, "draft", "scheduled"],
    ]);
    assert.equal(l[0].manually_unlocked, 0, "imported lessons stay locked");
    assert.equal(l[0].description, 'درس "تمهيدي"');
    assert.equal(c.modules[0].description, "أساسيات, ومقدمة");
    assert.equal(l[2].available_at, "2030-01-01T06:00:00.000Z", "stored in UTC");
    assert.equal(l[0].attachments[0].url, "https://docs.python.org/3/");
    assert.equal(c.modules[1].lessons[0].release_mode, "after_previous");
    const actions = (await A("GET", "/audit?limit=20")).body.map((x) => x.action);
    assert.ok(actions.includes("lms.import"));
  });

  test("re-importing the same file creates no duplicates", async () => {
    const r = await S.req("POST", "/curriculum/courses/1/import/commit", { format: "csv", content: CSV }, teacher);
    assert.deepEqual(r.body.modules, { created: 0, updated: 2, skipped: 0 });
    assert.deepEqual(r.body.lessons, { created: 0, updated: 4, skipped: 0 });
    assert.deepEqual(r.body.links, { created: 0, skipped: 1 });
    assert.deepEqual(await counts(1).then((c) => [c.modules, c.lessons]), [2, 4]);
  });

  test("published and archived lessons are never modified by an import", async () => {
    const { c } = await counts(1);
    const [intro, vars] = c.modules[0].lessons;
    await A("PUT", `/curriculum/lessons/${intro.id}`, { status: "published", title: "مقدمة (معدلة)" });
    await A("POST", `/curriculum/lessons/${vars.id}/archive`);
    const r = await S.req("POST", "/curriculum/courses/1/import/commit", { format: "csv", content: CSV }, teacher);
    assert.equal(r.body.lessons.skipped, 2);
    const after2 = (await counts(1)).c.modules[0].lessons;
    assert.equal(after2.find((x) => x.id === intro.id).title, "مقدمة (معدلة)");
    assert.ok(after2.find((x) => x.id === vars.id).archived_at, "archived lesson not resurrected");
    await A("POST", `/curriculum/lessons/${vars.id}/restore`);
  });

  test("an invalid file is rejected with every error listed and writes nothing", async () => {
    const before2 = await counts(1);
    const bad = [
      "module_key,module_title,lesson_key,lesson_title,duration_minutes,release_mode,available_at,link_url,link_title",
      "m9,وحدة جديدة,a,درس صالح,5,,,,",
      "m9,وحدة جديدة,b,,5,,,,",                                   // missing lesson title
      "m9,وحدة جديدة,c,مدة سالبة,-4,,,,",                         // bad duration
      "m9,وحدة جديدة,d,بلا منطقة,5,scheduled,2030-01-01T09:00,,",  // no timezone
      "m9,وحدة جديدة,a,مكرر,5,,,,",                               // duplicate key
      "m9,وحدة جديدة,e,رابط خطير,5,,,javascript:alert(1),x",      // bad link
      "m9,وحدة جديدة,f,وضع غريب,5,sometimes,,,",                 // bad release mode
    ].join("\n");
    const r = await S.req("POST", "/curriculum/courses/1/import/commit", { format: "csv", content: bad }, teacher);
    assert.equal(r.status, 400);
    assert.ok(r.body.errors.length >= 6, JSON.stringify(r.body.errors));
    const after2 = await counts(1);
    assert.deepEqual([after2.modules, after2.lessons], [before2.modules, before2.lessons], "nothing partially written");
  });

  test("structural problems are caught", async () => {
    const cases = [
      ["csv", "lesson_title\nx"],                                      // missing module_title column
      ["csv", "module_title,lesson_title,evil_column\na,b,c"],         // unknown column
      ["csv", 'module_title,lesson_title\n"unterminated,b'],            // broken quoting
      ["csv", "module_title,lesson_title\nA,1\nB,1\nA,2"],              // module rows not contiguous
      ["csv", "module_title,lesson_title"],                            // header only
      ["json", "{not json"],
      ["json", JSON.stringify({ modules: "x" })],
      ["xml", "<a/>"],
      ["csv", ""],
      ["csv", "module_key,module_title,lesson_title\n../../etc,A,b"],  // unsafe key
    ];
    for (const [format, content] of cases) {
      const r = await S.req("POST", "/curriculum/courses/1/import/preview", { format, content }, teacher);
      assert.equal(r.status, 400, `${format}: ${content} → ${JSON.stringify(r.body)}`);
    }
  });

  test("JSON format with explicit publish", async () => {
    const doc = { modules: [{ key: "js1", title: "وحدة JSON", lessons: [
      { key: "a", title: "أ", releaseMode: "immediate", links: [{ title: "مرجع", url: "https://example.com/a" }] },
      { key: "b", title: "ب" },
    ] }] };
    const r = await A("POST", "/curriculum/courses/2/import/commit", { format: "json", content: JSON.stringify(doc), publish: true });
    assert.equal(r.status, 200);
    const m = (await counts(2)).c.modules[0];
    assert.equal(m.status, "published");
    assert.deepEqual(m.lessons.map((l) => [l.status, l.release_mode]), [["published", "immediate"], ["published", "manual"]]);
  });

  test("video_url column links YouTube/Vimeo videos idempotently; other links refused", async () => {
    const csv = "module_key,module_title,lesson_key,lesson_title,video_url\nv1,فيديوهات,a,أ,https://youtu.be/dQw4w9WgXcQ\nv1,فيديوهات,b,ب,https://vimeo.com/123456789";
    let r = await A("POST", "/curriculum/courses/1/import/commit", { format: "csv", content: csv });
    assert.deepEqual(r.body.videos, { linked: 2, unchanged: 0 });
    r = await A("POST", "/curriculum/courses/1/import/commit", { format: "csv", content: csv });
    assert.deepEqual(r.body.videos, { linked: 0, unchanged: 2 });
    const m = (await counts(1)).c.modules.find((x) => x.title === "فيديوهات");
    assert.deepEqual(m.lessons.map((l) => [l.video.provider, l.video.externalId, l.video.status]), [["youtube", "dQw4w9WgXcQ", "ready"], ["vimeo", "123456789", "ready"]]);
    const bad = "module_title,lesson_title,video_url\nA,b,https://evil.example/v.mp4";
    assert.equal((await A("POST", "/curriculum/courses/1/import/preview", { format: "csv", content: bad })).status, 400);
  });

  test("size and count limits", async () => {
    const huge = "module_title,lesson_title\n" + Array.from({ length: 1001 }, (_, i) => `A,L${i}`).join("\n");
    assert.equal((await A("POST", "/curriculum/courses/1/import/preview", { format: "csv", content: huge })).status, 400);
  });

  test("import is limited to courses the user manages", async () => {
    assert.equal((await S.req("POST", "/curriculum/courses/2/import/commit", { format: "csv", content: CSV }, teacher)).status, 403);
    assert.equal((await S.req("POST", "/curriculum/courses/1/import/preview", { format: "csv", content: CSV }, otherTeacher)).status, 403);
  });
});
