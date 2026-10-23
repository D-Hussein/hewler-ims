// LMS phase 8 — lesson questions/comments/replies, moderation, XSS safety, anti-spam,
// notifications. Uses several real accounts (two students, two teachers, admin).
const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const Database = require("better-sqlite3");
const { startServer } = require("./helpers");

let S, admin, teacher, otherTeacher, s1, s2, outsider;
const A = (m, p, b) => S.req(m, p, b, admin);
const today = new Date().toISOString().slice(0, 10);

before(async () => {
  S = await startServer();
  admin = await S.login("admin", S.adminPassword);
  await A("POST", "/courses", { name: "بايثون", fee: 1, deliveryMode: "online", contentStatus: "published" });
  await A("POST", "/courses", { name: "رسم", fee: 1, deliveryMode: "online", contentStatus: "published" });
  await A("POST", "/teachers", { name: "معلم", phone: "0990000001" });
  await A("POST", "/teachers", { name: "معلم رسم", phone: "0990000002" });
  await A("POST", "/classes", { name: "PY", courseId: 1, teacherId: 1 });
  await A("POST", "/classes", { name: "ART", courseId: 2, teacherId: 2 });
  for (const [n, p] of [["سالم", "0990000011"], ["ليلى", "0990000022"], ["غريب", "0990000033"]]) await A("POST", "/students", { name: n, phone: p });
  await A("POST", "/classes/1/students", { studentId: 1, enrolledAt: today });
  await A("POST", "/classes/1/students", { studentId: 2, enrolledAt: today });
  await A("POST", "/classes/2/students", { studentId: 3, enrolledAt: today });
  teacher = await S.login("معلم", "000001");
  otherTeacher = await S.login("معلم رسم", "000002");
  s1 = await S.login("سالم", "000011");
  s2 = await S.login("ليلى", "000022");
  outsider = await S.login("غريب", "000033");
  await A("POST", "/curriculum/courses/1/modules", { title: "و1", status: "published" });
  await A("POST", "/curriculum/modules/1/lessons", { title: "المتغيرات", status: "published" }); // 1 open
  await A("POST", "/curriculum/modules/1/lessons", { title: "مقفل", status: "published", releaseMode: "manual" }); // 2 locked
});
after(async () => { if (S) await S.stop(); });

const posts = (tok, lesson = 1) => S.req("GET", `/learn/lessons/${lesson}/posts`, undefined, tok);
let qid, privId;

describe("asking and answering", () => {
  test("student asks a question; the teacher is notified", async () => {
    const r = await S.req("POST", "/learn/lessons/1/posts", { kind: "question", body: "ما الفرق بين = و == ؟" }, s1);
    assert.equal(r.status, 200);
    qid = r.body.id;
    const n = (await S.req("GET", "/notifications", undefined, teacher)).body;
    assert.equal(n.unread, 1);
    assert.equal(n.items[0].type, "question.new");
    assert.equal((await S.req("GET", "/notifications", undefined, otherTeacher)).body.unread, 0, "teacher of another course not notified");
  });
  test("teacher sees it in the unanswered list, replies (from a second account), question becomes answered, student notified", async () => {
    const un = (await S.req("GET", "/discussions/unanswered", undefined, teacher)).body;
    assert.deepEqual(un.map((x) => x.id), [qid]);
    assert.deepEqual((await S.req("GET", "/discussions/unanswered", undefined, otherTeacher)).body, []);
    const r = await S.req("POST", "/discussions/lessons/1/posts", { parentId: qid, body: "= للإسناد و == للمقارنة" }, teacher);
    assert.equal(r.status, 200);
    const t = (await posts(s1)).body.find((x) => x.id === qid);
    assert.equal(t.status, "answered");
    assert.equal(t.replies[0].authorRole, "teacher");
    assert.equal(t.replies[0].body, "= للإسناد و == للمقارنة");
    const n = (await S.req("GET", "/notifications", undefined, s1)).body;
    assert.equal(n.items[0].type, "post.reply");
    assert.equal(n.items[0].link, "#/lesson/1");
    assert.deepEqual((await S.req("GET", "/discussions/unanswered", undefined, teacher)).body, []);
  });
  test("another student of the course sees course-visible threads and can reply", async () => {
    const t = (await posts(s2)).body.find((x) => x.id === qid);
    assert.ok(t);
    assert.equal(t.own, false);
    assert.equal(t.canEdit, false);
    assert.equal((await S.req("POST", "/learn/lessons/1/posts", { parentId: qid, body: "شكرًا، كان عندي نفس السؤال" }, s2)).status, 200);
    assert.equal((await S.req("GET", "/notifications", undefined, s1)).body.unread, 2, "author notified of the peer reply");
  });
  test("private questions are visible only to their author and staff", async () => {
    privId = (await S.req("POST", "/learn/lessons/1/posts", { kind: "question", visibility: "private", body: "سؤال خاص عن درجتي" }, s1)).body.id;
    assert.ok(!(await posts(s2)).body.some((x) => x.id === privId));
    assert.ok((await posts(s1)).body.some((x) => x.id === privId));
    assert.ok((await S.req("GET", "/discussions/lessons/1/posts", undefined, teacher)).body.some((x) => x.id === privId));
    assert.equal((await S.req("POST", "/learn/lessons/1/posts", { parentId: privId, body: "تطفل" }, s2)).status, 404, "cannot reply to an invisible thread");
  });
  test("the author can resolve their question", async () => {
    assert.equal((await S.req("POST", `/learn/posts/${qid}/resolve`, {}, s1)).status, 200);
    assert.equal((await posts(s1)).body.find((x) => x.id === qid).status, "resolved");
    assert.equal((await S.req("POST", `/learn/posts/${qid}/resolve`, {}, s2)).status, 403);
  });
});

