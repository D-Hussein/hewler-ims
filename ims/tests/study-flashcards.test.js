// Study tools S1 — flashcards: FSRS scheduling, access/IDOR, media limits and signed
// links, the daily queue, idempotent reviews (offline sync), and points.
const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const FSRS = require("../public/js/fsrs");
const { startServer } = require("./helpers");

let S, admin, tA, tB, s1, s2, s3;
const A = (m, p, b) => S.req(m, p, b, admin);
const today = new Date().toISOString().slice(0, 10);
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4c80000000049454e44ae426082", "hex");

async function put(path, buf, token) {
  const res = await fetch(S.base + path, { method: "PUT", headers: { Authorization: "Bearer " + token, "Content-Type": "application/octet-stream" }, body: buf });
  return { status: res.status, body: await res.json() };
}

before(async () => {
  S = await startServer();
  admin = await S.login("admin", S.adminPassword);
  await A("POST", "/courses", { name: "إنكليزي", fee: 1 });   // 1
  await A("POST", "/courses", { name: "رياضيات", fee: 1 });   // 2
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

describe("FSRS", () => {
  test("good ratings grow the interval; a lapse comes back in 10 minutes", () => {
    let st = null; let t = new Date("2026-01-01T10:00:00Z"); const days = [];
    for (let i = 0; i < 3; i++) { st = FSRS.review(st, 3, t); days.push(st.interval_days); t = new Date(st.due_at); }
    assert.ok(days[0] >= 1 && days[1] > days[0] && days[2] > days[1], String(days));
    const lapse = FSRS.review(st, 1, t);
    assert.equal(new Date(lapse.due_at) - t, 10 * 60000);
    assert.equal(lapse.lapses, 1);
  });
  test("preview of a new card is ordered again < hard < good < easy", () => {
    const p = FSRS.preview(null, new Date());
    const mins = p.map((x) => x.minutes || x.days * 1440);
    assert.deepEqual(p.map((x) => x.rating), [1, 2, 3, 4]);
    for (let i = 1; i < 4; i++) assert.ok(mins[i] > mins[i - 1]);
  });
});

describe("institute decks", () => {
  test("teacher manages only courses of classes they teach", async () => {
    assert.equal((await S.req("POST", "/study-manage/decks", { courseId: 2, title: "x" }, tA)).status, 404);
    const r = await S.req("POST", "/study-manage/decks", { courseId: 1, title: "كلمات الوحدة 1", status: "published" }, tA);
    assert.equal(r.status, 200);
    assert.equal((await S.req("GET", `/study-manage/decks/${r.body.id}`, undefined, tB)).status, 404);
    assert.equal((await S.req("POST", `/study-manage/decks/${r.body.id}/cards`, { front: "a", back: "b" }, tB)).status, 404);
    assert.equal((await S.req("GET", "/study-manage/decks?courseId=1", undefined, s1)).status, 403);
  });
  test("card validation: empty sides, cloze without blank, bad type", async () => {
    assert.equal((await S.req("POST", "/study-manage/decks/1/cards", { front: "", back: "b" }, tA)).status, 400);
    assert.equal((await S.req("POST", "/study-manage/decks/1/cards", { front: "a", back: "" }, tA)).status, 400);
    assert.equal((await S.req("POST", "/study-manage/decks/1/cards", { type: "cloze", front: "no blank" }, tA)).status, 400);
    assert.equal((await S.req("POST", "/study-manage/decks/1/cards", { type: "weird", front: "a", back: "b" }, tA)).status, 400);
    assert.equal((await S.req("POST", "/study-manage/decks/1/cards", { front: "apple", back: "تفاحة" }, tA)).status, 200);
    assert.equal((await S.req("POST", "/study-manage/decks/1/cards", { type: "reverse", front: "dog", back: "كلب" }, tA)).status, 200);
    assert.equal((await S.req("POST", "/study-manage/decks/1/cards", { type: "cloze", front: "I {{am}} a student" }, tA)).status, 200);
  });
  test("CSV import is all-or-nothing and skips duplicates on re-import", async () => {
    const bad = "front,back\ncat,قطة\n,empty\n";
    const r1 = await S.req("POST", "/study-manage/decks/1/import", { content: bad }, tA);
    assert.equal(r1.status, 400); assert.ok(r1.body.errors.length);
    const good = "front,back,note\ncat,قطة,animal\nsun,شمس,\n";
    assert.deepEqual((await S.req("POST", "/study-manage/decks/1/import", { content: good }, tA)).body, { created: 2, skipped: 0 });
    assert.deepEqual((await S.req("POST", "/study-manage/decks/1/import", { content: good }, tA)).body, { created: 0, skipped: 2 });
  });
  test("draft decks are invisible to students; another course's deck is 404", async () => {
    const d = await S.req("POST", "/study-manage/decks", { courseId: 1, title: "مسودة" }, tA);
    assert.equal((await S.req("GET", `/study/decks/${d.body.id}`, undefined, s1)).status, 404);
    const m = await A("POST", "/study-manage/decks", { courseId: 2, title: "math", status: "published" });
    assert.equal((await S.req("GET", `/study/decks/${m.body.id}`, undefined, s1)).status, 404);
    assert.equal((await S.req("POST", `/study/decks/${m.body.id}/subscribe`, {}, s1)).status, 404);
    const ov = (await S.req("GET", "/study/overview", undefined, s1)).body;
    assert.deepEqual(ov.instituteDecks.map((x) => x.id), [1]);
  });
});

describe("reviewing", () => {
  test("subscribing fills the queue; reverse cards count twice; new-per-day respected", async () => {
    assert.equal((await S.req("POST", "/study/decks/1/subscribe", {}, s1)).status, 200);
    let q = (await S.req("GET", "/study/review", undefined, s1)).body;
    assert.equal(q.newWaiting, 6); // apple, dog x2, cloze, cat, sun
    assert.equal(q.items.length, 6);
    assert.equal((await S.req("PUT", "/study/settings", { newPerDay: 2 }, s1)).status, 200);
    q = (await S.req("GET", "/study/review", undefined, s1)).body;
    assert.equal(q.items.length, 2);
    assert.equal(q.items[0].preview.length, 4);
    assert.equal((await S.req("PUT", "/study/settings", { newPerDay: 500 }, s1)).status, 400);
  });
  test("a review is idempotent by clientId and awards one point per card per day", async () => {
    const q = (await S.req("GET", "/study/review", undefined, s1)).body;
    const it = q.items[0];
    const body = { cardId: it.cardId, direction: it.direction, rating: 3, clientId: "dev1-0001" };
    const r1 = await S.req("POST", "/study/review", body, s1);
    assert.equal(r1.status, 200); assert.equal(r1.body.points, 1);
    const r2 = await S.req("POST", "/study/review", body, s1);
    assert.equal(r2.body.duplicate, true);
    const r3 = await S.req("POST", "/study/review", { ...body, clientId: "dev1-0002", rating: 1 }, s1);
    assert.equal(r3.body.points, 0);
    const pts = (await S.req("GET", "/study/points", undefined, s1)).body;
    assert.equal(pts.find((p) => p.courseId === 1).points, 1);
    // one new card used of the allowance of 2
    const after = (await S.req("GET", "/study/review", undefined, s1)).body;
    assert.equal(after.newCount, 1);
  });
  test("a student cannot review a card from a deck they cannot study", async () => {
    assert.equal((await S.req("POST", "/study/review", { cardId: 1, direction: 0, rating: 3 }, s3)).status, 404);
    assert.equal((await S.req("POST", "/study/review", { cardId: 1, direction: 1, rating: 3 }, s1)).status, 404); // basic card has no reverse
    assert.equal((await S.req("POST", "/study/review", { cardId: 1, rating: 7 }, s1)).status, 400);
  });
  test("teacher sees points of their own students only", async () => {
    const r = (await S.req("GET", "/study-manage/points?courseId=1", undefined, tA)).body;
    assert.deepEqual(r.map((x) => [x.name, x.points]).sort(), [["ليلى", 0], ["سالم", 1]].sort());
    assert.equal((await S.req("GET", "/study-manage/points?courseId=1", undefined, tB)).status, 404);
  });
  test("archiving the deck removes it from the queue but keeps history", async () => {
    await S.req("POST", "/study-manage/decks/1/archive", {}, tA);
    const q = (await S.req("GET", "/study/review", undefined, s1)).body;
    assert.equal(q.items.length, 0);
    assert.equal((await S.req("GET", "/study/points", undefined, s1)).body.find((p) => p.courseId === 1).points, 1);
    await S.req("POST", "/study-manage/decks/1/restore", {}, tA);
  });
});

describe("own decks", () => {
  test("a student's own deck is private to them", async () => {
    const d = await S.req("POST", "/study/decks", { title: "كلماتي", courseId: 1 }, s1);
    assert.equal(d.status, 200);
    assert.equal((await S.req("POST", `/study/decks/${d.body.id}/cards`, { front: "q", back: "a" }, s1)).status, 200);
    assert.equal((await S.req("GET", `/study/decks/${d.body.id}`, undefined, s2)).status, 404);
    assert.equal((await S.req("POST", `/study/decks/${d.body.id}/cards`, { front: "x", back: "y" }, s2)).status, 404);
    assert.equal((await S.req("PUT", `/study/decks/${d.body.id}`, { title: "hack" }, s2)).status, 404);
    assert.equal((await S.req("GET", `/study-manage/decks/${d.body.id}`, undefined, admin)).status, 404);
    // course must be one the student studies
    assert.equal((await S.req("POST", "/study/decks", { title: "x", courseId: 2 }, s1)).status, 400);
  });
});

describe("media", () => {
  test("type is sniffed, size is capped, links are signed", async () => {
    const up = await put("/media?kind=image", PNG, s1);
    assert.equal(up.status, 200);
    const img = await fetch(`http://localhost:${S.port}${up.body.url}`);
    assert.equal(img.status, 200);
    assert.equal(img.headers.get("content-type"), "image/png");
    assert.equal(img.headers.get("x-content-type-options"), "nosniff");
    const tampered = up.body.url.replace(/s=.{4}/, "s=AAAA");
    assert.equal((await fetch(`http://localhost:${S.port}${tampered}`)).status, 403);
    assert.equal((await fetch(`http://localhost:${S.port}/api/media/${up.body.id}`)).status, 403);
    assert.equal((await put("/media?kind=image", Buffer.from("<html><script>alert(1)</script></html>"), s1)).status, 400);
    assert.equal((await put("/media?kind=audio", PNG, s1)).status, 400);
    assert.equal((await put("/media?kind=image", Buffer.concat([PNG, Buffer.alloc(301 * 1024)]), s1)).status, 413);
    assert.equal((await put("/media?kind=image&courseId=1", PNG, s1)).status, 403);
    assert.equal((await put("/media?kind=image&courseId=2", PNG, tA)).status, 403);
  });
  test("media can only be attached where it belongs", async () => {
    const mine = (await put("/media?kind=image", PNG, s1)).body.id;
    const course = (await put("/media?kind=image&courseId=1", PNG, tA)).body.id;
    const own = (await S.req("POST", "/study/decks", { title: "صور" }, s2)).body.id;
    // s2 cannot use s1's file, nor a course file
    assert.equal((await S.req("POST", `/study/decks/${own}/cards`, { front: "x", back: "y", frontImageId: mine }, s2)).status, 400);
    assert.equal((await S.req("POST", `/study/decks/${own}/cards`, { front: "x", back: "y", frontImageId: course }, s2)).status, 400);
    // the institute deck accepts the course file but not a student's file
    assert.equal((await S.req("POST", "/study-manage/decks/1/cards", { front: "x", back: "y", frontImageId: course }, tA)).status, 200);
    assert.equal((await S.req("POST", "/study-manage/decks/1/cards", { front: "x", back: "y", frontImageId: mine }, tA)).status, 400);
    // image id in the audio slot
    assert.equal((await S.req("POST", "/study-manage/decks/1/cards", { front: "x", back: "y", frontAudioId: course }, tA)).status, 400);
  });
});
