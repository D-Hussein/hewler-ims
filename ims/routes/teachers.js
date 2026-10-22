const express = require("express");
const { db } = require("../db/db");
const audit = require("../utils/audit");
const { nowInstant } = require("../utils/clock");
const { computeTeacherPayroll } = require("../utils/payroll");
const { autoCreateAccount, deleteTeacherAccount, ensureTeacherAccount } = require("../utils/accounts");

const router = express.Router();

function withPayroll(t) {
  const payroll = computeTeacherPayroll(t.id);
  const classCount = db.prepare("SELECT COUNT(*) as c FROM class_teachers WHERE teacher_id = ?").get(t.id).c;
  return {
    ...t,
    classCount,
    amountDue: payroll.amountDue,
    paid: payroll.paid,
    remaining: payroll.remaining,
    payrollIncomplete: payroll.incomplete,
    payrollWarnings: payroll.warnings,
  };
}

router.get("/", (req, res) => {
  const rows = db.prepare("SELECT * FROM teachers WHERE archived_at IS NULL ORDER BY name COLLATE NOCASE").all();
  res.json(rows.map(withPayroll));
});

router.get("/:id", (req, res) => {
  const row = db.prepare("SELECT * FROM teachers WHERE id = ?").get(req.params.id);
  if (!row) return res.status(404).json({ error: "المعلم غير موجود" });
  const classes = db
    .prepare(
      `SELECT cl.id, cl.name, cl.schedule FROM class_teachers ct
       JOIN classes cl ON cl.id = ct.class_id
       WHERE ct.teacher_id = ?`
    )
    .all(req.params.id);
  const payroll = computeTeacherPayroll(req.params.id);
  res.json({ ...withPayroll(row), classes, breakdown: payroll.breakdown });
});

router.post("/", (req, res) => {
  const b = req.body || {};
  if (!b.name || !b.phone) return res.status(400).json({ error: "الاسم ورقم الهاتف مطلوبان" });
  const info = db
    .prepare("INSERT INTO teachers (name, phone, email, specialty, hire_date, status) VALUES (?,?,?,?,?,?)")
    .run(b.name, b.phone, b.email || null, b.specialty || null, b.hireDate || null, b.status || "active");
  const teacherId = info.lastInsertRowid;

  let account = null;
  try {
    account = autoCreateAccount({ name: b.name, phone: b.phone, role: "teacher", linkedTeacherId: teacherId });
  } catch (e) {
    // Account creation failing (e.g. a very unlikely username-generation race) never
    // blocks the teacher record itself from being saved.
  }
  res.json({ id: teacherId, account });
});

router.put("/:id", (req, res) => {
  const b = req.body || {};
  if (!b.name || !b.phone) return res.status(400).json({ error: "الاسم ورقم الهاتف مطلوبان" });
  const info = db
    .prepare("UPDATE teachers SET name=?, phone=?, email=?, specialty=?, hire_date=?, status=? WHERE id=?")
    .run(b.name, b.phone, b.email || null, b.specialty || null, b.hireDate || null, b.status || "active", req.params.id);
  if (info.changes === 0) return res.status(404).json({ error: "المعلم غير موجود" });
  res.json({ ok: true });
});

// Restores an archived teacher, re-issuing the login that archiving removed. Their
// payroll history, taught sessions and salary records were never deleted.
router.post("/:id/restore", (req, res) => {
  const teacher = db.prepare("SELECT * FROM teachers WHERE id = ?").get(req.params.id);
  if (!teacher) return res.status(404).json({ error: "المعلم غير موجود" });
  if (!teacher.archived_at) return res.status(400).json({ error: "هذا المعلم غير مؤرشف" });

  db.prepare("UPDATE teachers SET archived_at = NULL WHERE id = ?").run(req.params.id);

  let account = null;
  if (teacher.status === "active") {
    try {
      account = ensureTeacherAccount({ teacherId: req.params.id, name: teacher.name, phone: teacher.phone });
    } catch (e) { /* never block the restore */ }
  }
  audit.record(req, {
    action: audit.ACTIONS.TEACHER_RESTORE, entity: "teacher", entityId: req.params.id,
    summary: `استعادة المعلم "${teacher.name}" من الأرشيف`,
  });
  res.json({ ok: true, restored: true, account });
});

// Archives a teacher: their salary payment history, the attendance sessions they
// taught, and their payroll records all remain intact. A hard delete used to cascade
// into `teacher_payments` and erase paid salaries from the accounts.
router.delete("/:id", (req, res) => {
  const teacher = db.prepare("SELECT id, archived_at FROM teachers WHERE id = ?").get(req.params.id);
  if (!teacher) return res.status(404).json({ error: "المعلم غير موجود" });
  if (teacher.archived_at) return res.json({ ok: true, archived: true, alreadyArchived: true });

  db.prepare("UPDATE teachers SET archived_at = ? WHERE id = ?").run(nowInstant(), req.params.id);
  audit.record(req, { action: audit.ACTIONS.TEACHER_ARCHIVE, entity: "teacher", entityId: req.params.id, summary: "أرشفة" });
  let accountRemoved = false;
  try { accountRemoved = deleteTeacherAccount(req.params.id); } catch (e) { /* never block archiving */ }
  res.json({ ok: true, archived: true, accountRemoved });
});

module.exports = router;
