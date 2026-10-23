// LMS phase 4 — video providers. Link providers (YouTube/Vimeo) are exercised for real
// (parsing + embed URL); Bunny Stream is exercised against a LOCAL MOCK of its API
// (tests/mocks/bunny.js). Passing here does NOT prove the real Bunny integration works.
const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { startServer } = require("./helpers");
const { startMockBunny } = require("./mocks/bunny");

describe("provider reference parsing (unit)", () => {
  // utils/video.js has no database dependency, so it can be required directly.
  const video = require("../utils/video");
  const yt = video.get("youtube");
  const vm = video.get("vimeo");
  test("YouTube links in every common shape", () => {
    for (const s of ["dQw4w9WgXcQ", "https://youtu.be/dQw4w9WgXcQ", "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10",
      "https://m.youtube.com/watch?v=dQw4w9WgXcQ", "https://www.youtube.com/embed/dQw4w9WgXcQ", "https://youtube.com/shorts/dQw4w9WgXcQ",
      "https://www.youtube.com/live/dQw4w9WgXcQ?si=x"]) {
      assert.deepEqual(yt.parseReference(s), { ok: true, externalId: "dQw4w9WgXcQ" }, s);
    }
    for (const s of ["", "https://evil.com/watch?v=dQw4w9WgXcQ", "https://youtube.com/watch?v=short", "javascript:alert(1)", "dQw4w9WgXc<"]) {
      assert.equal(yt.parseReference(s).ok, false, s);
    }
    const p = yt.playback({ external_id: "dQw4w9WgXcQ" });
    assert.equal(p.url, "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?rel=0&modestbranding=1");
    assert.equal(p.protected, false, "unlisted YouTube is never reported as protected");
  });
  test("Vimeo public and unlisted links", () => {
    assert.deepEqual(vm.parseReference("https://vimeo.com/123456789"), { ok: true, externalId: "123456789" });
    assert.deepEqual(vm.parseReference("https://vimeo.com/123456789/abcdef1234"), { ok: true, externalId: "123456789:abcdef1234" });
    assert.deepEqual(vm.parseReference("https://player.vimeo.com/video/123456789?h=abcdef1234"), { ok: true, externalId: "123456789:abcdef1234" });
    assert.equal(vm.parseReference("https://vimeo.com/channels/x").ok, false);
    assert.equal(vm.playback({ external_id: "123456789:abcdef1234" }).url, "https://player.vimeo.com/video/123456789?h=abcdef1234");
  });
  test("Bunny status mapping", () => {
    assert.equal(video.mapBunnyStatus(4), "ready");
    assert.equal(video.mapBunnyStatus(5), "failed");
    assert.equal(video.mapBunnyStatus(6), "failed");
    assert.equal(video.mapBunnyStatus(3), "processing");
    assert.equal(video.mapBunnyStatus(0), "pending");
  });
});

