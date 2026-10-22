const express = require("express");
const { db } = require("../db/db");
const { round2 } = require("../utils/dates");
const { parseExamScore } = require("../utils/validate");

const router = express.Router();

function examWithRoster(exam) {
  const roster = db
    .prepare(
      `SELECT s.id, s.name FROM class_students cs
       JOIN students s ON s.id = cs.student_id
       WHERE cs.class_id = ?
         AND s.archived_at IS NULL
         AND (
           cs.withdrawn_at IS NULL
           -- still eligible if they were enrolled on the day of the exam
           OR (? IS NOT NULL AND substr(cs.withdrawn_at,1,10) >= ?)
           -- and never drop anyone who already has a recorded result (history stays)
           OR EXISTS (SELECT 1 FROM exam_results er WHERE er.exam_id = ? AND er.student_id = s.id)
         )
       ORDER BY s.name COLLATE NOCASE`
    )
    .all(exam.class_id, exam.exam_date || null, exam.exam_date || null, exam.id);

  const results = db.prepare("SELECT * FROM exam_results WHERE exam_id = ?").all(exam.id);
  const resultMap = Object.fromEntries(results.map((r) => [r.student_id, r]));

  const rosterWithScores = roster.map((s) => ({
    studentId: s.id,
    studentName: s.name,
    score: resultMap[s.id] ? resultMap[s.id].score : null,
    note: resultMap[s.id] ? resultMap[s.id].note : null,
  }));

  const graded = rosterWithScores.filter((r) => r.score !== null && r.score !== undefined);
  const average = graded.length ? round2(graded.reduce((s, r) => s + r.score, 0) / graded.length) : null;

  return { ...exam, roster: rosterWithScores, gradedCount: graded.length, totalStudents: roster.length, average };
}

router.get("/:id", (req, res) => {
  const exam = db
    .prepare(
      `SELECT e.*, cl.name as class_name, c.name as course_name
       FROM exams e
       JOIN classes cl ON cl.id = e.class_id
       LEFT JOIN courses c ON c.id = cl.course_id
       WHERE e.id = ?`
    )
    .get(req.params.id);
  if (!exam) return res.status(404).json({ error: "الامتحان غير موجود" });
  res.json(examWithRoster(exam));
});

router.put("/:id", (req, res) => {
  const b = req.body || {};
  if (!b.title) return res.status(400).json({ error: "عنوان الامتحان مطلوب" });
  const totalMarks = Number(b.totalMarks);
  const info = db
    .prepare("UPDATE exams SET title=?, exam_date=?, total_marks=?, notes=? WHERE id=?")
    .run(b.title, b.examDate || null, isNaN(totalMarks) || totalMarks <= 0 ? 100 : totalMarks, b.notes || null, req.params.id);
  if (info.changes === 0) return res.status(404).json({ error: "الامتحان غير موجود" });
  res.json({ ok: true });
});

router.delete("/:id", (req, res) => {
  db.prepare("DELETE FROM exams WHERE id = ?").run(req.params.id);
  res.json({ ok: true });
});

// Bulk-saves every student's score/note for this exam in one go.
// body: { results: { [studentId]: { score, note } } }
router.post("/:id/results", (req, res) => {
  const { results } = req.body || {};
  if (!results || typeof results !== "object") return res.status(400).json({ error: "النتائج مطلوبة" });

  // The maximum always comes from this exam's own total_marks — each exam defines its
  // own scale, so nothing is assumed to be out of 100.
  const exam = db.prepare("SELECT id, class_id, total_marks FROM exams WHERE id = ?").get(req.params.id);
  if (!exam) return res.status(404).json({ error: "الامتحان غير موجود" });

  // Validate everything BEFORE writing anything, so one bad score can't leave a
  // half-saved sheet behind.
  const parsed = [];
  for (const [studentId, r] of Object.entries(results)) {
    const enrolled = db
      .prepare("SELECT 1 FROM class_students WHERE class_id = ? AND student_id = ?")
      .get(exam.class_id, studentId);
    if (!enrolled) {
      return res.status(400).json({ error: "أحد الطلاب غير مسجل في فصل هذا الامتحان" });
    }
    const check = parseExamScore(r && r.score, exam.total_marks);
    if (!check.ok) return res.status(400).json({ error: check.error });
    parsed.push({ studentId, score: check.value, note: r && r.note ? String(r.note) : null });
  }

  const save = db.transaction(() => {
    parsed.forEach(({ studentId, score, note }) => {
      db.prepare(
        `INSERT INTO exam_results (exam_id, student_id, score, note, updated_at)
         VALUES (?,?,?,?,CURRENT_TIMESTAMP)
         ON CONFLICT(exam_id, student_id) DO UPDATE SET score = excluded.score, note = excluded.note, updated_at = CURRENT_TIMESTAMP`
      ).run(exam.id, studentId, score, note);
    });
  });
  save();
  res.json({ ok: true });
});

module.exports = router;
