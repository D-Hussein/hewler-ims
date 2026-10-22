// Regression suite — run with `npm test`.
//
// Covers every feature built so far and every bug fixed during the audit phases. Each
// expectation encodes a business rule; if a change makes one fail, that change altered
// behaviour the institute relies on — fix the change, not the test, unless the rule
// itself was deliberately changed.
//
// Students enrol on the 1st of the CURRENT month, so exactly one full month is billed
// and every amount below is deterministic regardless of the date the suite runs.
const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { startServer, currentMonth } = require("./helpers");

let S, admin;
const M = currentMonth();
const prevMonthDay = (() => { const d = new Date(M + "-01T00:00:00Z"); d.setUTCDate(0); return d.toISOString().slice(0, 10); })();

before(async () => {
  S = await startServer();
  admin = await S.login("admin", S.adminPassword);
  const a = (m, p, b) => S.req(m, p, b, admin);
  await a("POST", "/auth/users", { username: "staff1", password: "staffpass1", name: "موظف", role: "staff" });
  await a("POST", "/courses", { name: "إنجليزي", fee: 40, feeType: "monthly" });      // 1
  await a("POST", "/courses", { name: "برمجة", fee: 60, feeType: "monthly" });        // 2
  await a("POST", "/courses", { name: "حاسوب", fee: 150, feeType: "one_time" });      // 3
  await a("POST", "/classes", { name: "EN", courseId: 1, room: "101" });             // 1
  await a("POST", "/classes", { name: "PR", courseId: 2, room: "204" });             // 2
  await a("POST", "/classes", { name: "PC", courseId: 3, room: "305" });             // 3
  await a("POST", "/teachers", { name: "أحمد", phone: "07700000033" });              // 1
  await a("POST", "/classes/1/teachers", { teacherId: 1 });
  await a("POST", "/students", { name: "سالم", phone: "07700000011", notes: "ملاحظة المكتب", discountType: "percent", discountValue: 25, discountScope: "always" }); // 1
  await a("POST", "/students", { name: "ليلى", phone: "07700000022" });            // 2
  for (const s of [1, 2]) for (const c of [1, 2, 3]) await a("POST", `/classes/${c}/students`, { studentId: s, enrolledAt: `${M}-01` });
});
after(async () => { if (S) await S.stop(); });

const A = (m, p, b) => S.req(m, p, b, admin);
const due = async (id) => (await A("GET", "/students/" + id)).body.due;

describe("billing & discounts", () => {
  test("general 25% discount: 30 + 45 + 112.5", async () => assert.equal(await due(1), 187.5));
  test("no discount: 40 + 60 + 150", async () => assert.equal(await due(2), 250));
  test("course discount replaces the general one for that course only", async () => {
    const r = await A("PUT", "/students/1/course-discounts/1", { discountType: "percent", discountValue: 50 });
    assert.equal(r.status, 200);
    assert.equal(await due(1), 20 + 45 + 112.5);
    const list = (await A("GET", "/students")).body.find((s) => s.id === 1);
    assert.equal(list.due, 177.5, "list view must agree with the profile");
    const inv = (await A("GET", "/students/1/invoice?classId=1")).body;
    assert.equal(inv.discountLabel, "50%");
    assert.equal(inv.totalDue, 20);
  });
  test("removing the course discount restores the general one", async () => {
    assert.equal((await A("DELETE", "/students/1/course-discounts/1")).status, 200);
    assert.equal(await due(1), 187.5);
  });
  test("single-month course discount only affects that month", async () => {
    await A("PUT", "/students/2/course-discounts/2", { discountType: "fixed", discountValue: 10, discountScope: "range", discountStartMonth: M, discountEndMonth: M });
    assert.equal(await due(2), 40 + 50 + 150);
    await A("DELETE", "/students/2/course-discounts/2");
  });
  test("course discount validation", async () => {
    assert.equal((await A("PUT", "/students/1/course-discounts/1", { discountType: "percent", discountValue: 0 })).status, 400);
    assert.equal((await A("PUT", "/students/1/course-discounts/999", { discountType: "percent", discountValue: 5 })).status, 404);
  });
  test("dashboard outstanding = sum of dues − payments", async () => {
    const d = (await A("GET", "/dashboard")).body;
    assert.equal(d.outstanding, 187.5 + 250);
  });
});