describe("video API with link providers and a mocked Bunny", () => {
  let S, B, admin, teacher, other;
  const A = (m, p, b) => S.req(m, p, b, admin);
  before(async () => {
    B = await startMockBunny();
    S = await startServer({ ...B.env, BUNNY_STREAM_TOKEN_KEY: "token-secret", BUNNY_STREAM_EMBED_BASE: "https://iframe.example" });
    admin = await S.login("admin", S.adminPassword);
    await A("POST", "/courses", { name: "بايثون", fee: 1, deliveryMode: "online" });
    await A("POST", "/courses", { name: "رسم", fee: 1, deliveryMode: "online" });
    await A("POST", "/teachers", { name: "معلم", phone: "0990000001" });
    await A("POST", "/teachers", { name: "آخر", phone: "0990000002" });
    await A("POST", "/classes", { name: "PY", courseId: 1, teacherId: 1 });
    await A("POST", "/classes", { name: "ART", courseId: 2, teacherId: 2 });
    teacher = await S.login("معلم", "000001");
    other = await S.login("آخر", "000002");
    await A("POST", "/curriculum/courses/1/modules", { title: "م" });
    for (const t of ["أ", "ب", "ج"]) await A("POST", "/curriculum/modules/1/lessons", { title: t });
  });
  after(async () => { if (S) await S.stop(); if (B) await B.close(); });

  test("provider list exposes configuration state but no secrets", async () => {
    const r = await S.req("GET", "/curriculum/video-providers", undefined, teacher);
    assert.deepEqual(r.body.map((p) => [p.id, p.configured, p.protected]), [["youtube", true, false], ["vimeo", true, false], ["bunny", true, true]]);
    const raw = JSON.stringify(r.body);
    assert.ok(!raw.includes(B.apiKey) && !raw.includes("token-secret"));
  });

  test("link a YouTube video; only the id is stored; preview plays it", async () => {
    const r = await S.req("PUT", "/curriculum/lessons/1/video", { provider: "youtube", reference: "https://youtu.be/dQw4w9WgXcQ" }, teacher);
    assert.equal(r.status, 200);
    const l = (await A("GET", "/curriculum/courses/1")).body.modules[0].lessons[0];
    assert.deepEqual([l.video.provider, l.video.externalId, l.video.status], ["youtube", "dQw4w9WgXcQ", "ready"]);
    const p = await S.req("GET", "/curriculum/lessons/1/video/playback", undefined, teacher);
    assert.match(p.body.url, /youtube-nocookie\.com\/embed\/dQw4w9WgXcQ/);
  });

  test("bad references and unknown providers are rejected", async () => {
    assert.equal((await A("PUT", "/curriculum/lessons/1/video", { provider: "youtube", reference: "https://evil.example/x" })).status, 400);
    assert.equal((await A("PUT", "/curriculum/lessons/1/video", { provider: "dropbox", reference: "x" })).status, 400);
  });

  test("direct upload: server creates the Bunny video, browser gets a signed TUS ticket (never the API key)", async () => {
    const r = await S.req("POST", "/curriculum/lessons/2/video/upload", {}, teacher);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const created = B.state.requests.find((q) => q.method === "POST" && q.path === "/library/4242/videos");
    assert.equal(created.headers.accesskey, B.apiKey, "server authenticates to Bunny with the API key header");
    const h = r.body.upload.headers;
    const expected = crypto.createHash("sha256").update(`4242${B.apiKey}${h.AuthorizationExpire}${h.VideoId}`).digest("hex");
    assert.equal(h.AuthorizationSignature, expected);
    assert.ok(!JSON.stringify(r.body).includes(B.apiKey));
    assert.equal(r.body.upload.endpoint, B.base + "/tusupload");
    // a second click while the upload is pending re-signs the same video (no duplicate)
    const again = await S.req("POST", "/curriculum/lessons/2/video/upload", {}, teacher);
    assert.equal(again.body.resumed, true);
    assert.equal(again.body.upload.headers.VideoId, h.VideoId);
    assert.equal(Object.keys(B.state.videos).length, 1);
  });

  test("upload lifecycle: pending → uploading → processing → ready; student-facing playback is signed and expires", async () => {
    const lesson = (await A("GET", "/curriculum/courses/1")).body.modules[0].lessons[1];
    const id = lesson.video.id;
    assert.equal(lesson.video.status, "pending");
    assert.equal((await S.req("GET", "/curriculum/lessons/2/video/playback", undefined, teacher)).status, 409, "not playable before ready");
    assert.equal((await S.req("POST", `/curriculum/videos/${id}/uploading`, {}, teacher)).status, 200);
    B.state.videos[lesson.video.externalId].status = 3; // transcoding
    assert.equal((await S.req("POST", `/curriculum/videos/${id}/refresh`, {}, teacher)).body.status, "processing");
    B.state.videos[lesson.video.externalId].status = 4;
    const ready = (await S.req("POST", `/curriculum/videos/${id}/refresh`, {}, teacher)).body;
    assert.deepEqual([ready.status, ready.durationSeconds], ["ready", 321]);
    const p = (await S.req("GET", "/curriculum/lessons/2/video/playback", undefined, teacher)).body;
    const u = new URL(p.url);
    assert.equal(u.origin + u.pathname, `https://iframe.example/embed/4242/${lesson.video.externalId}`);
    const exp = Number(u.searchParams.get("expires"));
    assert.ok(exp > Date.now() / 1000 && exp <= Date.now() / 1000 + 901, "expires within the TTL");
    assert.equal(u.searchParams.get("token"), crypto.createHash("sha256").update("token-secret" + lesson.video.externalId + exp).digest("hex"));
    assert.equal(p.protected, true);
  });

  test("provider failure: the asset is marked failed, the error is safe, retry recovers", async () => {
    B.state.failNextCreate = 1;
    const r = await S.req("POST", "/curriculum/lessons/3/video/upload", {}, teacher);
    assert.equal(r.status, 502);
    assert.equal(r.body.retryable, true);
    assert.doesNotMatch(JSON.stringify(r.body), /boom|test-api-key|127\.0\.0\.1/);
    let v = (await A("GET", "/curriculum/courses/1")).body.modules[0].lessons[2].video;
    assert.equal(v.status, "failed");
    const retry = await S.req("POST", `/curriculum/videos/${v.id}/retry`, {}, teacher);
    assert.equal(retry.status, 200);
    assert.equal(retry.body.attempts, 2);
    v = (await A("GET", "/curriculum/courses/1")).body.modules[0].lessons[2].video;
    assert.deepEqual([v.status, v.attempts, v.error], ["pending", 2, null]);
  });

  test("browser-reported upload failure (dropped connection) can be retried", async () => {
    const v = (await A("GET", "/curriculum/courses/1")).body.modules[0].lessons[2].video;
    assert.equal((await S.req("POST", `/curriculum/videos/${v.id}/failed`, { reason: "انقطع الاتصال" }, teacher)).status, 200);
    const after1 = (await A("GET", "/curriculum/courses/1")).body.modules[0].lessons[2].video;
    assert.deepEqual([after1.status, after1.error], ["failed", "انقطع الاتصال"]);
    assert.equal((await S.req("POST", `/curriculum/videos/${v.id}/retry`, {}, teacher)).body.attempts, 3);
  });

  test("provider rejecting credentials is reported as non-retryable", async () => {
    const S2 = await startServer({ ...B.env, BUNNY_STREAM_API_KEY: "wrong-key" });
    try {
      const adm = await S2.login("admin", S2.adminPassword);
      await S2.req("POST", "/courses", { name: "x", fee: 1 }, adm);
      await S2.req("POST", "/curriculum/courses/1/modules", { title: "m" }, adm);
      await S2.req("POST", "/curriculum/modules/1/lessons", { title: "l" }, adm);
      const r = await S2.req("POST", "/curriculum/lessons/1/video/upload", {}, adm);
      assert.equal(r.status, 502);
      assert.equal(r.body.retryable, false);
      assert.ok(!JSON.stringify(r.body).includes("wrong-key"));
      // the server log must not contain the key either
      assert.ok(!S2.output().includes("wrong-key"));
    } finally { await S2.stop(); }
  });

  test("teacher of another course cannot see or drive these videos", async () => {
    const v = (await A("GET", "/curriculum/courses/1")).body.modules[0].lessons[1].video;
    assert.equal((await S.req("POST", `/curriculum/videos/${v.id}/refresh`, {}, other)).status, 404);
    assert.equal((await S.req("POST", `/curriculum/videos/${v.id}/retry`, {}, other)).status, 404);
    assert.equal((await S.req("PUT", "/curriculum/lessons/1/video", { provider: "youtube", reference: "dQw4w9WgXcQ" }, other)).status, 404);
    assert.equal((await S.req("GET", "/curriculum/lessons/2/video/playback", undefined, other)).status, 404);
  });

  test("detaching a video keeps the asset row (history), lesson has no video", async () => {
    assert.equal((await A("DELETE", "/curriculum/lessons/1/video")).status, 200);
    assert.equal((await A("GET", "/curriculum/courses/1")).body.modules[0].lessons[0].video, null);
  });
});