describe("permissions", () => {
  test("no discussion on locked lessons, other courses, or for outsiders", async () => {
    assert.equal((await posts(s1, 2)).status, 403);
    assert.equal((await S.req("POST", "/learn/lessons/2/posts", { kind: "comment", body: "x" }, s1)).status, 403);
    assert.equal((await posts(outsider)).status, 404);
    assert.equal((await S.req("POST", "/learn/lessons/1/posts", { kind: "comment", body: "x" }, outsider)).status, 404);
    assert.equal((await S.req("GET", "/discussions/lessons/1/posts", undefined, otherTeacher)).status, 404);
    assert.equal((await S.req("GET", "/discussions/lessons/1", undefined, otherTeacher)).status, 404);
    assert.equal((await S.req("GET", "/discussions/lessons/1", undefined, teacher)).body.courseName, "بايثون");
    assert.equal((await S.req("DELETE", `/discussions/posts/${qid}`, undefined, otherTeacher)).status, 404);
    assert.equal((await S.req("GET", "/discussions/unanswered", undefined, s1)).status, 403);
  });
  test("students edit/delete only their own posts; edits keep the previous text", async () => {
    assert.equal((await S.req("PUT", `/learn/posts/${qid}`, { body: "تعديل خبيث" }, s2)).status, 403);
    assert.equal((await S.req("DELETE", `/learn/posts/${qid}`, undefined, s2)).status, 403);
    assert.equal((await S.req("PUT", `/learn/posts/${qid}`, { body: "ما الفرق بين = و == في بايثون؟" }, s1)).status, 200);
    const t = (await posts(s1)).body.find((x) => x.id === qid);
    assert.ok(t.editedAt);
    const db = new Database(path.join(S.dataDir, "institute.db"), { readonly: true });
    const rev = db.prepare("SELECT body FROM lesson_post_revisions WHERE post_id = ?").all(qid);
    db.close();
    assert.deepEqual(rev.map((r) => r.body), ["ما الفرق بين = و == ؟"]);
    // a teacher cannot rewrite a student's words, only moderate (delete)
    assert.equal((await S.req("PUT", `/discussions/posts/${qid}`, { body: "x" }, teacher)).status, 403);
  });
  test("teacher pins and moderates; moderation is audited with the removed text", async () => {
    const spam = (await S.req("POST", "/learn/lessons/1/posts", { kind: "comment", body: "إعلان مزعج" }, s2)).body.id;
    assert.equal((await S.req("POST", `/discussions/posts/${qid}/pin`, { pinned: true }, teacher)).status, 200);
    assert.equal((await posts(s2)).body[0].id, qid, "pinned first");
    assert.equal((await S.req("DELETE", `/discussions/posts/${spam}`, undefined, teacher)).status, 200);
    assert.ok(!(await posts(s2)).body.some((x) => x.id === spam));
    const entry = (await A("GET", "/audit?limit=20")).body.find((x) => x.action === "lms.post_moderate");
    assert.ok(entry);
    const detail = (await A("GET", "/audit/" + entry.id)).body;
    assert.match(JSON.stringify(detail), /إعلان مزعج/);
  });
  test("a deleted thread with replies keeps the replies and hides its own text", async () => {
    assert.equal((await S.req("DELETE", `/learn/posts/${qid}`, undefined, s1)).status, 200);
    const t = (await posts(s2)).body.find((x) => x.id === qid);
    assert.deepEqual([t.deleted, t.body, t.authorName], [true, null, null]);
    assert.equal(t.replies.length, 2);
    assert.equal((await S.req("POST", "/learn/lessons/1/posts", { parentId: qid, body: "x" }, s2)).status, 400);
  });
});

