// Accounts & payments: editing/deleting student payments, nested expense items
// ("folders") with per-item and per-month reports, editable expenses, the fixed-assets
// register, and the upgrade of expenses recorded before items existed.
const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const Database = require("better-sqlite3");
const { startServer, currentMonth } = require("./helpers");

const M = currentMonth();
const prevM = (() => { const d = new Date(M + "-15T00:00:00Z"); d.setUTCMonth(d.getUTCMonth() - 1); return d.toISOString().slice(0, 7); })();
let S, admin, staff, teacher, student;
const A = (m, p, b) => S.req(m, p, b, admin);

before(async () => {
  S = await startServer();
  admin = await S.login("admin", S.adminPassword);
  await A("POST", "/auth/users", { username: "staff1", password: "staffpass1", name: "موظف", role: "staff" });
  await A("POST", "/courses", { name: "إنجليزي", fee: 40, feeType: "monthly" }); // 1
  await A("POST", "/courses", { name: "حاسوب", fee: 150, feeType: "one_time" }); // 2
  await A("POST", "/classes", { name: "EN", courseId: 1 }); // 1
  await A("POST", "/classes", { name: "PC", courseId: 2 }); // 2
  await A("POST", "/classes", { name: "EN-2", courseId: 1 }); // 3 (student not enrolled)
  await A("POST", "/teachers", { name: "معلم", phone: "0990000001" });
  await A("POST", "/students", { name: "سالم", phone: "0990000011" });
  await A("POST", "/classes/1/students", { studentId: 1, enrolledAt: `${M}-01` });
  await A("POST", "/classes/2/students", { studentId: 1, enrolledAt: `${M}-01` });
  staff = await S.login("staff1", "staffpass1");
  teacher = await S.login("معلم", "000001");
  student = await S.login("سالم", "000011");
});
after(async () => { if (S) await S.stop(); });

const balance = async () => (await A("GET", "/students/1")).body.balance;

describe("student payments: edit and delete", () => {
  let pid, oneTimeId;
  test("a recorded payment can be corrected; balance follows; the change is audited with before/after", async () => {
    pid = (await A("POST", "/payments", { studentId: 1, classId: 1, month: M, amount: 30, date: `${M}-02`, method: "نقدًا" })).body.id;
    assert.equal(await balance(), 40 + 150 - 30);
    const r = await A("PUT", `/payments/${pid}`, { amount: 40, date: `${M}-03`, method: "تحويل بنكي", note: "تصحيح", classId: 1, month: M });
    assert.equal(r.status, 200);
    assert.equal(await balance(), 150);
    const p = (await A("GET", "/students/1")).body.payments.find((x) => x.id === pid);
    assert.deepEqual([p.amount, p.date, p.method, p.note, p.class_id, p.month], [40, `${M}-03`, "تحويل بنكي", "تصحيح", 1, M]);
    const entry = (await A("GET", "/audit?limit=20")).body.find((x) => x.action === "payment.edit");
    const detail = (await A("GET", "/audit/" + entry.id)).body;
    assert.match(JSON.stringify(detail), /30/);
    assert.match(JSON.stringify(detail), /40/);
  });
  test("relinking rules: monthly class needs a month; one-time class needs none; foreign class refused", async () => {
    assert.equal((await A("PUT", `/payments/${pid}`, { amount: 40, date: `${M}-03`, classId: 1 })).status, 400, "monthly without month");
    assert.equal((await A("PUT", `/payments/${pid}`, { amount: 40, date: `${M}-03`, classId: 3, month: M })).status, 400, "not enrolled");
    oneTimeId = (await A("POST", "/payments", { studentId: 1, classId: 2, amount: 100, date: `${M}-04` })).body.id;
    assert.equal((await A("PUT", `/payments/${oneTimeId}`, { amount: 150, date: `${M}-04`, classId: 2 })).status, 200);
    const p = (await A("GET", "/students/1")).body.payments.find((x) => x.id === oneTimeId);
    assert.deepEqual([p.amount, p.class_id, p.month], [150, 2, null]);
    assert.equal((await A("PUT", `/payments/${oneTimeId}`, { amount: 150, date: `${M}-04` })).status, 200, "unlinking to a general payment");
  });
  test("validation and not-found", async () => {
    assert.equal((await A("PUT", `/payments/${pid}`, { amount: 0, date: `${M}-03` })).status, 400);
    assert.equal((await A("PUT", `/payments/${pid}`, { amount: 5, date: "2026-02-31" })).status, 400);
    assert.equal((await A("PUT", "/payments/99999", { amount: 5, date: `${M}-03` })).status, 404);
  });
  test("staff may edit/delete; teachers and students may not", async () => {
    assert.equal((await S.req("PUT", `/payments/${pid}`, { amount: 40, date: `${M}-03`, classId: 1, month: M }, staff)).status, 200);
    assert.equal((await S.req("PUT", `/payments/${pid}`, { amount: 1, date: `${M}-03` }, teacher)).status, 403);
    assert.equal((await S.req("DELETE", `/payments/${pid}`, undefined, student)).status, 403);
  });
  test("deleting a payment restores the balance and is audited", async () => {
    const before2 = await balance();
    assert.equal((await A("DELETE", `/payments/${oneTimeId}`)).status, 200);
    assert.equal(await balance(), before2 + 150);
    assert.ok((await A("GET", "/audit?limit=30")).body.some((x) => x.action === "payment.delete"));
  });
});