describe("upload without a configured provider", () => {
  let S, admin;
  before(async () => {
    S = await startServer({ BUNNY_STREAM_LIBRARY_ID: "", BUNNY_STREAM_API_KEY: "" });
    admin = await S.login("admin", S.adminPassword);
    await S.req("POST", "/courses", { name: "x", fee: 1 }, admin);
    await S.req("POST", "/curriculum/courses/1/modules", { title: "m" }, admin);
    await S.req("POST", "/curriculum/modules/1/lessons", { title: "l" }, admin);
  });
  after(async () => { if (S) await S.stop(); });
  test("explains that Bunny is not configured; YouTube linking still works", async () => {
    const r = await S.req("POST", "/curriculum/lessons/1/video/upload", {}, admin);
    assert.equal(r.status, 400);
    assert.match(r.body.error, /Bunny/);
    assert.equal((await S.req("PUT", "/curriculum/lessons/1/video", { provider: "bunny", reference: crypto.randomUUID() }, admin)).status, 400);
    assert.equal((await S.req("PUT", "/curriculum/lessons/1/video", { provider: "youtube", reference: "dQw4w9WgXcQ" }, admin)).status, 200);
    const providers = (await S.req("GET", "/curriculum/video-providers", undefined, admin)).body;
    assert.equal(providers.find((p) => p.id === "bunny").configured, false);
  });
});
