// Study tools S4 — offline: the pack a device downloads, and syncing ratings made
// offline (in order, exactly once, with the same FSRS result the device computed).
const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const FSRS = require("../public/js/fsrs");
const { startServer } = require("./helpers");

let S, admin, t, s1, s2, deckId;
const A = (m, p, b) => S.req(m, p, b, admin);
const today = new Date().toISOString().slice(0, 10);

before(async () => {
  S = await startServer();
  admin = await S.login("admin", S.adminPassword);
  await A("POST", "/courses", { name: "إنكليزي", fee: 1 });
  await A("POST", "/teachers", { name: "معلم", phone: "0990000001" });
  await A("POST", "/classes", { name: "صف", courseId: 1, teacherId: 1 });
  await A("POST", "/students", { name: "سالم", phone: "0990000011" });
  await A("POST", "/students", { name: "ليلى", phone: "0990000022" });
  await A("POST", "/classes/1/students", { studentId: 1, enrolledAt: today });
  t = await S.login("معلم", "000001");
  s1 = await S.login("سالم", "000011");
  s2 = await S.login("ليلى", "000022");
  deckId = (await S.req("POST", "/study-manage/decks", { courseId: 1, title: "كلمات", status: "published" }, t)).body.id;
  await S.req("POST", `/study-manage/decks/${deckId}/cards`, { front: "one", back: "واحد" }, t);
  await S.req("POST", `/study-manage/decks/${deckId}/cards`, { type: "reverse", front: "two", back: "اثنان" }, t);
  await S.req("POST", `/study/decks/${deckId}/subscribe`, {}, s1);
});
after(async () => { if (S) await S.stop(); });

describe("offline pack", () => {
  test("contains every card direction of the studied decks, and no one else's", async () => {
    const p = (await S.req("GET", "/study/offline-pack", undefined, s1)).body;
    assert.equal(p.items.length, 3);
    assert.equal(p.settings.new_per_day, 20);
    assert.ok(p.items.every((i) => i.state === null && !("preview" in i)));
    assert.deepEqual((await S.req("GET", "/study/offline-pack", undefined, s2)).body.items, []);
    assert.equal((await S.req("GET", "/study/offline-pack", undefined, t)).status, 403);
  });
});

describe("batch sync", () => {
  test("ratings are applied in time order, once, and match the device's FSRS", async () => {
    const t0 = Date.now() - 3 * 86400000;
    const at = (ms) => new Date(t0 + ms).toISOString();
    // sent out of order on purpose
    const reviews = [
      { clientId: "d-3", cardId: 1, direction: 0, rating: 3, reviewedAt: at(2 * 86400000) },
      { clientId: "d-1", cardId: 1, direction: 0, rating: 3, reviewedAt: at(0) },
      { clientId: "d-2", cardId: 2, direction: 1, rating: 1, reviewedAt: at(1000) },
    ];
    const r = await S.req("POST", "/study/review/batch", { reviews }, s1);
    assert.equal(r.status, 200);
    assert.ok(r.body.results.every((x) => x.ok));
    // what the device computed locally
    let local = FSRS.review(null, 3, new Date(at(0)));
    local = FSRS.review(local, 3, new Date(at(2 * 86400000)));
    const p = (await S.req("GET", "/study/offline-pack", undefined, s1)).body;
    const c1 = p.items.find((i) => i.cardId === 1);
    assert.equal(c1.state.reps, 2);
    assert.equal(c1.state.due_at, local.due_at);
    assert.ok(Math.abs(c1.state.stability - local.stability) < 1e-9);
    // resending the same batch changes nothing
    const again = await S.req("POST", "/study/review/batch", { reviews }, s1);
    assert.ok(again.body.results.every((x) => x.ok && x.duplicate));
    assert.equal((await S.req("GET", "/study/offline-pack", undefined, s1)).body.items.find((i) => i.cardId === 1).state.reps, 2);
  });
  test("bad batches and cards the student may not study", async () => {
    assert.equal((await S.req("POST", "/study/review/batch", { reviews: "x" }, s1)).status, 400);
    assert.equal((await S.req("POST", "/study/review/batch", { reviews: Array(501).fill({}) }, s1)).status, 400);
    const r = await S.req("POST", "/study/review/batch", { reviews: [{ clientId: "z-1", cardId: 1, direction: 0, rating: 3 }] }, s2);
    // not studyable → reported done for the device (nothing to retry), but nothing recorded
    assert.equal(r.body.results[0].ok, true);
    assert.deepEqual((await S.req("GET", "/study/points", undefined, s2)).body, []);
    const bad = await S.req("POST", "/study/review/batch", { reviews: [{ clientId: "z-2", cardId: 1, direction: 0, rating: 9 }] }, s1);
    assert.equal(bad.body.results[0].ok, false);
  });
});
