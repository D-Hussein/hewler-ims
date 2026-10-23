// Test harness: boots the real server against a throwaway database.
//
// Every test file gets its own temporary DATA_DIR (deleted afterwards), its own port
// and a fresh first-admin account, so tests can never touch the real institute data
// in ./data and can run on any machine, including Windows and CI.
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");

// extraEnv lets a test point integrations (video provider, Google) at local mock servers.
async function startServer(extraEnv = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "hewler-test-"));
  const port = 41000 + Math.floor(Math.random() * 9000);
  const child = spawn(process.execPath, [path.join(ROOT, "server.js")], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, NODE_ENV: "test", APP_TIMEZONE: "UTC", JWT_SECRET: "", ...extraEnv },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (d) => (output += d));
  child.stderr.on("data", (d) => (output += d));
  const deadline = Date.now() + 15000;
  while (!output.includes("running at")) {
    if (child.exitCode !== null || Date.now() > deadline) {
      child.kill();
      try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
      throw new Error("Server failed to start:\n" + output);
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  const pwLine = fs.readFileSync(path.join(dataDir, "initial-admin-password.txt"), "utf8")
    .split("\n").find((l) => l.includes("كلمة المرور"));
  const adminPassword = pwLine.split(":").slice(1).join(":").trim();
  const base = `http://localhost:${port}/api`;

  // req(method, path, body?, token?) → { status, body }
  async function req(method, p, body, token) {
    const headers = { "Content-Type": "application/json" };
    if (token) headers.Authorization = "Bearer " + token;
    const res = await fetch(base + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    let json; try { json = JSON.parse(text); } catch (e) { json = text; }
    return { status: res.status, body: json, headers: res.headers };
  }
  async function login(username, password) {
    const r = await req("POST", "/auth/login", { username, password });
    if (r.status !== 200) throw new Error(`login ${username} failed: ${r.status} ${JSON.stringify(r.body)}`);
    return r.body.token;
  }
  async function stop() {
    child.kill();
    await new Promise((r) => setTimeout(r, 300));
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (e) { /* Windows may hold the file briefly */ }
  }
  return { base, port, dataDir, adminPassword, req, login, stop, output: () => output };
}

// The current month on the server (tests run the server with APP_TIMEZONE=UTC).
const currentMonth = () => new Date().toISOString().slice(0, 7);

module.exports = { startServer, currentMonth };