describe("content safety and anti-spam", () => {
  test("HTML/script is stored as plain text and returned verbatim for escaped rendering", async () => {
    const evil = '<img src=x onerror="alert(1)"><script>alert(2)</script>';
    const id = (await S.req("POST", "/learn/lessons/1/posts", { kind: "comment", body: evil }, s2)).body.id;
    const p = (await posts(s1)).body.find((x) => x.id === id);
    assert.equal(p.body, evil, "never transformed into markup server-side; the UI renders it through esc()");
    assert.equal(typeof p.body, "string");
  });
  test("validation: empty, oversize, unknown kind, control characters", async () => {
    assert.equal((await S.req("POST", "/learn/lessons/1/posts", { kind: "comment", body: "   " }, s2)).status, 400);
    assert.equal((await S.req("POST", "/learn/lessons/1/posts", { kind: "comment", body: "x".repeat(2001) }, s2)).status, 400);
    assert.equal((await S.req("POST", "/learn/lessons/1/posts", { kind: "announcement", body: "x" }, s2)).status, 400);
    const id = (await S.req("POST", "/learn/lessons/1/posts", { kind: "comment", body: "سطر\u0000مخفي\u0007" }, s1)).body.id;
    assert.equal((await posts(s1)).body.find((x) => x.id === id).body, "سطرمخفي");
  });
  test("duplicate text and floods are rejected (429)", async () => {
    assert.equal((await S.req("POST", "/learn/lessons/1/posts", { kind: "comment", body: "مكرر" }, s1)).status, 200);
    assert.equal((await S.req("POST", "/learn/lessons/1/posts", { kind: "comment", body: "مكرر" }, s1)).status, 429);
    let last;
    for (let i = 0; i < 6; i++) last = await S.req("POST", "/learn/lessons/1/posts", { kind: "comment", body: "رسالة " + i }, s1);
    assert.equal(last.status, 429);
  });
});

describe("notifications", () => {
  test("own notifications only; mark one / all as read", async () => {
    const n = (await S.req("GET", "/notifications", undefined, s1)).body;
    assert.ok(n.unread >= 2);
    const theirs = (await S.req("GET", "/notifications", undefined, teacher)).body.items[0].id;
    assert.equal((await S.req("POST", `/notifications/${theirs}/read`, {}, s1)).status, 404, "cannot touch another user's notification");
    assert.equal((await S.req("POST", `/notifications/${n.items[0].id}/read`, {}, s1)).status, 200);
    assert.equal((await S.req("GET", "/notifications", undefined, s1)).body.unread, n.unread - 1);
    await S.req("POST", "/notifications/read-all", {}, s1);
    assert.equal((await S.req("GET", "/notifications", undefined, s1)).body.unread, 0);
    assert.equal((await S.req("GET", "/notifications")).status, 401);
  });
  test("grading a quiz notifies the student", async () => {
    const qz = (await A("POST", "/quizzes", { courseId: 1, title: "قصير", status: "published" })).body.id;
    const q = (await A("POST", `/quizzes/${qz}/questions`, { type: "true_false", prompt: "صح؟", correct: true })).body.id;
    const a = (await S.req("POST", `/learn/quizzes/${qz}/start`, {}, s2)).body.attempt.id;
    await S.req("POST", `/learn/attempts/${a}/submit`, { answers: { [q]: true } }, s2);
    // auto-graded quizzes have no manual grading step; add a text question flow
    const qz2 = (await A("POST", "/quizzes", { courseId: 1, title: "مقالي", status: "published" })).body.id;
    const tq = (await A("POST", `/quizzes/${qz2}/questions`, { type: "text", prompt: "اشرح" })).body.id;
    const a2 = (await S.req("POST", `/learn/quizzes/${qz2}/start`, {}, s2)).body.attempt.id;
    await S.req("POST", `/learn/attempts/${a2}/submit`, { answers: { [tq]: "شرح" } }, s2);
    await S.req("POST", `/quizzes/attempts/${a2}/grade`, { grades: { [tq]: { points: 1 } } }, teacher);
    const n = (await S.req("GET", "/notifications", undefined, s2)).body;
    assert.equal(n.items[0].type, "quiz.graded");
    assert.match(n.items[0].body, /100%/);
  });
});
