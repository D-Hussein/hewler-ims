// LMS phase 1 — course delivery type (on-site / online) and curriculum publication state.
const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { startServer, currentMonth } = require("./helpers");

let S, admin;
const A = (m, p, b) => S.req(m, p, b, admin);
const M = currentMonth();

before(async () => {
  S = await startServer();
  admin = await S.login("admin", S.adminPassword);
});
after(async () => { if (S) await S.stop(); });

describe("course delivery type", () => {
  test("a course created without a type is on-site with draft content (old clients keep working)", async () => {
    const r = await A("POST", "/courses", { name: "حضوري قديم", fee: 40, feeType: "monthly" });
    assert.equal(r.status, 200);
    const c = (await A("GET", "/courses")).body.find((x) => x.id === r.body.id);
    assert.equal(c.delivery_mode, "onsite");
    assert.equal(c.content_status, "draft");
    assert.equal(c.access_after_close, 0);
  });

  test("an online course can be created, listed and filtered by type", async () => {
    const r = await A("POST", "/courses", { name: "بايثون أونلاين", fee: 25, feeType: "one_time", deliveryMode: "online" });
    assert.equal(r.status, 200);
    const online = (await A("GET", "/courses?deliveryMode=online")).body;
    assert.deepEqual(online.map((c) => c.name), ["بايثون أونلاين"]);
    const onsite = (await A("GET", "/courses?deliveryMode=onsite")).body;
    assert.ok(onsite.every((c) => c.delivery_mode === "onsite"));
    assert.equal((await A("GET", "/courses")).body.length, 2);
  });

  test("invalid type or content status is rejected", async () => {
    assert.equal((await A("POST", "/courses", { name: "x", fee: 1, deliveryMode: "hybrid" })).status, 400);
    assert.equal((await A("POST", "/courses", { name: "x", fee: 1, contentStatus: "live" })).status, 400);
  });

  test("editing without LMS fields keeps them; editing with them changes them and is audited", async () => {
    const id = (await A("GET", "/courses?deliveryMode=online")).body[0].id;
    // old-style payload (what the pre-LMS form sent)
    assert.equal((await A("PUT", "/courses/" + id, { name: "بايثون أونلاين", fee: 30, feeType: "one_time", status: "active" })).status, 200);
    let c = (await A("GET", "/courses")).body.find((x) => x.id === id);
    assert.equal(c.delivery_mode, "online");
    assert.equal(c.fee, 30);
    assert.equal((await A("PUT", "/courses/" + id, { name: "بايثون أونلاين", fee: 30, contentStatus: "published", accessAfterClose: true })).status, 200);
    c = (await A("GET", "/courses")).body.find((x) => x.id === id);
    assert.equal(c.content_status, "published");
    assert.equal(c.access_after_close, 1);
    const actions = (await A("GET", "/audit?limit=50")).body.map((x) => x.action);
    assert.ok(actions.includes("course.content_status"));
  });

  test("PUT on a missing course is 404", async () => {
    assert.equal((await A("PUT", "/courses/9999", { name: "x", fee: 1 })).status, 404);
  });

  test("on-site course keeps working end to end (class, enrolment, billing, schedule)", async () => {
    const onsite = (await A("GET", "/courses?deliveryMode=onsite")).body[0];
    const cls = await A("POST", "/classes", { name: "EN-A", courseId: onsite.id, room: "1" });
    await A("POST", "/teachers", { name: "معلم", phone: "0990000044" });
    await A("POST", "/classes/" + cls.body.id + "/teachers", { teacherId: 1 });
    await A("POST", "/students", { name: "طالب", phone: "0990000055" });
    assert.equal((await A("POST", `/classes/${cls.body.id}/students`, { studentId: 1, enrolledAt: `${M}-01` })).status, 200);
    assert.equal((await A("GET", "/students/1")).body.due, 40);
    assert.equal((await A("POST", "/schedule", { classId: cls.body.id, dayOfWeek: 2, startTime: "09:00", endTime: "10:00" })).status, 200);
    const detail = (await A("GET", "/classes/" + cls.body.id)).body;
    assert.equal(detail.course_delivery_mode, "onsite");
    assert.equal((await A("GET", "/classes")).body[0].course_delivery_mode, "onsite");
  });

  test("type is visible in the teacher and student portals", async () => {
    const t = await S.login("معلم", "000044");
    const st = await S.login("طالب", "000055");
    const tp = (await S.req("GET", "/me/teacher", undefined, t)).body;
    assert.equal(tp.classes[0].course_delivery_mode, "onsite");
    const sp = (await S.req("GET", "/me/student", undefined, st)).body;
    assert.equal(sp.classes[0].course_delivery_mode, "onsite");
    assert.equal((await A("GET", "/students/1")).body.classes[0].course_delivery_mode, "onsite");
  });

  test("teachers and students cannot create or edit courses", async () => {
    const t = await S.login("معلم", "000044");
    const st = await S.login("طالب", "000055");
    assert.equal((await S.req("POST", "/courses", { name: "x", fee: 1, deliveryMode: "online" }, t)).status, 403);
    assert.equal((await S.req("PUT", "/courses/1", { name: "x", fee: 1, contentStatus: "published" }, st)).status, 403);
  });
});