describe("payments", () => {
  test("payment recorded and reflected in balance and invoice", async () => {
    assert.equal((await A("POST", "/payments", { studentId: 1, classId: 1, month: M, amount: 30, date: `${M}-02` })).status, 200);
    assert.equal((await A("GET", "/students/1")).body.balance, 157.5);
    assert.equal((await A("GET", "/students/1/invoice?classId=1")).body.balance, 0);
  });
  test("identical payment within seconds is rejected as a duplicate (409)", async () => {
    assert.equal((await A("POST", "/payments", { studentId: 1, classId: 1, month: M, amount: 30, date: `${M}-02` })).status, 409);
  });
  test("a genuinely different payment is accepted", async () => {
    assert.equal((await A("POST", "/payments", { studentId: 1, classId: 2, month: M, amount: 5, date: `${M}-02` })).status, 200);
  });
  test("payment for a non-existent student: clean 404, no stack trace", async () => {
    const r = await A("POST", "/payments", { studentId: 99999, amount: 5, date: `${M}-02` });
    assert.ok(r.status >= 400);
    assert.doesNotMatch(JSON.stringify(r.body), /at \/|SqliteError|node_modules/);
  });
});

describe("attendance, exams, payroll", () => {
  test("attendance saved", async () => {
    assert.equal((await A("POST", "/attendance", { classId: 1, date: `${M}-01`, teacherId: 1, records: { 1: "present", 2: "late" } })).status, 200);
  });
  test("attendance before the enrolment date is not recorded", async () => {
    await A("POST", "/attendance", { classId: 1, date: prevMonthDay, records: { 1: "present" } });
    const s = (await A("GET", "/attendance?classId=1")).body.find((x) => x.date === prevMonthDay);
    assert.deepEqual(s ? s.records : {}, {});
  });
  test("impossible date and unknown status rejected", async () => {
    assert.equal((await A("POST", "/attendance", { classId: 1, date: "2026-02-31", records: {} })).status, 400);
    assert.equal((await A("POST", "/attendance", { classId: 1, date: `${M}-01`, records: { 1: "zzz" } })).status, 400);
  });
  test("exam scores validated against the exam's own total", async () => {
    await A("POST", "/classes/1/exams", { title: "E", totalMarks: 50, examDate: `${M}-01` });
    assert.equal((await A("POST", "/exams/1/results", { results: { 1: { score: 40 }, 2: { score: 30 } } })).status, 200);
    assert.equal((await A("GET", "/exams/1")).body.average, 35);
    assert.equal((await A("POST", "/exams/1/results", { results: { 1: { score: 51 } } })).status, 400);
    assert.equal((await A("POST", "/exams/1/results", { results: { 1: { score: -1 } } })).status, 400);
  });
  test("payroll: budget ÷ planned sessions × sessions taught", async () => {
    await A("POST", "/classes/1/pay", { month: M, amount: 100, plannedSessions: 10 });
    assert.equal((await A("GET", "/teachers/1")).body.amountDue, 10);
  });
  test("expense with an impossible date rejected; valid one counted", async () => {
    assert.equal((await A("POST", "/expenses", { category: "x", amount: 5, date: "2026-13-40" })).status, 400);
    await A("POST", "/expenses", { category: "كهرباء", amount: 50, date: `${M}-01` });
    assert.equal((await A("GET", "/accounts/summary")).body.allTime.otherExpenses, 50);
  });
});

describe("schedule", () => {
  test("slot created; adjacent slot allowed", async () => {
    assert.equal((await A("POST", "/schedule", { classId: 1, dayOfWeek: 1, startTime: "09:00", endTime: "10:00" })).status, 200);
    assert.equal((await A("POST", "/schedule", { classId: 1, dayOfWeek: 1, startTime: "10:00", endTime: "11:00" })).status, 200);
  });
  test("same class overlapping itself rejected", async () => {
    assert.equal((await A("POST", "/schedule", { classId: 1, dayOfWeek: 1, startTime: "09:30", endTime: "10:30" })).status, 400);
  });
  test("same teacher in two places at once rejected", async () => {
    await A("POST", "/classes/2/teachers", { teacherId: 1 });
    assert.equal((await A("POST", "/schedule", { classId: 2, dayOfWeek: 1, startTime: "09:15", endTime: "09:45" })).status, 400);
  });
});

