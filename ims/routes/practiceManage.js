// Practice sets (/api/practice-manage): admin/staff for every course, teachers for the
// courses of the classes they teach. Teachers see only aggregate use of a practice set
// (how many students tried it, average score) — per-student results are visible only
// for assignments (routes/assignmentsManage.js).

const express = require("express");
const { db } = require("../db/db");
const { nowInstant } = require("../utils/clock");
const access = require("../utils/studyAccess");
const P = require("../utils/practice");

const router = express.Router();
const NOT_FOUND = { error: "غير موجود" };

function parseSet(b, cur, courseId) {
  const title = b.title === undefined && cur ? cur.title : String(b.title || "").trim().slice(0, 150);
  if (!title) return { error: "عنوان التدريب مطلوب" };
  const description = b.description === undefined && cur ? cur.description : (b.description ? String(b.description).trim().slice(0, 1000) : null);
  const status = b.status === undefined && cur ? cur.status : b.status || "draft";
  if (!["draft", "published"].includes(status)) return { error: "حالة النشر غير صالحة" };
  const shuffle = b.shuffle === undefined ? (cur ? cur.shuffle : 1) : (b.shuffle ? 1 : 0);
  let lessonId = b.lessonId === undefined && cur ? cur.lesson_id : (b.lessonId ? Number(b.lessonId) : null);
  if (lessonId) {
    const ok = db.prepare("SELECT 1 FROM lessons l JOIN course_modules m ON m.id = l.module_id WHERE l.id = ? AND m.course_id = ?").get(lessonId, courseId);
    if (!ok) return { error: "الدرس غير صالح لهذا الكورس" };
  }
  return { title, description, status, shuffle, lessonId };
}

router.get("/sets", (req, res) => {
  const courseId = Number(req.query.courseId);
  if (!access.canManageCourse(req.user, courseId)) return res.status(404).json({ error: "الكورس غير موجود" });
  const rows = db.prepare(
    `SELECT s.*, (SELECT COUNT(*) FROM practice_questions q WHERE q.set_id = s.id AND q.archived_at IS NULL) AS questionCount,
       (SELECT COUNT(DISTINCT student_id) FROM practice_attempts a WHERE a.set_id = s.id AND a.finished_at IS NOT NULL) AS studentsTried,
       (SELECT ROUND(AVG(score_percent)) FROM practice_attempts a WHERE a.set_id = s.id AND a.finished_at IS NOT NULL) AS averageScore
     FROM practice_sets s WHERE s.course_id = ? ${req.query.includeArchived === "1" ? "" : "AND s.archived_at IS NULL"} ORDER BY s.id DESC`
  ).all(courseId);
  res.json(rows);
});

router.post("/sets", (req, res) => {
  const b = req.body || {};
  const courseId = Number(b.courseId);
  if (!access.canManageCourse(req.user, courseId)) return res.status(404).json({ error: "الكورس غير موجود" });
  const p = parseSet(b, null, courseId);
  if (p.error) return res.status(400).json({ error: p.error });
  const info = db.prepare("INSERT INTO practice_sets (course_id, lesson_id, title, description, status, shuffle, created_by) VALUES (?,?,?,?,?,?,?)")
    .run(courseId, p.lessonId, p.title, p.description, p.status, p.shuffle, req.user.id);
  res.json({ id: info.lastInsertRowid });
});

function managed(req, res) {
  const s = P.setForManager(req.user, req.params.id);
  if (!s) res.status(404).json(NOT_FOUND);
  return s;
}

router.get("/sets/:id", (req, res) => {
  const s = managed(req, res); if (!s) return;
  const qs = db.prepare(`SELECT * FROM practice_questions WHERE set_id = ? ${req.query.includeArchived === "1" ? "" : "AND archived_at IS NULL"} ORDER BY archived_at IS NOT NULL, position, id`).all(s.id);
  const course = db.prepare("SELECT name FROM courses WHERE id = ?").get(s.course_id);
  res.json({ ...s, courseName: course && course.name, questions: qs.map(P.editorView) });
});

