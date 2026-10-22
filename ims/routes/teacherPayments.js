const express = require("express");
const { db } = require("../db/db");
const audit = require("../utils/audit");
const { isValidISODate } = require("../utils/validate");

const DUPLICATE_WINDOW_SECONDS = 20;

const router = express.Router();

router.get("/", (req, res) => {
  const rows = db
    .prepare(
      `SELECT tp.*, t.name as teacher_name FROM teacher_payments tp
       JOIN teachers t ON t.id = tp.teacher_id
       ORDER BY tp.date DESC, tp.id DESC`
    )
    .all();
  res.json(rows);
});

router.post("/", (req, res) => {
  const b = req.body || {};
  const amount = Number(b.amount);
  if (!b.teacherId || !amount || amount <= 0 || !b.date) {
    return res.status(400).json({ error: "المعلم والمبلغ والتاريخ مطلوبة" });
  }
  if (!isValidISODate(b.date)) return res.status(400).json({ error: "تاريخ غير صالح" });
  const teacher = db.prepare("SELECT id FROM teachers WHERE id = ?").get(b.teacherId);
  if (!teacher) return res.status(404).json({ error: "المعلم غير موجود" });

  const recent = db
    .prepare(
      `SELECT id FROM teacher_payments
       WHERE teacher_id = ? AND amount = ? AND date = ?
         AND created_at >= datetime('now', ?)
       LIMIT 1`
    )
    .get(b.teacherId, amount, b.date, `-${DUPLICATE_WINDOW_SECONDS} seconds`);
  if (recent) {
    return res.status(409).json({ error: "تم تسجيل هذه الدفعة للتو — لم تُسجَّل مرة أخرى.", duplicateOf: recent.id });
  }

  const info = db
    .prepare("INSERT INTO teacher_payments (teacher_id, amount, date, note) VALUES (?,?,?,?)")
    .run(b.teacherId, amount, b.date, b.note || null);
  audit.record(req, {
    action: audit.ACTIONS.TEACHER_PAYMENT_CREATE, entity: "teacher_payment", entityId: info.lastInsertRowid,
    summary: `راتب ${amount} للمعلم #${b.teacherId}`,
    after: { teacherId: b.teacherId, amount, date: b.date },
  });
  res.json({ id: info.lastInsertRowid });
});

router.delete("/:id", (req, res) => {
  const existing = db.prepare("SELECT * FROM teacher_payments WHERE id = ?").get(req.params.id);
  if (!existing) return res.status(404).json({ error: "الدفعة غير موجودة" });
  db.prepare("DELETE FROM teacher_payments WHERE id = ?").run(req.params.id);
  audit.record(req, {
    action: audit.ACTIONS.TEACHER_PAYMENT_DELETE, entity: "teacher_payment", entityId: req.params.id,
    summary: `حذف راتب ${existing.amount} للمعلم #${existing.teacher_id}`,
    before: existing,
  });
  res.json({ ok: true });
});

module.exports = router;