describe("nested expense items", () => {
  const ids = {};
  test("build a tree: فواتير / فواتير كهرباء / فاتورة شهر 9 …", async () => {
    ids.bills = (await A("POST", "/expense-categories", { name: "فواتير" })).body.id;
    ids.elec = (await A("POST", "/expense-categories", { name: "فواتير كهرباء", parentId: ids.bills })).body.id;
    ids.water = (await A("POST", "/expense-categories", { name: "فواتير مياه", parentId: ids.bills })).body.id;
    ids.sep = (await A("POST", "/expense-categories", { name: "فاتورة الكهرباء - شهر 9", parentId: ids.elec })).body.id;
    ids.oct = (await A("POST", "/expense-categories", { name: "فاتورة الكهرباء - شهر 10", parentId: ids.elec })).body.id;
    ids.rent = (await A("POST", "/expense-categories", { name: "إيجار" })).body.id;
    const list = (await A("GET", "/expense-categories")).body;
    assert.ok(list.find((c) => c.id === ids.sep).path === "فواتير / فواتير كهرباء / فاتورة الكهرباء - شهر 9");
  });
  test("names: unique per level (case-insensitive), allowed again elsewhere, no slash, not empty", async () => {
    assert.equal((await A("POST", "/expense-categories", { name: "فواتير كهرباء", parentId: ids.bills })).status, 409);
    assert.equal((await A("POST", "/expense-categories", { name: "فواتير كهرباء", parentId: ids.rent })).status, 200);
    assert.equal((await A("POST", "/expense-categories", { name: "أ/ب" })).status, 400);
    assert.equal((await A("POST", "/expense-categories", { name: "   " })).status, 400);
    assert.equal((await A("POST", "/expense-categories", { name: "x", parentId: 99999 })).status, 400);
  });
  test("moving: allowed anywhere except into itself or its own sub-items; depth is capped", async () => {
    assert.equal((await A("PUT", `/expense-categories/${ids.bills}`, { parentId: ids.sep })).status, 400);
    assert.equal((await A("PUT", `/expense-categories/${ids.bills}`, { parentId: ids.bills })).status, 400);
    let parent = ids.oct;
    let last;
    for (let i = 0; i < 4; i++) last = await A("POST", "/expense-categories", { name: "عمق " + i, parentId: parent }).then((r) => { if (r.status === 200) parent = r.body.id; return r; });
    assert.equal(last.status, 400, "level 7 refused");
  });
  test("expenses filed under items; legacy free-text item still accepted", async () => {
    await A("POST", "/expenses", { categoryId: ids.sep, amount: 30, date: `${prevM}-20` });
    await A("POST", "/expenses", { categoryId: ids.oct, amount: 35, date: `${M}-05` });
    await A("POST", "/expenses", { categoryId: ids.elec, amount: 5, date: `${M}-06`, note: "غرامة تأخير" });
    await A("POST", "/expenses", { categoryId: ids.water, amount: 12, date: `${M}-07` });
    await A("POST", "/expenses", { categoryId: ids.rent, amount: 200, date: `${M}-01` });
    assert.equal((await A("POST", "/expenses", { category: "قرطاسية", amount: 8, date: `${M}-02` })).status, 200);
    assert.equal((await A("POST", "/expenses", { category: "قرطاسية", amount: 2, date: `${M}-03` })).status, 200);
    const tops = (await A("GET", "/expense-categories")).body.filter((c) => c.name === "قرطاسية");
    assert.equal(tops.length, 1, "same legacy name → same item");
    assert.equal((await A("POST", "/expenses", { categoryId: 99999, amount: 1, date: `${M}-02` })).status, 400);
    assert.equal((await A("POST", "/expenses", { amount: 1, date: `${M}-02` })).status, 400);
  });
  test("report at the top level: each item's total includes all its sub-items", async () => {
    const r = (await A("GET", "/accounts/expenses-report")).body;
    const byName = Object.fromEntries(r.children.map((c) => [c.name, c.total]));
    assert.deepEqual([byName["فواتير"], byName["إيجار"], byName["قرطاسية"]], [82, 200, 10]);
    assert.equal(r.total, 292);
  });
  test("report inside an item: sub-items, direct expenses, months, breadcrumb", async () => {
    const r = (await A("GET", `/accounts/expenses-report?categoryId=${ids.elec}`)).body;
    assert.deepEqual(r.breadcrumb.map((b) => b.name), ["فواتير", "فواتير كهرباء"]);
    assert.deepEqual(r.children.map((c) => [c.name, c.total]).sort(), [["فاتورة الكهرباء - شهر 10", 35], ["فاتورة الكهرباء - شهر 9", 30]].sort());
    assert.deepEqual(r.direct, { total: 5, count: 1 });
    assert.equal(r.total, 70);
    assert.deepEqual(r.months, [{ month: M, total: 40 }, { month: prevM, total: 30 }]);
    assert.equal(r.expenses.length, 3);
    assert.ok(r.expenses.every((e) => e.categoryPath.startsWith("فواتير / فواتير كهرباء")));
  });
  test("period filters: a month or a year", async () => {
    const m = (await A("GET", `/accounts/expenses-report?categoryId=${ids.bills}&month=${M}`)).body;
    assert.equal(m.total, 52);
    assert.equal(m.children.find((c) => c.name === "فواتير كهرباء").total, 40);
    const y = (await A("GET", `/accounts/expenses-report?year=${M.slice(0, 4)}`)).body;
    assert.ok(y.total >= 262);
    assert.equal((await A("GET", "/accounts/expenses-report?month=2026-13")).status, 400);
    assert.equal((await A("GET", "/accounts/expenses-report?categoryId=99999")).status, 404);
    const list = (await A("GET", `/expenses?categoryId=${ids.bills}&includeChildren=1&month=${M}`)).body;
    assert.equal(list.length, 3);
  });
  test("renaming or moving an item carries its expenses along (audited)", async () => {
    assert.equal((await A("PUT", `/expense-categories/${ids.elec}`, { name: "كهرباء" })).status, 200);
    let r = (await A("GET", `/accounts/expenses-report?categoryId=${ids.sep}`)).body;
    assert.equal(r.expenses[0].categoryPath, "فواتير / كهرباء / فاتورة الكهرباء - شهر 9");
    assert.equal((await A("PUT", `/expense-categories/${ids.water}`, { parentId: null })).status, 200);
    r = (await A("GET", "/accounts/expenses-report")).body;
    assert.equal(r.children.find((c) => c.name === "فواتير").total, 70);
    assert.equal(r.children.find((c) => c.name === "فواتير مياه").total, 12);
    assert.ok((await A("GET", "/audit?limit=30")).body.some((x) => x.action === "expense_category.edit"));
  });
  test("an item can only be deleted when empty", async () => {
    const r = await A("DELETE", `/expense-categories/${ids.bills}`);
    assert.equal(r.status, 409);
    const empty = (await A("POST", "/expense-categories", { name: "مؤقت" })).body.id;
    assert.equal((await A("DELETE", `/expense-categories/${empty}`)).status, 200);
  });
  test("an expense can be edited (amount, date, note, item) and is audited", async () => {
    const e = (await A("GET", `/expenses?categoryId=${ids.rent}`)).body[0];
    assert.equal((await A("PUT", `/expenses/${e.id}`, { amount: 250, date: `${M}-02`, note: "تصحيح", categoryId: ids.water })).status, 200);
    const moved = (await A("GET", `/expenses?categoryId=${ids.water}`)).body.find((x) => x.id === e.id);
    assert.deepEqual([moved.amount, moved.date, moved.note, moved.categoryPath], [250, `${M}-02`, "تصحيح", "فواتير مياه"]);
    assert.equal((await A("PUT", `/expenses/${e.id}`, { amount: -1, date: `${M}-02` })).status, 400);
    assert.equal((await A("PUT", "/expenses/99999", { amount: 1, date: `${M}-02` })).status, 404);
    assert.ok((await A("GET", "/audit?limit=30")).body.some((x) => x.action === "expense.edit"));
    assert.equal((await A("GET", "/accounts/summary")).body.thisMonth.otherExpenses, 35 + 5 + 12 + 250 + 10);
  });
  test("teachers and students have no access to accounts", async () => {
    for (const tok of [teacher, student]) {
      assert.equal((await S.req("GET", "/expense-categories", undefined, tok)).status, 403);
      assert.equal((await S.req("GET", "/accounts/expenses-report", undefined, tok)).status, 403);
      assert.equal((await S.req("POST", "/assets", { name: "x", purchaseCost: 1 }, tok)).status, 403);
    }
  });
});

