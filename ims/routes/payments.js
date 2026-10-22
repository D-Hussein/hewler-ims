const express = require("express");
const { db } = require("../db/db");
const audit = require("../utils/audit");
const { isValidISODate, isValidMonth } = require("../utils/validate");

// BUG-06: a double-click (or a retried request) used to create two identical payments.
// An identical row created moments ago is treated as the same submission rather than a
// second real payment. The window is deliberately short — a genuine second payment of
// the same amount on the same day is still accepted once the window passes, and any
// payment that differs in amount, month, class or date is never blocked.
const DUPLICATE_WINDOW_SECONDS = 20;

const router = express.Router();

router.get("/", (req, res) => {
  const rows = db
    .prepare(
      `SELECT p.*, s.name as student_name, cl.name as class_name FROM payments p
       JOIN students s ON s.id = p.student_id
       LEFT JOIN classes cl ON cl.id = p.class_id
       ORDER BY p.date DESC, p.id DESC`
    )
    .all();
  res.json(rows);
});

router.post("/", (req, res) => {
  const b = req.body || {};
  const amount = Number(b.amount);
  if (!b.studentId || !amount || amount <= 0 || !b.date) {
    return res.status(400).json({ error: "الطالب والمبلغ والتاريخ مطلوبة" });
  }
  if (b.month && !isValidMonth(b.month)) {
    return res.status(400).json({ error: "صيغة الشهر غير صحيحة" });
  }
  if (!isValidISODate(b.date)) {
    return res.status(400).json({ error: "تاريخ غير صالح" });
  }
  const student = db.prepare("SELECT id FROM students WHERE id = ?").get(b.studentId);
  if (!student) return res.status(404).json({ error: "الطالب غير موجود" });

  const recent = db
    .prepare(
      `SELECT id FROM payments
       WHERE student_id = ? AND amount = ? AND date = ?
         AND IFNULL(class_id,-1) = IFNULL(?,-1) AND IFNULL(month,'') = IFNULL(?,'')
         AND created_at >= datetime('now', ?)
       LIMIT 1`
    )
    .get(b.studentId, amount, b.date, b.classId || null, b.month || null, `-${DUPLICATE_WINDOW_SECONDS} seconds`);
  if (recent) {
    return res.status(409).json({ error: "تم تسجيل هذه الدفعة للتو — لم تُسجَّل مرة أخرى.", duplicateOf: recent.id });
  }

  const info = db
    .prepare("INSERT INTO payments (student_id, amount, date, method, note, class_id, month) VALUES (?,?,?,?,?,?,?)")
    .run(b.studentId, amount, b.date, b.method || "نقدًا", b.note || null, b.classId || null, b.month || null);
  audit.record(req, {
    action: audit.ACTIONS.PAYMENT_CREATE, entity: "payment", entityId: info.lastInsertRowid,
    summary: `دفعة ${amount} للطالب #${b.studentId}`,
    after: { studentId: b.studentId, amount, date: b.date, classId: b.classId || null, month: b.month || null },
  });
  res.json({ id: info.lastInsertRowid });
});

router.delete("/:id", (req, res) => {
  const existing = db.prepare("SELECT * FROM payments WHERE id = ?").get(req.params.id);
  if (!existing) return res.status(404).json({ error: "الدفعة غير موجودة" });
  db.prepare("DELETE FROM payments WHERE id = ?").run(req.params.id);
  audit.record(req, {
    action: audit.ACTIONS.PAYMENT_DELETE, entity: "payment", entityId: req.params.id,
    summary: `حذف دفعة ${existing.amount} للطالب #${existing.student_id} بتاريخ ${existing.date}`,
    before: existing,
  });
  res.json({ ok: true });
});

module.exports = router;
