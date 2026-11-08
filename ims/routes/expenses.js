const express = require("express");
const { db } = require("../db/db");
const audit = require("../utils/audit");
const { isValidISODate, isValidMonth } = require("../utils/validate");
const { nowInstant } = require("../utils/clock");
const cats = require("../utils/expenseCategories");

const router = express.Router();

// Every expense carries its item's full path ("فواتير / فواتير كهرباء") for display.
function withPaths(rows) {
  const { byId } = cats.loadAll();
  return rows.map((e) => ({ ...e, categoryPath: e.category_id && byId.has(e.category_id) ? cats.pathLabel(byId, e.category_id) : e.category }));
}

// Optional filters: categoryId (+ includeChildren=1 for the whole sub-tree), month=YYYY-MM.
router.get("/", (req, res) => {
  const where = [];
  const args = [];
  if (req.query.categoryId) {
    const { byId } = cats.loadAll();
    const id = Number(req.query.categoryId);
    if (!byId.has(id)) return res.status(404).json({ error: "البند غير موجود" });
    const ids = req.query.includeChildren === "1" ? cats.subtreeIds(byId, id) : [id];
    where.push(`category_id IN (${ids.map(() => "?").join(",")})`);
    args.push(...ids);
  }
  if (req.query.month) {
    if (!isValidMonth(req.query.month)) return res.status(400).json({ error: "صيغة الشهر غير صحيحة" });
    where.push("date LIKE ?");
    args.push(req.query.month + "%");
  }
  const rows = db.prepare(`SELECT * FROM expenses ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY date DESC, id DESC`).all(...args);
  res.json(withPaths(rows));
});

// Item: categoryId (preferred). Older clients that send only a free-text `category` get
// the top-level item of that name (created when missing).
function parseExpense(b) {
  const amount = Number(b.amount);
  if (!Number.isFinite(amount) || amount <= 0 || !b.date) return { error: "البند والمبلغ والتاريخ مطلوبة" };
  // NF-01: monthly reporting filters with `date LIKE 'YYYY-MM%'`, so a malformed date
  // would silently drop the expense out of every monthly total.
  if (!isValidISODate(b.date)) return { error: "تاريخ غير صالح — الصيغة المطلوبة YYYY-MM-DD وبتاريخ موجود فعلًا" };
  let categoryId = b.categoryId ? Number(b.categoryId) : null;
  if (categoryId) {
    if (!db.prepare("SELECT 1 FROM expense_categories WHERE id = ?").get(categoryId)) return { error: "البند غير موجود" };
  } else if (b.category && String(b.category).trim()) {
    categoryId = cats.resolveLegacyName(b.category);
    if (!categoryId) return { error: "اسم البند غير صالح" };
  } else {
    return { error: "البند والمبلغ والتاريخ مطلوبة" };
  }
  const note = b.note ? String(b.note).slice(0, 500) : null;
  return { amount, date: b.date, note, categoryId, label: cats.pathLabel(cats.loadAll().byId, categoryId) };
}

router.post("/", (req, res) => {
  const p = parseExpense(req.body || {});
  if (p.error) return res.status(400).json({ error: p.error });
  const info = db
    .prepare("INSERT INTO expenses (category, category_id, amount, date, note) VALUES (?,?,?,?,?)")
    .run(p.label, p.categoryId, p.amount, p.date, p.note);
  res.json({ id: info.lastInsertRowid });
});

router.put("/:id", (req, res) => {
  const existing = db.prepare("SELECT * FROM expenses WHERE id = ?").get(req.params.id);
  if (!existing) return res.status(404).json({ error: "المصروف غير موجود" });
  const p = parseExpense({ categoryId: existing.category_id, ...(req.body || {}) });
  if (p.error) return res.status(400).json({ error: p.error });
  db.prepare("UPDATE expenses SET category = ?, category_id = ?, amount = ?, date = ?, note = ?, updated_at = ? WHERE id = ?")
    .run(p.label, p.categoryId, p.amount, p.date, p.note, nowInstant(), existing.id);
  audit.record(req, {
    action: audit.ACTIONS.EXPENSE_EDIT, entity: "expense", entityId: existing.id,
    summary: `تعديل مصروف (${existing.category}): ${existing.amount} → ${p.amount}`,
    before: { category: existing.category, amount: existing.amount, date: existing.date, note: existing.note },
    after: { category: p.label, amount: p.amount, date: p.date, note: p.note },
  });
  res.json({ ok: true });
});

router.delete("/:id", (req, res) => {
  const existing = db.prepare("SELECT * FROM expenses WHERE id = ?").get(req.params.id);
  if (!existing) return res.status(404).json({ error: "المصروف غير موجود" });
  db.prepare("DELETE FROM expenses WHERE id = ?").run(req.params.id);
  audit.record(req, {
    action: audit.ACTIONS.EXPENSE_DELETE, entity: "expense", entityId: req.params.id,
    summary: `حذف مصروف ${existing.amount} (${existing.category})`, before: existing,
  });
  res.json({ ok: true });
});

module.exports = router;
