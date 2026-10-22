const express = require("express");
const { db } = require("../db/db");
const audit = require("../utils/audit");
const { todayISO } = require("../utils/clock");
const { isValidISODate, isValidAttendanceStatus, ATTENDANCE_STATUSES } = require("../utils/validate");

const router = express.Router();

router.get("/", (req, res) => {
  const { classId } = req.query;
  if (!classId) return res.status(400).json({ error: "معرّف الفصل مطلوب" });
  const sessions = db
    .prepare(
      `SELECT ats.*, t.name as teacher_name FROM attendance_sessions ats
       LEFT JOIN teachers t ON t.id = ats.teacher_id
       WHERE ats.class_id = ? ORDER BY ats.date DESC`
    )
    .all(classId);
  const withRecords = sessions.map((s) => {
    const rows = db.prepare("SELECT student_id, status FROM attendance_records WHERE session_id = ?").all(s.id);
    const records = {};
    rows.forEach((r) => { records[r.student_id] = r.status; });
    return { ...s, records };
  });
  res.json(withRecords);
});

// Creates or replaces the attendance session for a given class + date, including which
// single teacher taught it (used to calculate that teacher's per-lesson pay).
router.post("/", (req, res) => {
  const { classId, date, records, teacherId } = req.body || {};
  if (!classId || !date || !records || typeof records !== "object") {
    return res.status(400).json({ error: "الفصل والتاريخ وسجلات الحضور مطلوبة" });
  }
  // A malformed or impossible date used to be stored verbatim, which corrupted the
  // month grouping that payroll relies on (substr(date,1,7)).
  if (!isValidISODate(date)) {
    return res.status(400).json({ error: "تاريخ غير صالح — الصيغة المطلوبة YYYY-MM-DD وبتاريخ موجود فعلًا" });
  }
  const cls = db.prepare("SELECT status FROM classes WHERE id = ?").get(classId);
  if (!cls) return res.status(404).json({ error: "الفصل غير موجود" });
  if (cls.status === "closed") return res.status(400).json({ error: "هذا الفصل مغلق ولا يمكن تسجيل حضور جديد له" });
  if (teacherId) {
    const t = db.prepare("SELECT id FROM teachers WHERE id = ?").get(teacherId);
    if (!t) return res.status(400).json({ error: "المعلم المحدد غير موجود" });
  }
  // Only the three statuses the rest of the system understands are accepted.
  const badStatus = Object.values(records).find((st) => !isValidAttendanceStatus(st));
  if (badStatus !== undefined) {
    return res.status(400).json({ error: `حالة حضور غير معروفة: "${badStatus}" — المسموح: ${ATTENDANCE_STATUSES.join("، ")}` });
  }

  const upsert = db.transaction(() => {
    let session = db.prepare("SELECT * FROM attendance_sessions WHERE class_id = ? AND date = ?").get(classId, date);
    let sessionId;
    if (session) {
      sessionId = session.id;
      db.prepare("UPDATE attendance_sessions SET teacher_id = ? WHERE id = ?").run(teacherId || null, sessionId);
      db.prepare("DELETE FROM attendance_records WHERE session_id = ?").run(sessionId);
    } else {
      const info = db.prepare("INSERT INTO attendance_sessions (class_id, date, teacher_id) VALUES (?, ?, ?)").run(classId, date, teacherId || null);
      sessionId = info.lastInsertRowid;
    }
    const insert = db.prepare("INSERT INTO attendance_records (session_id, student_id, status) VALUES (?,?,?)");
    const enrollment = db.prepare("SELECT enrolled_at, withdrawn_at FROM class_students WHERE class_id = ? AND student_id = ?");
    // Only ever record attendance for students who were actually enrolled in this
    // class on this date — never before they joined, never after they withdrew.
    Object.entries(records).forEach(([studentId, status]) => {
      const e = enrollment.get(classId, studentId);
      if (!e) return;
      const enrolledAt = String(e.enrolled_at || "").slice(0, 10);
      const withdrawnAt = e.withdrawn_at ? String(e.withdrawn_at).slice(0, 10) : null;
      if (enrolledAt && date < enrolledAt) return;
      if (withdrawnAt && date > withdrawnAt) return;
      insert.run(sessionId, studentId, status);
    });
    return sessionId;
  });

  const existedBefore = db.prepare("SELECT id FROM attendance_sessions WHERE class_id = ? AND date = ?").get(classId, date);
  const sessionId = upsert();
  // Editing an already-recorded session for a past date is the sensitive case:
  // it silently rewrites history and feeds payroll.
  if (existedBefore && date !== todayISO()) {
    audit.record(req, {
      action: audit.ACTIONS.ATTENDANCE_EDIT_PAST, entity: "attendance_session", entityId: sessionId,
      summary: `تعديل حضور فصل #${classId} بتاريخ ${date}`,
      after: { classId, date, teacherId: teacherId || null, records },
    });
  }
  res.json({ ok: true, sessionId });
});

module.exports = router;