describe("students: notes, archive, restore", () => {
  test("own note and teacher notes are separate fields (data-loss bug)", async () => {
    await A("POST", "/students/1/notes", { note: "ملاحظة معلم" });
    const s = (await A("GET", "/students/1")).body;
    assert.equal(s.notes, "ملاحظة المكتب");
    assert.ok(Array.isArray(s.teacherNotes) && s.teacherNotes.length === 1);
  });
  test("archive hides but keeps history; restore brings it back", async () => {
    await A("DELETE", "/students/2");
    assert.equal((await A("GET", "/students")).body.length, 1);
    assert.equal((await A("GET", "/archive")).body.students.length, 1);
    await A("POST", "/students/2/restore");
    assert.equal((await A("GET", "/students")).body.length, 2);
    assert.equal(await due(2), 250, "billing unchanged after the round trip");
  });
});

describe("security & access control", () => {
  let staff, studentTok, teacherTok;
  before(async () => {
    staff = await S.login("staff1", "staffpass1");
    studentTok = await S.login("ليلى", "000022");
    teacherTok = await S.login("أحمد", "000033");
  });
  test("no / invalid / forged token → 401", async () => {
    assert.equal((await S.req("GET", "/students")).status, 401);
    assert.equal((await S.req("GET", "/students", undefined, "abc.def.ghi")).status, 401);
  });
  test("role boundaries", async () => {
    assert.equal((await S.req("GET", "/students", undefined, studentTok)).status, 403);
    assert.equal((await S.req("GET", "/payments", undefined, teacherTok)).status, 403);
    assert.equal((await S.req("GET", "/auth/users", undefined, staff)).status, 403);
    assert.equal((await S.req("GET", "/audit", undefined, staff)).status, 403);
    assert.equal((await S.req("GET", "/archive", undefined, staff)).status, 200);
    assert.equal((await S.req("PUT", "/students/1/course-discounts/1", { discountType: "percent", discountValue: 90 }, studentTok)).status, 403);
  });
  test("portals load for their own users", async () => {
    assert.equal((await S.req("GET", "/me/student", undefined, studentTok)).status, 200);
    assert.equal((await S.req("GET", "/me/teacher", undefined, teacherTok)).status, 200);
  });
  test("teacher can only record today's attendance", async () => {
    assert.equal((await S.req("POST", "/me/teacher/attendance", { classId: 1, date: prevMonthDay, records: {} }, teacherTok)).status, 403);
  });
  test("QR lookup: random token, name only; sequential ids dead", async () => {
    const tok = (await A("GET", "/students/1")).body.cardToken;
    const r = await S.req("GET", "/auth/scan/" + tok);
    assert.ok(r.body.name && !r.body.username);
    assert.equal((await S.req("GET", "/auth/scan/1")).status, 404);
  });
  test("public stats exposes only the student count", async () => {
    const r = await S.req("GET", "/public/stats");
    assert.deepEqual(Object.keys(r.body), ["totalStudents"]);
  });
  test("the last admin cannot be demoted", async () => {
    assert.equal((await A("PUT", "/auth/users/1", { name: "Administrator", role: "staff" })).status, 400);
  });
  test("password change ends other sessions but keeps the caller signed in", async () => {
    const r = await S.req("POST", "/auth/change-password", { currentPassword: "staffpass1", newPassword: "newstaff99" }, staff);
    assert.equal((await S.req("GET", "/students", undefined, staff)).status, 401);
    assert.equal((await S.req("GET", "/students", undefined, r.body.token)).status, 200);
  });
  test("login throttling locks after repeated failures", async () => {
    for (let i = 0; i < 7; i++) await S.req("POST", "/auth/login", { username: "staff1", password: "wrong" + i });
    assert.equal((await S.req("POST", "/auth/login", { username: "staff1", password: "newstaff99" })).status, 429);
  });
  test("sensitive actions are audited", async () => {
    const actions = (await A("GET", "/audit?limit=200")).body.map((x) => x.action);
    for (const a of ["payment.create", "student.archive", "student.restore", "student.course_discount_set", "user.password_change"]) {
      assert.ok(actions.includes(a), "missing audit entry: " + a);
    }
  });
});
