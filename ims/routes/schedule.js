const express = require("express");
const { db } = require("../db/db");

const router = express.Router();

function withDetails(row) {
  const cls = db
    .prepare(
      `SELECT cl.name as class_name, cl.room, c.name as course_name, t.name as teacher_name
       FROM classes cl
       LEFT JOIN courses c ON c.id = cl.course_id
       LEFT JOIN teachers t ON t.id = cl.teacher_id
       WHERE cl.id = ?`
    )
    .get(row.class_id);
  return { ...row, ...cls };
}

router.get("/", (req, res) => {
  const rows = db
    .prepare(
      `SELECT ss.* FROM schedule_slots ss
       JOIN classes cl ON cl.id = ss.class_id
       WHERE cl.archived_at IS NULL
       ORDER BY ss.day_of_week, ss.start_time`
    )
    .all();
  res.json(rows.map(withDetails));
});

// Two time ranges on the same day overlap only if each starts before the other ends.
// Touching slots (one ends exactly when the next begins) are NOT an overlap.
function overlaps(startA, endA, startB, endB) {
  return startA < endB && startB < endA;
}

// Every scheduling conflict this system can detect, checked in one place.
// `ignoreSlotId` is the slot being edited, so a slot never conflicts with itself.
function findConflict(classId, dayOfWeek, startTime, endTime, ignoreSlotId) {
  const cls = db.prepare("SELECT id, name, room FROM classes WHERE id = ?").get(classId);
  if (!cls) return { message: "الفصل غير موجود" };

  // Candidate slots on the same weekday, with their class name and room.
  const sameDay = db
    .prepare(
      `SELECT ss.*, cl.name as class_name, cl.room as room
       FROM schedule_slots ss
       JOIN classes cl ON cl.id = ss.class_id
       WHERE ss.day_of_week = ? AND cl.archived_at IS NULL AND ss.id != ?`
    )
    .all(dayOfWeek, ignoreSlotId || -1)
    .filter((c) => overlaps(startTime, endTime, c.start_time, c.end_time));

  if (sameDay.length === 0) return null;

  // SCH-02 — the same class cannot be in two places at once.
  const selfClash = sameDay.find((c) => c.class_id === cls.id);
  if (selfClash) {
    return { message: `هذا الفصل لديه حصة أخرى متداخلة في نفس الوقت (${selfClash.start_time}–${selfClash.end_time})` };
  }

  // Room conflict (pre-existing rule): only meaningful when a room is set.
  if (cls.room) {
    const roomClash = sameDay.find((c) => c.room && c.room === cls.room);
    if (roomClash) {
      return { message: `القاعة محجوزة في هذا الوقت لفصل "${roomClash.class_name}"` };
    }
  }

  // SCH-01 — a teacher cannot teach two overlapping classes. Teachers come from the
  // class_teachers assignment table, which is what the rest of the system uses.
  const myTeachers = db
    .prepare("SELECT teacher_id FROM class_teachers WHERE class_id = ?")
    .all(cls.id)
    .map((r) => r.teacher_id);
  if (myTeachers.length) {
    for (const candidate of sameDay) {
      const shared = db
        .prepare(
          `SELECT t.name FROM class_teachers ct
           JOIN teachers t ON t.id = ct.teacher_id
           WHERE ct.class_id = ? AND ct.teacher_id IN (${myTeachers.map(() => "?").join(",")})
           LIMIT 1`
        )
        .get(candidate.class_id, ...myTeachers);
      if (shared) {
        return { message: `المعلم "${shared.name}" لديه حصة أخرى في نفس الوقت مع فصل "${candidate.class_name}"` };
      }
    }
  }

  return null;
}

function validate(b) {
  const day = Number(b.dayOfWeek);
  if (!b.classId || isNaN(day) || day < 0 || day > 6 || !b.startTime || !b.endTime) {
    return "الفصل واليوم ووقت البداية والنهاية مطلوبة";
  }
  if (b.startTime >= b.endTime) return "وقت النهاية يجب أن يكون بعد وقت البداية";
  return null;
}

router.post("/", (req, res) => {
  const b = req.body || {};
  const err = validate(b);
  if (err) return res.status(400).json({ error: err });
  const day = Number(b.dayOfWeek);

  const conflict = findConflict(b.classId, day, b.startTime, b.endTime, null);
  if (conflict) return res.status(400).json({ error: conflict.message });

  const info = db
    .prepare("INSERT INTO schedule_slots (class_id, day_of_week, start_time, end_time) VALUES (?,?,?,?)")
    .run(b.classId, day, b.startTime, b.endTime);
  res.json({ id: info.lastInsertRowid });
});

router.put("/:id", (req, res) => {
  const b = req.body || {};
  const err = validate(b);
  if (err) return res.status(400).json({ error: err });
  const day = Number(b.dayOfWeek);

  const conflict = findConflict(b.classId, day, b.startTime, b.endTime, req.params.id);
  if (conflict) return res.status(400).json({ error: conflict.message });

  const info = db
    .prepare("UPDATE schedule_slots SET class_id=?, day_of_week=?, start_time=?, end_time=? WHERE id=?")
    .run(b.classId, day, b.startTime, b.endTime, req.params.id);
  if (info.changes === 0) return res.status(404).json({ error: "الحصة غير موجودة" });
  res.json({ ok: true });
});

router.delete("/:id", (req, res) => {
  db.prepare("DELETE FROM schedule_slots WHERE id = ?").run(req.params.id);
  res.json({ ok: true });
});

module.exports = router;
