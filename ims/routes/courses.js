const express = require("express");
const { db } = require("../db/db");
const audit = require("../utils/audit");
const { nowInstant } = require("../utils/clock");

const router = express.Router();

router.get("/", (req, res) => {
  const rows = db.prepare("SELECT * FROM courses WHERE archived_at IS NULL ORDER BY name COLLATE NOCASE").all();
  const withCounts = rows.map((c) => {
    const classCount = db.prepare("SELECT COUNT(*) as c FROM classes WHERE course_id = ? AND archived_at IS NULL").get(c.id).c;
    return { ...c, classCount };
  });
  res.json(withCounts);
});

router.post("/", (req, res) => {
  const b = req.body || {};
  const fee = Number(b.fee);
  const feeType = b.feeType === "monthly" ? "monthly" : "one_time";
  if (!b.name || isNaN(fee)) return res.status(400).json({ error: "اسم الكورس والرسوم مطلوبان" });
  const info = db
    .prepare("INSERT INTO courses (name, description, fee, fee_type, duration, status) VALUES (?,?,?,?,?,?)")
    .run(b.name, b.description || null, fee, feeType, b.duration || null, b.status || "active");
  res.json({ id: info.lastInsertRowid });
});

router.put("/:id", (req, res) => {
  const b = req.body || {};
  const fee = Number(b.fee);
  const feeType = b.feeType === "monthly" ? "monthly" : "one_time";
  if (!b.name || isNaN(fee)) return res.status(400).json({ error: "اسم الكورس والرسوم مطلوبان" });
  const info = db
    .prepare("UPDATE courses SET name=?, description=?, fee=?, fee_type=?, duration=?, status=? WHERE id=?")
    .run(b.name, b.description || null, fee, feeType, b.duration || null, b.status || "active", req.params.id);
  if (info.changes === 0) return res.status(404).json({ error: "الكورس غير موجود" });
  res.json({ ok: true });
});

// Restores an archived course. Its fee was never removed, so nothing about the
// billing of its classes changes — the course simply reappears in the lists.
router.post("/:id/restore", (req, res) => {
  const course = db.prepare("SELECT * FROM courses WHERE id = ?").get(req.params.id);
  if (!course) return res.status(404).json({ error: "الكورس غير موجود" });
  if (!course.archived_at) return res.status(400).json({ error: "هذا الكورس غير مؤرشف" });
  db.prepare("UPDATE courses SET archived_at = NULL WHERE id = ?").run(req.params.id);
  audit.record(req, {
    action: audit.ACTIONS.COURSE_RESTORE, entity: "course", entityId: req.params.id,
    summary: `استعادة الكورس "${course.name}" من الأرشيف`,
  });
  res.json({ ok: true, restored: true });
});

// Archives a course. Deleting the row used to set classes.course_id = NULL, which in
// turn made every enrolment in those classes drop out of the fee calculation — the
// students' outstanding balances silently fell to zero. Keeping the row preserves the
// fee, so historical and current billing stay correct.
router.delete("/:id", (req, res) => {
  const course = db.prepare("SELECT id, archived_at FROM courses WHERE id = ?").get(req.params.id);
  if (!course) return res.status(404).json({ error: "الكورس غير موجود" });
  if (course.archived_at) return res.json({ ok: true, archived: true, alreadyArchived: true });

  const activeClasses = db
    .prepare("SELECT COUNT(*) as c FROM classes WHERE course_id = ? AND archived_at IS NULL")
    .get(req.params.id).c;

  db.prepare("UPDATE courses SET archived_at = ? WHERE id = ?").run(nowInstant(), req.params.id);
  audit.record(req, { action: audit.ACTIONS.COURSE_ARCHIVE, entity: "course", entityId: req.params.id, summary: "أرشفة" });
  res.json({ ok: true, archived: true, activeClasses });
});

module.exports = router;