describe("fixed assets", () => {
  let laptop, chairs;
  test("register, totals (current value falls back to cost), by category", async () => {
    laptop = (await A("POST", "/assets", { name: "حاسوب محمول", category: "أجهزة", quantity: 2, purchaseDate: `${M}-01`, purchaseCost: 1200, currentValue: 900, location: "القاعة 1" })).body.id;
    chairs = (await A("POST", "/assets", { name: "كراسي", category: "أثاث", quantity: 20, purchaseCost: 400 })).body.id;
    const r = (await A("GET", "/assets")).body;
    assert.deepEqual([r.totals.activeItems, r.totals.activeUnits, r.totals.purchaseCost, r.totals.currentValue], [2, 22, 1600, 1300]);
    assert.deepEqual(r.byCategory.map((c) => [c.category, c.value]), [["أجهزة", 900], ["أثاث", 400]]);
    const sum = (await A("GET", "/accounts/summary")).body.assets;
    assert.deepEqual([sum.count, sum.cost, sum.value], [2, 1600, 1300]);
  });
  test("assets never change the profit figures", async () => {
    const before2 = (await A("GET", "/accounts/summary")).body.allTime;
    await A("POST", "/assets", { name: "طابعة", purchaseCost: 300 });
    assert.deepEqual((await A("GET", "/accounts/summary")).body.allTime, before2);
  });
  test("edit, dispose (kept in history, out of totals), delete — all audited", async () => {
    assert.equal((await A("PUT", `/assets/${laptop}`, { name: "حاسوب محمول", category: "أجهزة", quantity: 2, purchaseCost: 1200, currentValue: 800 })).status, 200);
    assert.equal((await A("PUT", `/assets/${chairs}`, { name: "كراسي", category: "أثاث", quantity: 20, purchaseCost: 400, status: "disposed", disposedAt: `${M}-10` })).status, 200);
    const r = (await A("GET", "/assets")).body;
    assert.equal(r.totals.disposedItems, 1);
    assert.equal(r.assets.find((a) => a.id === chairs).status, "disposed");
    assert.equal(r.totals.currentValue, 800 + 300);
    assert.equal((await A("DELETE", `/assets/${chairs}`)).status, 200);
    const actions = (await A("GET", "/audit?limit=50")).body.map((x) => x.action);
    for (const a of ["asset.create", "asset.edit", "asset.delete"]) assert.ok(actions.includes(a), a);
  });
  test("validation", async () => {
    for (const bad of [{ purchaseCost: 1 }, { name: "x", purchaseCost: -5 }, { name: "x", purchaseCost: 1, quantity: 0 }, { name: "x", purchaseCost: 1, purchaseDate: "2026-02-31" }, { name: "x", purchaseCost: 1, status: "lost" }]) {
      assert.equal((await A("POST", "/assets", bad)).status, 400, JSON.stringify(bad));
    }
    assert.equal((await A("PUT", "/assets/99999", { name: "x", purchaseCost: 1 })).status, 404);
  });
});

