// Expense items (nested, folder-like). admin/staff only — mounted behind adminOnly.
const express = require("express");
const { db } = require("../db/db");
const audit = require("../utils/audit");
const { nowInstant } = require("../utils/clock");
const cats = require("../utils/expenseCategories");

const router = express.Router();

router.get("/", (req, res) => {
  const { byId } = cats.loadAll();
  const stats = new Map(
    db.prepare("SELECT category_id, COUNT(*) c, COALESCE(SUM(amount),0) t FROM expenses WHERE category_id IS NOT NULL GROUP BY category_id")
      .all().map((r) => [r.category_id, r])
  );
  res.json([...byId.values()].map((n) => ({
    id: n.id, parentId: n.parent_id, name: n.name, path: cats.pathLabel(byId, n.id), depth: cats.pathOf(byId, n.id).length,
    childCount: n.children.length, directCount: stats.get(n.id) ? stats.get(n.id).c : 0,
  })).sort((a, b) => a.path.localeCompare(b.path, "ar")));
});

router.post("/", (req, res) => {
  const b = req.body || {};
  const v = cats.validate({ id: null, name: b.name, parentId: b.parentId });
  if (!v.ok) return res.status(v.status).json({ error: v.error });
  const info = db.prepare("INSERT INTO expense_categories (parent_id, name) VALUES (?, ?)").run(v.parentId, v.name);
  res.json({ id: info.lastInsertRowid });
});

// Rename and/or move (parentId: null = top level). Expenses inside follow automatically.
router.put("/:id", (req, res) => {
  const cur = db.prepare("SELECT * FROM expense_categories WHERE id = ?").get(req.params.id);
  if (!cur) return res.status(404).json({ error: "البند غير موجود" });
  const b = req.body || {};
  const v = cats.validate({ id: cur.id, name: b.name === undefined ? cur.name : b.name, parentId: b.parentId === undefined ? cur.parent_id : b.parentId });
  if (!v.ok) return res.status(v.status).json({ error: v.error });
  const { byId } = cats.loadAll();
  const before = cats.pathLabel(byId, cur.id);
  db.prepare("UPDATE expense_categories SET name = ?, parent_id = ?, updated_at = ? WHERE id = ?").run(v.name, v.parentId, nowInstant(), cur.id);
  const after = cats.pathLabel(cats.loadAll().byId, cur.id);
  if (before !== after) {
    audit.record(req, { action: audit.ACTIONS.EXPENSE_CATEGORY_EDIT, entity: "expense_category", entityId: cur.id, summary: `تعديل بند مصروفات: ${before} → ${after}`, before: { path: before }, after: { path: after } });
  }
  res.json({ ok: true });
});

// Only an empty item can be deleted: no sub-items and no expenses (move them first).
router.delete("/:id", (req, res) => {
  const cur = db.prepare("SELECT * FROM expense_categories WHERE id = ?").get(req.params.id);
  if (!cur) return res.status(404).json({ error: "البند غير موجود" });
  const children = db.prepare("SELECT COUNT(*) c FROM expense_categories WHERE parent_id = ?").get(cur.id).c;
  const expenses = db.prepare("SELECT COUNT(*) c FROM expenses WHERE category_id = ?").get(cur.id).c;
  if (children || expenses) {
    return res.status(409).json({ error: `لا يمكن حذف بند يحتوي على ${children ? children + " بند فرعي" : ""}${children && expenses ? " و" : ""}${expenses ? expenses + " مصروف" : ""} — انقلها أو احذفها أولًا`, children, expenses });
  }
  const path = cats.pathLabel(cats.loadAll().byId, cur.id);
  db.prepare("DELETE FROM expense_categories WHERE id = ?").run(cur.id);
  audit.record(req, { action: audit.ACTIONS.EXPENSE_CATEGORY_DELETE, entity: "expense_category", entityId: cur.id, summary: `حذف بند مصروفات فارغ: ${path}` });
  res.json({ ok: true });
});

module.exports = router;
