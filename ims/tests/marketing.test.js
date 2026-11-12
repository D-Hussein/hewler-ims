// Content marketing (M1 + M2): access, AI ideas/designs through a local mock provider,
// design validation, assets (bytes/ffprobe checks, signed links), AI images, and a real
// reel render with ffmpeg (skipped when ffmpeg is not installed).
const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { startServer } = require("./helpers");
const { startMockAI } = require("./mocks/ai");

let S, S2, AI, admin, staff, teacher, student, tmp;
const A = (m, p, b) => S.req(m, p, b, admin);
let hasFfmpeg = true;
try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); execFileSync("ffprobe", ["-version"], { stdio: "ignore" }); } catch (e) { hasFfmpeg = false; }
const ffTest = hasFfmpeg ? test : test.skip;

const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4c80000000049454e44ae426082", "hex");
async function put(srv, p, buf, tok) {
  const r = await fetch(srv.base + p, { method: "PUT", headers: { Authorization: "Bearer " + tok, "Content-Type": "application/octet-stream" }, body: buf });
  return { status: r.status, body: await r.json() };
}
const ffmpeg = (...args) => execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args]);

before(async () => {
  AI = await startMockAI();
  S = await startServer({ AI_BASE_URL: AI.base, AI_API_KEY: "test-ai-key", AI_MODEL: "mock-model", CF_ACCOUNT_ID: "acc1", CF_API_TOKEN: "test-cf-token", AI_IMAGE_BASE_URL: AI.base });
  S2 = await startServer(); // no AI configured
  admin = await S.login("admin", S.adminPassword);
  await A("POST", "/auth/users", { username: "staff1", password: "staffpass123", name: "موظف", role: "staff" });
  staff = await S.login("staff1", "staffpass123");
  await A("POST", "/courses", { name: "إنكليزي", fee: 1, description: "كورس لغة إنكليزية للمبتدئين" });
  await A("POST", "/teachers", { name: "معلم", phone: "0990000001" });
  await A("POST", "/students", { name: "سالم", phone: "0990000011" });
  teacher = await S.login("معلم", "000001");
  student = await S.login("سالم", "000011");
  await A("POST", "/curriculum/courses/1/modules", { title: "الوحدة 1" });
  await A("POST", "/curriculum/modules/1/lessons", { title: "الجمع الشاذ", description: "child → children, mouse → mice" });
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hewler-mkt-"));
});
after(async () => { if (S) await S.stop(); if (S2) await S2.stop(); if (AI) await AI.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

describe("access", () => {
  test("only admin and staff", async () => {
    assert.equal((await S.req("GET", "/marketing/status", undefined, teacher)).status, 403);
    assert.equal((await S.req("GET", "/marketing/designs", undefined, student)).status, 403);
    assert.equal((await S.req("GET", "/marketing/designs")).status, 401);
    assert.equal((await S.req("GET", "/marketing/designs", undefined, staff)).status, 200);
  });
  test("status tells what is configured, never the keys", async () => {
    const r = (await A("GET", "/marketing/status")).body;
    assert.equal(r.ai.configured, true); assert.equal(r.ai.model, "mock-model");
    assert.equal(r.image.configured, true);
    assert.ok(!JSON.stringify(r).includes("test-ai-key") && !JSON.stringify(r).includes("test-cf-token"));
    assert.equal((await S2.req("GET", "/marketing/status", undefined, await S2.login("admin", S2.adminPassword))).body.ai.configured, false);
  });
  test("brand settings", async () => {
    const r = await A("PUT", "/marketing/brand", { handle: "@hewler", phone: "0999", name: "" });
    assert.equal(r.body.name, "معهد هولير"); assert.equal(r.body.handle, "@hewler");
  });
});

let projectId;
describe("ideas and designs (mock AI)", () => {
  test("ideas from a lesson: fenced JSON is parsed, empty ideas dropped, the prompt carries the source", async () => {
    const r = await S.req("POST", "/marketing/projects", { sourceType: "lesson", sourceRef: 1, goal: "tip", tone: "friendly", count: 5 }, staff);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    projectId = r.body.id;
    assert.equal(r.body.ideas.length, 2);
    assert.deepEqual(r.body.ideas[0].hashtags, ["#تعلم_الانجليزية", "#English"]);
    const sent = AI.state.requests.filter((x) => x.path === "/chat/completions").pop();
    const user = sent.body.messages.find((m) => m.role === "user").content;
    assert.ok(user.includes("child → children") && user.includes("الجمع الشاذ"));
    assert.equal(sent.body.response_format.type, "json_object");
  });
  test("bad sources are refused", async () => {
    assert.equal((await A("POST", "/marketing/projects", { sourceType: "text", text: "قصير" })).status, 400);
    assert.equal((await A("POST", "/marketing/projects", { sourceType: "lesson", sourceRef: 999 })).status, 404);
    assert.equal((await A("POST", "/marketing/projects", { sourceType: "students" })).status, 400);
  });
  test("a carousel and a reel from ideas", async () => {
    const c = await A("POST", "/marketing/designs", { projectId, ideaIndex: 0, kind: "carousel" });
    assert.equal(c.status, 200);
    const d = (await A("GET", `/marketing/designs/${c.body.id}`)).body;
    assert.equal(d.data.slides.length, 5); assert.equal(d.caption, "نص المنشور"); assert.deepEqual(d.hashtags, ["#hewler", "#معهد"]);
    const r = (await A("GET", `/marketing/designs/${(await A("POST", "/marketing/designs", { projectId, ideaIndex: 1, kind: "reel" })).body.id}`)).body;
    assert.deepEqual(r.data.slides.map((s) => s.duration), [3, 4, 3]);
    assert.equal(r.data.transition, "fade");
    assert.equal((await A("POST", "/marketing/designs", { projectId, ideaIndex: 9, kind: "post" })).status, 404);
  });
  test("provider limits and bad replies become clear errors", async () => {
    AI.state.mode = "429";
    const r = await A("POST", `/marketing/projects/${projectId}/ideas`, {});
    assert.equal(r.status, 429); assert.match(r.body.error, /الحد المجاني/);
    AI.state.mode = "garbage";
    assert.equal((await A("POST", `/marketing/projects/${projectId}/ideas`, {})).status, 502);
    AI.state.mode = "ok";
    assert.equal((await A("POST", `/marketing/projects/${projectId}/ideas`, {})).body.ideas.length, 4);
  });
  test("without AI: projects can be saved and designs built from scratch", async () => {
    const a2 = await S2.login("admin", S2.adminPassword);
    assert.equal((await S2.req("POST", "/marketing/projects", { sourceType: "text", text: "دورة برمجة بايثون للمبتدئين" }, a2)).status, 503);
    const p = await S2.req("POST", "/marketing/projects", { sourceType: "text", text: "دورة برمجة بايثون للمبتدئين", generate: false }, a2);
    assert.equal(p.status, 200);
    const d = await S2.req("POST", "/marketing/designs", { kind: "carousel" }, a2);
    assert.equal((await S2.req("GET", `/marketing/designs/${d.body.id}`, undefined, a2)).body.data.slides.length, 3);
  });
});

describe("editing designs", () => {
  let id;
  before(async () => { id = (await A("POST", "/marketing/designs", { kind: "carousel" })).body.id; });
  test("validation", async () => {
    assert.equal((await A("PUT", `/marketing/designs/${id}`, { data: { slides: [{ heading: "x" }] } })).status, 400);
    assert.equal((await A("PUT", `/marketing/designs/${id}`, { template: "neon" })).status, 400);
    assert.equal((await A("PUT", `/marketing/designs/${id}`, { data: { slides: [{ heading: "a", bg: { type: "asset", assetId: 999 } }, { heading: "b" }] } })).status, 400);
    const reel = (await A("POST", "/marketing/designs", { kind: "reel" })).body.id;
    assert.equal((await A("PUT", `/marketing/designs/${reel}`, { data: { slides: Array(12).fill({ heading: "x", duration: 10 }) } })).status, 400);
  });
  test("save, duplicate, archive", async () => {
    const r = await A("PUT", `/marketing/designs/${id}`, { title: "عرض الشتاء", template: "gold", caption: "سطر", hashtags: "شتاء, #عرض", data: { slides: [{ heading: "<b>x</b>" }, { heading: "y" }] } });
    assert.equal(r.status, 200); assert.deepEqual(r.body.hashtags, ["#شتاء", "#عرض"]); assert.equal(r.body.data.slides[0].heading, "<b>x</b>");
    const dup = (await A("POST", `/marketing/designs/${id}/duplicate`)).body.id;
    assert.match((await A("GET", `/marketing/designs/${dup}`)).body.title, /نسخة/);
    await A("POST", `/marketing/designs/${dup}/archive`);
    assert.ok(!(await A("GET", "/marketing/designs")).body.some((d) => d.id === dup));
  });
});

let videoId, audioId, imageId;
describe("assets", () => {
  test("images are checked by their bytes; links are signed", async () => {
    const r = await put(S, "/marketing/assets?kind=image&name=logo", PNG, staff);
    assert.equal(r.status, 200); imageId = r.body.id;
    const f = await fetch(`http://localhost:${S.port}${r.body.url}`);
    assert.equal(f.status, 200); assert.equal(f.headers.get("content-type"), "image/png");
    assert.equal((await fetch(`http://localhost:${S.port}${r.body.url.replace(/s=.{4}/, "s=AAAA")}`)).status, 403);
    assert.equal((await fetch(`http://localhost:${S.port}/api/marketing/files/asset/${r.body.id}`)).status, 403);
    assert.equal((await put(S, "/marketing/assets?kind=image", Buffer.from("<svg onload=alert(1)>"), staff)).status, 400);
    assert.equal((await put(S, "/marketing/assets?kind=pdf", PNG, staff)).status, 400);
    assert.equal((await put(S, "/marketing/assets?kind=image", PNG, teacher)).status, 403);
  });
  ffTest("video and music are validated with ffprobe", async () => {
    const mp4 = path.join(tmp, "clip.mp4"); const mp3 = path.join(tmp, "music.m4a");
    ffmpeg("-f", "lavfi", "-i", "testsrc=size=640x360:rate=25", "-t", "4", "-pix_fmt", "yuv420p", "-c:v", "libx264", mp4);
    ffmpeg("-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100", "-t", "5", "-c:a", "aac", mp3);
    const v = await put(S, "/marketing/assets?kind=video&name=clip", fs.readFileSync(mp4), staff);
    assert.equal(v.status, 200, JSON.stringify(v.body)); videoId = v.body.id;
    assert.equal(v.body.width, 640); assert.ok(Math.abs(v.body.duration - 4) < 0.2);
    const th = await fetch(`http://localhost:${S.port}${v.body.thumb}`);
    assert.equal(th.status, 200); assert.equal(th.headers.get("content-type"), "image/jpeg");
    const m = await put(S, "/marketing/assets?kind=audio&name=music", fs.readFileSync(mp3), staff);
    assert.equal(m.status, 200, JSON.stringify(m.body)); audioId = m.body.id;
    assert.equal((await put(S, "/marketing/assets?kind=audio", fs.readFileSync(mp4), staff)).status, 400); // a video is not music
    assert.equal((await put(S, "/marketing/assets?kind=video", Buffer.alloc(5000, 7), staff)).status, 400);
  });
  test("AI images are stored as assets with their prompt", async () => {
    const r = await A("POST", "/marketing/assets/ai-image", { prompt: "students in a classroom" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.source, "ai"); assert.equal(r.body.prompt, "students in a classroom");
    const call = AI.state.requests.filter((x) => x.path.startsWith("/accounts/")).pop();
    assert.match(call.path, /^\/accounts\/acc1\/ai\/run\/@cf\/black-forest-labs\/flux-1-schnell$/);
    assert.match(call.body.prompt, /no text/);
    assert.equal((await S2.req("POST", "/marketing/assets/ai-image", { prompt: "x y z" }, await S2.login("admin", S2.adminPassword))).status, 503);
  });
});

describe("reels (ffmpeg)", () => {
  ffTest("a reel with an image scene and a video scene, music and cross-fades", { timeout: 180000 }, async () => {
    const id = (await A("POST", "/marketing/designs", { kind: "reel" })).body.id;
    const saved = await A("PUT", `/marketing/designs/${id}`, { data: {
      slides: [{ heading: "أ", duration: 2, motion: "zoom-in", textAnim: "slide" }, { heading: "ب", duration: 2.5, textAnim: "fade", bg: { type: "asset", assetId: videoId, start: 1 } }, { heading: "ج", duration: 2, motion: "none", textAnim: "none" }],
      transition: "fade", music: { assetId: audioId, volume: 0.5 } } });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const job = await A("POST", `/marketing/designs/${id}/renders`);
    assert.equal(job.status, 200);
    assert.deepEqual(job.body.layers, [{ scene: 0, layer: "bg" }, { scene: 0, layer: "text" }, { scene: 1, layer: "text" }, { scene: 2, layer: "bg" }, { scene: 2, layer: "text" }]);
    assert.ok(Math.abs(job.body.durationSec - (6.5 - 0.8)) < 0.01);
    assert.equal((await A("POST", `/marketing/renders/${job.body.id}/start`)).status, 400); // layers missing
    const bg = path.join(tmp, "bg.png"); const tx = path.join(tmp, "tx.png");
    ffmpeg("-f", "lavfi", "-i", "color=c=0x0A2147:s=1080x1920", "-frames:v", "1", bg);
    ffmpeg("-f", "lavfi", "-i", "color=c=black@0.0:s=1080x1920,format=rgba,drawbox=x=100:y=800:w=880:h=200:color=0xC78F20@1:t=fill", "-frames:v", "1", tx);
    assert.equal((await put(S, `/marketing/renders/${job.body.id}/layers/1/bg`, fs.readFileSync(bg), admin)).status, 400); // scene 1 uses a clip
    assert.equal((await put(S, `/marketing/renders/${job.body.id}/layers/0/bg`, Buffer.from("not png"), admin)).status, 400);
    for (const l of job.body.layers) assert.equal((await put(S, `/marketing/renders/${job.body.id}/layers/${l.scene}/${l.layer}`, fs.readFileSync(l.layer === "bg" ? bg : tx), admin)).status, 200);
    assert.equal((await A("POST", `/marketing/renders/${job.body.id}/start`)).status, 200);
    let r;
    for (let i = 0; i < 160; i++) { r = (await A("GET", `/marketing/renders/${job.body.id}`)).body; if (r.status === "done" || r.status === "failed") break; await new Promise((x) => setTimeout(x, 500)); }
    assert.equal(r.status, "done", JSON.stringify(r));
    const out = path.join(tmp, "out.mp4");
    const dl = await fetch(`http://localhost:${S.port}${r.url}`);
    assert.equal(dl.headers.get("content-type"), "video/mp4");
    fs.writeFileSync(out, Buffer.from(await dl.arrayBuffer()));
    const probe = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-print_format", "json", "-show_streams", "-show_format", out]).toString());
    const v = probe.streams.find((s) => s.codec_type === "video"); const a = probe.streams.find((s) => s.codec_type === "audio");
    assert.deepEqual([v.codec_name, v.width, v.height, v.pix_fmt], ["h264", 1080, 1920, "yuv420p"]);
    assert.equal(a.codec_name, "aac");
    assert.ok(Math.abs(Number(probe.format.duration) - 5.7) < 0.25, probe.format.duration);
    const range = await fetch(`http://localhost:${S.port}${r.url}`, { headers: { Range: "bytes=0-99" } });
    assert.equal(range.status, 206);
    // posts are not rendered on the server
    const post = (await A("POST", "/marketing/designs", { kind: "post" })).body.id;
    assert.equal((await A("POST", `/marketing/designs/${post}/renders`)).status, 400);
  });
});
