const express = require("express");
const { db } = require("../db/db");
const audit = require("../utils/audit");
const { nowInstant } = require("../utils/clock");

const router = express.Router();

const DELIVERY_MODES = ["onsite", "online"];
const CONTENT_STATUSES = ["draft", "published"];

router.get("/", (req, res) => {
  const mode = req.query.deliveryMode;
  const rows = DELIVERY_MODES.includes(mode)
    ? db.prepare("SELECT * FROM courses WHERE archived_at IS NULL AND delivery_mode = ? ORDER BY name COLLATE NOCASE").all(mode)
    : db.prepare("SELECT * FROM courses WHERE archived_at IS NULL ORDER BY name COLLATE NOCASE").all();
  const withCounts = rows.map((c) => {
    const classCount = db.prepare("SELECT COUNT(*) as c FROM classes WHERE course_id = ? AND archived_at IS NULL").get(c.id).c;
    return { ...c, classCount };
  });
  res.json(withCounts);
});

// LMS fields are optional on both create and update: a client that does not send them
// (e.g. an older frontend) keeps the stored value instead of resetting it.
function parseLmsFields(b, current) {
  const deliveryMode = b.deliveryMode === undefined ? (current ? current.delivery_mode : "onsite") : b.deliveryMode;
  const contentStatus = b.contentStatus === undefined ? (current ? current.content_status : "draft") : b.contentStatus;
  const accessAfterClose = b.accessAfterClose === undefined ? (current ? current.access_after_close : 0) : (b.accessAfterClose ? 1 : 0);
  if (!DELIVERY_MODES.includes(deliveryMode)) return { error: "نوع الكورس غير صالح (حضوري أو أونلاين)" };
  if (!CONTENT_STATUSES.includes(contentStatus)) return { error: "حالة نشر المحتوى غير صالحة" };
  return { deliveryMode, contentStatus, accessAfterClose };
}

router.post("/", (req, res) => {
  const b = req.body || {};
  const fee = Number(b.fee);
  const feeType = b.feeType === "monthly" ? "monthly" : "one_time";
  if (!b.name || isNaN(fee)) return res.status(400).json({ error: "اسم الكورس والرسوم مطلوبان" });
  const lms = parseLmsFields(b, null);
  if (lms.error) return res.status(400).json({ error: lms.error });
  const info = db
    .prepare(
      `INSERT INTO courses (name, description, fee, fee_type, duration, status, delivery_mode, content_status, access_after_close)
       VALUES (?,?,?,?,?,?,?,?,?)`
    )
    .run(b.name, b.description || null, fee, feeType, b.duration || null, b.status || "active",
      lms.deliveryMode, lms.contentStatus, lms.accessAfterClose);
  res.json({ id: info.lastInsertRowid });
});

router.put("/:id", (req, res) => {
  const b = req.body || {};
  const fee = Number(b.fee);
  const feeType = b.feeType === "monthly" ? "monthly" : "one_time";
  if (!b.name || isNaN(fee)) return res.status(400).json({ error: "اسم الكورس والرسوم مطلوبان" });
  const current = db.prepare("SELECT * FROM courses WHERE id = ?").get(req.params.id);
  if (!current) return res.status(404).json({ error: "الكورس غير موجود" });
  const lms = parseLmsFields(b, current);
  if (lms.error) return res.status(400).json({ error: lms.error });
  db.prepare(
    `UPDATE courses SET name=?, description=?, fee=?, fee_type=?, duration=?, status=?,
            delivery_mode=?, content_status=?, access_after_close=? WHERE id=?`
  ).run(b.name, b.description || null, fee, feeType, b.duration || null, b.status || "active",
    lms.deliveryMode, lms.contentStatus, lms.accessAfterClose, req.params.id);
  if (current.content_status !== lms.contentStatus) {
    audit.record(req, {
      action: audit.ACTIONS.COURSE_CONTENT_STATUS, entity: "course", entityId: req.params.id,
      summary: `تغيير حالة نشر محتوى الكورس "${b.name}" إلى ${lms.contentStatus === "published" ? "منشور" : "مسودة"}`,
      before: { contentStatus: current.content_status }, after: { contentStatus: lms.contentStatus },
    });
  }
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