describe("upgrade: expenses recorded before items existed", () => {
  test("old free-text items become top-level items; the old text is left untouched", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hewler-fin-"));
    const port = 43900 + Math.floor(Math.random() * 90);
    const boot = async () => {
      const child = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], {
        env: { ...process.env, PORT: String(port), DATA_DIR: dir, NODE_ENV: "test", APP_TIMEZONE: "UTC", JWT_SECRET: "" }, stdio: ["ignore", "pipe", "pipe"],
      });
      let out = "";
      child.stdout.on("data", (d) => (out += d)); child.stderr.on("data", (d) => (out += d));
      for (let i = 0; i < 150 && !out.includes("running at"); i++) await new Promise((r) => setTimeout(r, 100));
      assert.ok(out.includes("running at"), out);
      return { child, stop: () => new Promise((r) => { child.on("exit", r); child.kill(); }) };
    };
    try {
      let srv = await boot();
      await srv.stop();
      // rows exactly as the previous version stored them (no category_id)
      const raw = new Database(path.join(dir, "institute.db"));
      const ins = raw.prepare("INSERT INTO expenses (category, amount, date) VALUES (?,?,?)");
      ins.run("كهرباء", 50, `${M}-01`); ins.run(" كهرباء ", 20, `${M}-02`); ins.run("إيجار", 300, `${M}-03`);
      raw.prepare("UPDATE expenses SET category_id = NULL").run();
      raw.close();
      srv = await boot(); // migration runs here
      await srv.stop();
      srv = await boot(); // and is idempotent
      await srv.stop();
      const db = new Database(path.join(dir, "institute.db"), { readonly: true });
      const cats = db.prepare("SELECT id, name, parent_id FROM expense_categories ORDER BY name").all();
      const exps = db.prepare("SELECT category, category_id, amount FROM expenses ORDER BY id").all();
      db.close();
      assert.deepEqual(cats.map((c) => [c.name, c.parent_id]), [["إيجار", null], ["كهرباء", null]]);
      assert.ok(exps.every((e) => e.category_id), "every old expense linked");
      assert.deepEqual(exps.map((e) => e.category), ["كهرباء", " كهرباء ", "إيجار"], "original text untouched");
      assert.equal(exps[0].category_id, exps[1].category_id);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});
