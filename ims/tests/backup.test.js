// Full backup (database + lesson attachments) and verified restore into a new, empty
// data directory — scripts/backup.js and scripts/restore.js.
const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");
const { startServer } = require("./helpers");

const ROOT = path.join(__dirname, "..");
const run = (script, args, env) => spawnSync(process.execPath, [path.join(ROOT, "scripts", script), ...args], { env: { ...process.env, ...env }, encoding: "utf8" });

let S, admin, outDir, backupDir, restoreDir;
const pdf = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.from("ملف درس للنسخ الاحتياطي"), Buffer.from("\n%%EOF")]);

before(async () => {
  S = await startServer();
  admin = await S.login("admin", S.adminPassword);
  const A = (m, p, b) => S.req(m, p, b, admin);
  await A("POST", "/courses", { name: "بايثون", fee: 25, deliveryMode: "online" });
  await A("POST", "/classes", { name: "PY", courseId: 1 });
  await A("POST", "/students", { name: "طالب", phone: "0990000001" });
  await A("POST", "/classes/1/students", { studentId: 1, enrolledAt: new Date().toISOString().slice(0, 10) });
  await A("POST", "/payments", { studentId: 1, classId: 1, amount: 10, date: new Date().toISOString().slice(0, 10) });
  await A("POST", "/curriculum/courses/1/modules", { title: "م" });
  await A("POST", "/curriculum/modules/1/lessons", { title: "د" });
  const r = await fetch(`${S.base}/curriculum/lessons/1/attachments?filename=lesson.pdf`, { method: "PUT", headers: { Authorization: "Bearer " + admin, "Content-Type": "application/octet-stream" }, body: pdf });
  assert.equal(r.status, 200);
  // a study-media image (DATA_DIR/media) must be backed up too
  const png = Buffer.from("89504e470d0a1a0a0000000d4948445200000001", "hex");
  const m = await fetch(`${S.base}/media?kind=image&courseId=1`, { method: "PUT", headers: { Authorization: "Bearer " + admin, "Content-Type": "application/octet-stream" }, body: png });
  assert.equal(m.status, 200);
  // and a marketing asset (DATA_DIR/marketing/assets)
  const png1 = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4c80000000049454e44ae426082", "hex");
  const mk = await fetch(`${S.base}/marketing/assets?kind=image`, { method: "PUT", headers: { Authorization: "Bearer " + admin, "Content-Type": "application/octet-stream" }, body: png1 });
  assert.equal(mk.status, 200);
  outDir = fs.mkdtempSync(path.join(os.tmpdir(), "hewler-bk-"));
  restoreDir = path.join(outDir, "restored");
});
after(async () => { if (S) await S.stop(); fs.rmSync(outDir, { recursive: true, force: true }); });

describe("backup & restore", () => {
  test("backup (while the server runs) contains the database, every attachment and a checksummed manifest, but no secrets", () => {
    const r = run("backup.js", ["--out", outDir], { DATA_DIR: S.dataDir });
    assert.equal(r.status, 0, r.stderr + r.stdout);
    backupDir = path.join(outDir, fs.readdirSync(outDir).find((n) => n.startsWith("hewler-backup-")));
    const m = JSON.parse(fs.readFileSync(path.join(backupDir, "manifest.json"), "utf8"));
    assert.equal(m.files.length, 4);
    assert.equal(m.files.filter((f) => f.path.startsWith("marketing/assets/")).length, 1);
    assert.equal(m.files.filter((f) => f.path.startsWith("media/")).length, 1);
    assert.equal(m.attachmentsReferenced, 1);
    assert.deepEqual(m.attachmentsMissingOnDisk, []);
    assert.equal(m.counts.payments, 1);
    const names = fs.readdirSync(backupDir).concat(fs.readdirSync(path.join(backupDir, "attachments")));
    assert.ok(!names.some((n) => /jwt-secret|initial-admin|\.env/.test(n)), "no secrets copied: " + names);
    assert.ok(!fs.readFileSync(path.join(backupDir, "manifest.json"), "utf8").includes(fs.readFileSync(path.join(S.dataDir, ".jwt-secret"), "utf8").trim()));
  });
  test("restore refuses a tampered backup and a non-empty target", () => {
    const att = path.join(backupDir, "attachments", fs.readdirSync(path.join(backupDir, "attachments"))[0]);
    const original = fs.readFileSync(att);
    fs.writeFileSync(att, Buffer.concat([original, Buffer.from("x")]));
    let r = run("restore.js", [backupDir, "--to", restoreDir]);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /تالف/);
    assert.ok(!fs.existsSync(restoreDir), "nothing written when verification fails");
    fs.writeFileSync(att, original);
    r = run("restore.js", [backupDir, "--to", S.dataDir]);
    assert.notEqual(r.status, 0, "never overwrites an existing data directory");
    assert.match(r.stderr, /ليس فارغًا/);
  });
  test("restored data directory boots and serves identical data and attachment bytes", async () => {
    const r = run("restore.js", [backupDir, "--to", restoreDir]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(fs.readdirSync(path.join(restoreDir, "media")).length, 1);
    assert.equal(fs.readdirSync(path.join(restoreDir, "marketing", "assets")).length, 1);
    const before = (await S.req("GET", "/students/1", undefined, admin)).body;
    // A second server on the RESTORED copy; the admin account comes from the restored DB.
    const port = 43000 + Math.floor(Math.random() * 900);
    const child = spawn(process.execPath, [path.join(ROOT, "server.js")], {
      env: { ...process.env, PORT: String(port), DATA_DIR: restoreDir, NODE_ENV: "test", APP_TIMEZONE: "UTC", JWT_SECRET: "" }, stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.on("data", (d) => (out += d)); child.stderr.on("data", (d) => (out += d));
    for (let i = 0; i < 150 && !out.includes("running at"); i++) await new Promise((res) => setTimeout(res, 100));
    const base = `http://localhost:${port}/api`;
    const call = async (p, tok, init = {}) => fetch(base + p, { ...init, headers: { "Content-Type": "application/json", ...(tok ? { Authorization: "Bearer " + tok } : {}) } });
    try {
      assert.ok(out.includes("running at"), out);
      const tok = (await (await call("/auth/login", null, { method: "POST", body: JSON.stringify({ username: "admin", password: S.adminPassword }) })).json()).token;
      const after = await (await call("/students/1", tok)).json();
      assert.deepEqual([after.due, after.balance, after.payments.length], [before.due, before.balance, before.payments.length]);
      const att = (await (await call("/curriculum/courses/1", tok)).json()).modules[0].lessons[0].attachments[0];
      const d = await call(`/curriculum/attachments/${att.id}/download`, tok);
      assert.equal(d.status, 200);
      assert.ok(Buffer.from(await d.arrayBuffer()).equals(pdf));
    } finally { child.kill(); await new Promise((res) => setTimeout(res, 300)); }
  });
  test("backup of a missing database fails cleanly without creating one", () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), "hewler-empty-"));
    const r = run("backup.js", ["--out", outDir], { DATA_DIR: empty });
    assert.notEqual(r.status, 0);
    assert.ok(!fs.existsSync(path.join(empty, "institute.db")));
    fs.rmSync(empty, { recursive: true, force: true });
  });
});
