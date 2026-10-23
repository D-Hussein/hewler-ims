// LMS phase 9 — live lessons. Manual-link mode is tested end to end for real; the
// automatic Google Meet mode runs against a LOCAL MOCK of Google's APIs
// (tests/mocks/google.js) and is therefore NOT proof of the real integration.
const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { startServer } = require("./helpers");
const { startMockGoogle } = require("./mocks/google");

const inMin = (m) => new Date(Date.now() + m * 60000).toISOString();
const today = new Date().toISOString().slice(0, 10);
const yesterday = new Date(Date.now() - 86400e3).toISOString().slice(0, 10);
const MEET = "https://meet.google.com/abc-defg-hij";

describe("manual link mode", () => {
  let S, admin, t1, t2, s1, s2, s3, s4, s5;
  const A = (m, p, b) => S.req(m, p, b, admin);
  const T1 = (m, p, b) => S.req(m, p, b, t1);
  let soon, later, started;
  before(async () => {
    S = await startServer({ LIVE_REMINDER_INTERVAL_MS: "300", LIVE_REMINDER_MINUTES: "60" });
    admin = await S.login("admin", S.adminPassword);
    await A("POST", "/courses", { name: "إنجليزي", fee: 1 });                         // 1 (on-site)
    await A("POST", "/courses", { name: "رسم", fee: 1, deliveryMode: "online" });     // 2
    await A("POST", "/teachers", { name: "معلم أ", phone: "0990000001" });
    await A("POST", "/teachers", { name: "معلم ب", phone: "0990000002" });
    await A("POST", "/classes", { name: "A", courseId: 1, teacherId: 1 }); // 1
    await A("POST", "/classes", { name: "B", courseId: 1, teacherId: 2 }); // 2
    await A("POST", "/classes", { name: "C", courseId: 2 });               // 3
    for (const [n, p] of [["س1", "0990000011"], ["س2", "0990000012"], ["س3", "0990000013"], ["س4", "0990000014"], ["س5", "0990000015"]]) await A("POST", "/students", { name: n, phone: p });
    await A("POST", "/classes/1/students", { studentId: 1, enrolledAt: today });
    await A("POST", "/classes/1/students", { studentId: 2, enrolledAt: today });
    await A("POST", "/classes/2/students", { studentId: 3, enrolledAt: today });
    await A("POST", "/classes/3/students", { studentId: 4, enrolledAt: today });
    await A("POST", "/classes/1/students", { studentId: 5, enrolledAt: "2020-01-01" });
    await A("POST", "/classes/1/students/5/withdraw", { withdrawnAt: yesterday });
    [t1, t2] = [await S.login("معلم أ", "000001"), await S.login("معلم ب", "000002")];
    [s1, s2, s3, s4, s5] = await Promise.all(["11", "12", "13", "14", "15"].map((x, i) => S.login("س" + (i + 1), "0000" + x)));
  });
  after(async () => { if (S) await S.stop(); });

  test("teacher schedules a lesson for their class; link must be a real Meet link", async () => {
    for (const bad of ["https://evil.example/abc-defg-hij", "http://meet.google.com/abc-defg-hij", "https://meet.google.com/abc", "javascript:alert(1)", ""]) {
      assert.equal((await T1("POST", "/live", { courseId: 1, classId: 1, title: "x", startsAt: inMin(5), meetUrl: bad })).status, 400, bad);
    }
    const r = await T1("POST", "/live", { courseId: 1, classId: 1, title: "محادثة مباشرة", description: "افتح الكاميرا", startsAt: inMin(5), durationMinutes: 45, meetUrl: MEET + "?authuser=0" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    soon = r.body.id;
    assert.deepEqual([r.body.meetUrl, r.body.eligibleCount, r.body.joinState], [MEET, 2, "open"]);
    later = (await T1("POST", "/live", { courseId: 1, classId: 1, title: "لاحقًا", startsAt: inMin(180), meetUrl: MEET })).body.id;
  });
  test("a teacher cannot schedule for another teacher's class or the whole course; admin can", async () => {
    assert.equal((await T1("POST", "/live", { courseId: 1, classId: 2, title: "x", startsAt: inMin(5), meetUrl: MEET })).status, 403);
    assert.equal((await T1("POST", "/live", { courseId: 1, title: "x", startsAt: inMin(5), meetUrl: MEET })).status, 403);
    assert.equal((await T1("POST", "/live", { courseId: 1, classId: 3, title: "x", startsAt: inMin(5), meetUrl: MEET })).status, 400, "class of another course");
    const r = await A("POST", "/live", { courseId: 1, title: "للجميع", startsAt: inMin(-10), durationMinutes: 60, meetUrl: MEET });
    assert.equal(r.body.eligibleCount, 3, "course-wide: classes A and B, withdrawn student excluded");
    started = r.body.id;
    assert.equal((await S.req("GET", `/live/${soon}/attendance`, undefined, t2)).status, 404);
    assert.equal((await S.req("POST", "/live", { courseId: 1, classId: 1, title: "x", startsAt: inMin(5), meetUrl: MEET }, s1)).status, 403);
  });
  test("only eligible students see the lesson; the link only inside the join window", async () => {
    const mine = (await S.req("GET", "/learn/live", undefined, s1)).body;
    const a = mine.find((x) => x.id === soon);
    const b = mine.find((x) => x.id === later);
    assert.deepEqual([a.joinState, a.meetUrl], ["open", MEET]);
    assert.deepEqual([b.joinState, b.meetUrl], ["not_yet", null]);
    assert.ok(!(await S.req("GET", "/learn/live", undefined, s3)).body.some((x) => x.id === soon), "other class");
    assert.deepEqual((await S.req("GET", "/learn/live", undefined, s4)).body, [], "other course");
    assert.deepEqual((await S.req("GET", "/learn/live", undefined, s5)).body, [], "withdrawn");
    assert.ok((await S.req("GET", "/learn/live", undefined, s3)).body.some((x) => x.id === started), "course-wide reaches class B");
  });
  test("join endpoint: link + join log for eligible inside the window; refused otherwise", async () => {
    const r = await S.req("POST", `/learn/live/${soon}/join`, {}, s1);
    assert.deepEqual([r.status, r.body.meetUrl], [200, MEET]);
    assert.equal((await S.req("POST", `/learn/live/${later}/join`, {}, s1)).status, 409);
    assert.equal((await S.req("POST", `/learn/live/${soon}/join`, {}, s3)).status, 404);
    assert.equal((await S.req("POST", `/learn/live/${soon}/join`, {}, s5)).status, 404);
    assert.equal((await S.req("GET", "/learn/live", undefined, t1)).status, 403);
  });
  test("students were notified of the new lesson; others were not", async () => {
    assert.ok((await S.req("GET", "/notifications", undefined, s1)).body.items.some((n) => n.type === "live.new"));
    assert.ok(!(await S.req("GET", "/notifications", undefined, s4)).body.items.some((n) => n.type === "live.new"));
  });
  test("a reminder is sent once, shortly before the start", async () => {
    await new Promise((r) => setTimeout(r, 1200));
    const n = (await S.req("GET", "/notifications", undefined, s2)).body.items.filter((x) => x.type === "live.reminder");
    assert.equal(n.length, 1, "exactly one reminder for the session starting in 5 minutes");
  });
  test("rescheduling updates the time, notifies, resets the reminder and is audited", async () => {
    const r = await T1("PUT", `/live/${later}`, { startsAt: inMin(240), durationMinutes: 30 });
    assert.equal(r.status, 200);
    assert.ok((await S.req("GET", "/notifications", undefined, s1)).body.items.some((n) => n.type === "live.rescheduled"));
    assert.ok((await A("GET", "/audit?limit=30")).body.some((x) => x.action === "live.reschedule"));
    assert.equal((await T1("PUT", `/live/${later}`, { meetUrl: "https://zoom.us/j/1" })).status, 400);
  });
  test("cancelling hides the link everywhere and notifies", async () => {
    const r = await T1("POST", `/live/${soon}/cancel`);
    assert.equal(r.body.status, "cancelled");
    const v = (await S.req("GET", "/learn/live", undefined, s1)).body.find((x) => x.id === soon);
    assert.deepEqual([v.joinState, v.meetUrl], ["cancelled", null]);
    assert.equal((await S.req("POST", `/learn/live/${soon}/join`, {}, s1)).status, 409);
    assert.ok((await S.req("GET", "/notifications", undefined, s2)).body.items.some((n) => n.type === "live.cancelled"));
    assert.equal((await T1("PUT", `/live/${soon}`, { title: "x" })).status, 400);
  });
  test("manual attendance: only after start, only eligible students, valid statuses", async () => {
    assert.equal((await T1("PUT", `/live/${later}/attendance`, { records: { 1: "present" } })).status, 400, "not started yet");
    assert.equal((await A("PUT", `/live/${started}/attendance`, { records: { 4: "present" } })).status, 400, "not eligible");
    assert.equal((await A("PUT", `/live/${started}/attendance`, { records: { 1: "here" } })).status, 400);
    await S.req("POST", `/learn/live/${started}/join`, {}, s1);
    assert.equal((await A("PUT", `/live/${started}/attendance`, { records: { 1: "present", 2: "absent", 3: "late" } })).status, 200);
    const a = (await A("GET", `/live/${started}/attendance`)).body;
    const byName = Object.fromEntries(a.students.map((x) => [x.name, x]));
    assert.deepEqual([byName["س1"].status, byName["س2"].status, byName["س3"].status], ["present", "absent", "late"]);
    assert.ok(byName["س1"].openedLinkAt, "join evidence shown");
    assert.equal(byName["س2"].openedLinkAt, null);
    assert.equal((await S.req("GET", "/learn/live", undefined, s1)).body.find((x) => x.id === started).attendance, "present");
  });
  test("google mode is refused when not configured", async () => {
    assert.equal((await A("GET", "/live/google-status")).body.configured, false);
    assert.equal((await A("POST", "/live", { courseId: 1, title: "x", startsAt: inMin(60), mode: "google" })).status, 400);
  });
});

describe("integrated Google Meet mode (MOCK)", () => {
  let S, G, admin;
  const A = (m, p, b) => S.req(m, p, b, admin);
  before(async () => {
    G = await startMockGoogle();
    S = await startServer(G.env);
    admin = await S.login("admin", S.adminPassword);
    await A("POST", "/courses", { name: "x", fee: 1 });
    await A("POST", "/classes", { name: "A", courseId: 1 });
    await A("POST", "/students", { name: "طالب", phone: "0990000099" });
    await A("POST", "/classes/1/students", { studentId: 1, enrolledAt: today });
  });
  after(async () => { if (S) await S.stop(); if (G) await G.close(); });

  let id;
  test("creates the Calendar event with a hangoutsMeet conference and stores the link", async () => {
    assert.equal((await A("GET", "/live/google-status")).body.configured, true);
    const r = await A("POST", "/live", { courseId: 1, classId: 1, title: "درس تلقائي", startsAt: inMin(30), durationMinutes: 60, mode: "google", timezone: "Asia/Damascus" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    id = r.body.id;
    assert.match(r.body.meetUrl, /^https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}$/);
    const tokenReq = G.state.requests.find((x) => x.path === "/token");
    assert.match(tokenReq.body, /grant_type=refresh_token/);
    const create = G.state.requests.find((x) => x.method === "POST" && x.path.endsWith("/events"));
    assert.equal(create.query.conferenceDataVersion, "1");
    assert.match(create.headers.authorization, /^Bearer at-/);
    const body = JSON.parse(create.body);
    assert.equal(body.start.timeZone, "Asia/Damascus");
    assert.equal(body.attendees, undefined, "no student data is sent to Google");
    assert.ok(!create.body.includes("طالب"));
    const raw = JSON.stringify(r.body);
    assert.ok(!raw.includes("test-secret") && !raw.includes("good-refresh"));
  });
  test("pending conference creation is read back", async () => {
    G.state.pendingConference = true;
    const r = await A("POST", "/live", { courseId: 1, classId: 1, title: "معلّق", startsAt: inMin(90), mode: "google" });
    G.state.pendingConference = false;
    assert.ok(r.body.meetUrl);
    assert.ok(G.state.requests.some((x) => x.method === "GET" && x.path.includes("/events/")));
  });
  test("reschedule patches the event; a revoked access token is refreshed transparently", async () => {
    G.state.revokeOnce = true;
    const before = G.state.tokensIssued;
    const r = await A("PUT", `/live/${id}`, { startsAt: inMin(120) });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(G.state.tokensIssued, before + 1);
    assert.ok(G.state.requests.some((x) => x.method === "PATCH"));
  });
  test("Google outage → 502 retryable and nothing is saved", async () => {
    const count = (await A("GET", "/live")).body.length;
    G.state.failNext = 1;
    const r = await A("POST", "/live", { courseId: 1, classId: 1, title: "فشل", startsAt: inMin(30), mode: "google" });
    assert.deepEqual([r.status, r.body.retryable], [502, true]);
    assert.equal((await A("GET", "/live")).body.length, count);
  });
  test("cancel deletes the event; if Google is down the lesson is still cancelled with a warning", async () => {
    let r = await A("POST", `/live/${id}/cancel`);
    assert.equal(r.body.status, "cancelled");
    assert.ok(G.state.requests.some((x) => x.method === "DELETE"));
    const other = (await A("POST", "/live", { courseId: 1, classId: 1, title: "ب", startsAt: inMin(30), mode: "google" })).body.id;
    G.state.deleteFails = true;
    r = await A("POST", `/live/${other}/cancel`);
    G.state.deleteFails = false;
    assert.equal(r.body.status, "cancelled");
    assert.ok(r.body.googleWarning);
  });
  test("an invalid refresh token is reported as non-retryable without leaking secrets", async () => {
    const S2 = await startServer({ ...G.env, GOOGLE_REFRESH_TOKEN: "revoked-token" });
    try {
      const adm = await S2.login("admin", S2.adminPassword);
      await S2.req("POST", "/courses", { name: "x", fee: 1 }, adm);
      const r = await S2.req("POST", "/live", { courseId: 1, title: "x", startsAt: inMin(30), mode: "google" }, adm);
      assert.deepEqual([r.status, r.body.retryable], [502, false]);
      assert.ok(!JSON.stringify(r.body).includes("revoked-token") && !S2.output().includes("revoked-token") && !S2.output().includes("test-secret"));
    } finally { await S2.stop(); }
  });
});
