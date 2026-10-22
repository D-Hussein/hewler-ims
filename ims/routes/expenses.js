const express = require("express");
const { db } = require("../db/db");
const audit = require("../utils/audit");
const { isValidISODate } = require("../utils/validate");

const router = express.Router();

router.get("/", (req, res) => {
  const rows = db.prepare("SELECT * FROM expenses ORDER BY date DESC, id DESC").all();
  res.json(rows);
});

router.post("/", (req, res) => {
  const b = req.body || {};
  const amount = Number(b.amount);
  if (!b.category || !amount || amount <= 0 || !b.date) {
    return res.status(400).json({ error: "البند والمبلغ والتاريخ مطلوبة" });
  }
  // NF-01: monthly reporting filters with `date LIKE 'YYYY-MM%'`, so a malformed date
  // would silently drop the expense out of every monthly total.
  if (!isValidISODate(b.date)) {
    return res.status(400).json({ error: "تاريخ غير صالح — الصيغة المطلوبة YYYY-MM-DD وبتاريخ موجود فعلًا" });
  }
  const info = db
    .prepare("INSERT INTO expenses (category, amount, date, note) VALUES (?,?,?,?)")
    .run(b.category, amount, b.date, b.note || null);
  res.json({ id: info.lastInsertRowid });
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