router.put("/sets/:id", (req, res) => {
  const s = managed(req, res); if (!s) return;
  const p = parseSet(req.body || {}, s, s.course_id);
  if (p.error) return res.status(400).json({ error: p.error });
  db.prepare("UPDATE practice_sets SET title=?, description=?, status=?, shuffle=?, lesson_id=?, updated_at=? WHERE id=?")
    .run(p.title, p.description, p.status, p.shuffle, p.lessonId, nowInstant(), s.id);
  res.json({ ok: true });
});
router.post("/sets/:id/archive", (req, res) => {
  const s = managed(req, res); if (!s) return;
  db.prepare("UPDATE practice_sets SET archived_at = ? WHERE id = ?").run(nowInstant(), s.id);
  res.json({ ok: true });
});
router.post("/sets/:id/restore", (req, res) => {
  const s = managed(req, res); if (!s) return;
  db.prepare("UPDATE practice_sets SET archived_at = NULL WHERE id = ?").run(s.id);
  res.json({ ok: true });
});

router.post("/sets/:id/questions", (req, res) => {
  const s = managed(req, res); if (!s) return;
  const n = db.prepare("SELECT COUNT(*) c FROM practice_questions WHERE set_id = ? AND archived_at IS NULL").get(s.id).c;
  if (n >= 200) return res.status(400).json({ error: "الحد الأقصى 200 سؤال في التدريب" });
  const q = P.parseQuestion(req.body || {}, s.course_id);
  if (q.error) return res.status(400).json({ error: q.error });
  const info = db.prepare(
    `INSERT INTO practice_questions (set_id, type, prompt, data_json, explanation, image_id, audio_id, position)
     VALUES (?,?,?,?,?,?,?, (SELECT COALESCE(MAX(position),0)+1 FROM practice_questions WHERE set_id = ?))`
  ).run(s.id, q.type, q.prompt, q.data_json, q.explanation, q.image_id, q.audio_id, s.id);
  res.json({ id: info.lastInsertRowid });
});

function managedQuestion(req, res) {
  const q = db.prepare("SELECT * FROM practice_questions WHERE id = ?").get(req.params.id);
  const s = q && P.setForManager(req.user, q.set_id);
  if (!s) { res.status(404).json(NOT_FOUND); return null; }
  return { q, s };
}

// Editing a question someone already answered changes future attempts only; recorded
// answers keep their result.
router.put("/questions/:id", (req, res) => {
  const x = managedQuestion(req, res); if (!x) return;
  const q = P.parseQuestion({ type: x.q.type, ...(req.body || {}) }, x.s.course_id);
  if (q.error) return res.status(400).json({ error: q.error });
  db.prepare("UPDATE practice_questions SET type=?, prompt=?, data_json=?, explanation=?, image_id=?, audio_id=?, updated_at=? WHERE id=?")
    .run(q.type, q.prompt, q.data_json, q.explanation, q.image_id, q.audio_id, nowInstant(), x.q.id);
  res.json({ ok: true });
});
router.post("/questions/:id/move", (req, res) => {
  const x = managedQuestion(req, res); if (!x) return;
  const dir = (req.body || {}).direction === "up" ? -1 : 1;
  const list = db.prepare("SELECT id, position FROM practice_questions WHERE set_id = ? AND archived_at IS NULL ORDER BY position, id").all(x.s.id);
  const i = list.findIndex((r) => r.id === x.q.id); const j = i + dir;
  if (i < 0 || j < 0 || j >= list.length) return res.json({ ok: true });
  [list[i], list[j]] = [list[j], list[i]];
  const upd = db.prepare("UPDATE practice_questions SET position = ? WHERE id = ?");
  db.transaction(() => list.forEach((r, k) => upd.run(k + 1, r.id)))();
  res.json({ ok: true });
});
router.post("/questions/:id/archive", (req, res) => {
  const x = managedQuestion(req, res); if (!x) return;
  db.prepare("UPDATE practice_questions SET archived_at = ? WHERE id = ?").run(nowInstant(), x.q.id);
  res.json({ ok: true });
});
router.post("/questions/:id/restore", (req, res) => {
  const x = managedQuestion(req, res); if (!x) return;
  db.prepare("UPDATE practice_questions SET archived_at = NULL WHERE id = ?").run(x.q.id);
  res.json({ ok: true });
});

module.exports = router;
