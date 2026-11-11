// Institute study material (/api/study-manage): flashcard decks per course, and the
// students' points. admin/staff for every course; teachers for the courses of the
// classes they teach (utils/lmsAccess). Practice sets and assignments have their own
// routers.

const express = require("express");
const { db } = require("../db/db");
const { nowInstant } = require("../utils/clock");
const { parseCsv } = require("../utils/csv");
const access = require("../utils/studyAccess");
const cards = require("../utils/flashcards");
const points = require("../utils/points");

const router = express.Router();
const NOT_FOUND = { error: "غير موجود" };

function parseDeck(b, cur) {
  const title = b.title === undefined && cur ? cur.title : String(b.title || "").trim().slice(0, 120);
  if (!title) return { error: "عنوان الحزمة مطلوب" };
  const description = b.description === undefined && cur ? cur.description : (b.description ? String(b.description).trim().slice(0, 1000) : null);
  const status = b.status === undefined && cur ? cur.status : b.status || "draft";
  if (!["draft", "published"].includes(status)) return { error: "حالة النشر غير صالحة" };
  return { title, description, status };
}

router.get("/decks", (req, res) => {
  const courseId = Number(req.query.courseId);
  if (!access.canManageCourse(req.user, courseId)) return res.status(404).json({ error: "الكورس غير موجود" });
  const rows = db.prepare(
    `SELECT d.*, (SELECT COUNT(*) FROM study_cards c WHERE c.deck_id = d.id AND c.archived_at IS NULL) AS cardCount,
            (SELECT COUNT(*) FROM study_subscriptions s WHERE s.deck_id = d.id) AS subscribers
     FROM study_decks d WHERE d.course_id = ? AND d.owner_student_id IS NULL ${req.query.includeArchived === "1" ? "" : "AND d.archived_at IS NULL"} ORDER BY d.id DESC`
  ).all(courseId);
  res.json(rows);
});

router.post("/decks", (req, res) => {
  const b = req.body || {};
  const courseId = Number(b.courseId);
  if (!access.canManageCourse(req.user, courseId)) return res.status(404).json({ error: "الكورس غير موجود" });
  const p = parseDeck(b, null);
  if (p.error) return res.status(400).json({ error: p.error });
  const info = db.prepare("INSERT INTO study_decks (course_id, title, description, status, created_by) VALUES (?,?,?,?,?)")
    .run(courseId, p.title, p.description, p.status, req.user.id);
  res.json({ id: info.lastInsertRowid });
});

function managed(req, res) {
  const d = access.deckForManager(req.user, req.params.id);
  if (!d) res.status(404).json(NOT_FOUND);
  return d;
}

router.get("/decks/:id", (req, res) => {
  const d = managed(req, res); if (!d) return;
  const list = db.prepare(`SELECT * FROM study_cards WHERE deck_id = ? ${req.query.includeArchived === "1" ? "" : "AND archived_at IS NULL"} ORDER BY archived_at IS NOT NULL, position, id`).all(d.id);
  const course = db.prepare("SELECT name FROM courses WHERE id = ?").get(d.course_id);
  res.json({ ...d, courseName: course && course.name, cards: list.map(cards.cardView) });
});

router.put("/decks/:id", (req, res) => {
  const d = managed(req, res); if (!d) return;
  const p = parseDeck(req.body || {}, d);
  if (p.error) return res.status(400).json({ error: p.error });
  db.prepare("UPDATE study_decks SET title=?, description=?, status=?, updated_at=? WHERE id=?").run(p.title, p.description, p.status, nowInstant(), d.id);
  res.json({ ok: true });
});

// Archiving hides the deck; the students' review history stays.
router.post("/decks/:id/archive", (req, res) => {
  const d = managed(req, res); if (!d) return;
  db.prepare("UPDATE study_decks SET archived_at = ? WHERE id = ?").run(nowInstant(), d.id);
  res.json({ ok: true });
});
router.post("/decks/:id/restore", (req, res) => {
  const d = managed(req, res); if (!d) return;
  db.prepare("UPDATE study_decks SET archived_at = NULL WHERE id = ?").run(d.id);
  res.json({ ok: true });
});

function insertCard(deckId, c) {
  return db.prepare(
    `INSERT INTO study_cards (deck_id, type, front, back, note, front_image_id, front_audio_id, back_image_id, back_audio_id, position)
     VALUES (?,?,?,?,?,?,?,?,?, (SELECT COALESCE(MAX(position),0)+1 FROM study_cards WHERE deck_id = ?))`
  ).run(deckId, c.type, c.front, c.back, c.note, c.front_image_id, c.front_audio_id, c.back_image_id, c.back_audio_id, deckId).lastInsertRowid;
}

router.post("/decks/:id/cards", (req, res) => {
  const d = managed(req, res); if (!d) return;
  const c = cards.parseCard(req.body || {}, { courseId: d.course_id });
  if (c.error) return res.status(400).json({ error: c.error });
  res.json({ id: insertCard(d.id, c) });
});

// CSV: front, back, note, type (header row required; type defaults to basic).
// All rows are validated first; nothing is written unless every row is valid. A row
// identical to an existing card (same front and back) is skipped, so re-importing the
// same file creates no duplicates.
router.post("/decks/:id/import", (req, res) => {
  const d = managed(req, res); if (!d) return;
  const content = (req.body || {}).content;
  if (typeof content !== "string" || !content.trim()) return res.status(400).json({ error: "الملف فارغ" });
  if (content.length > 1_000_000) return res.status(400).json({ error: "حجم الملف يتجاوز 1 ميغابايت" });
  let rows;
  try { rows = parseCsv(content, { maxRows: 2001 }); } catch (e) { return res.status(400).json({ error: e.message }); }
  const header = (rows.shift() || []).map((h) => h.trim().toLowerCase());
  if (!header.includes("front")) return res.status(400).json({ error: "يجب أن يحتوي الملف على عمود front (ووجه آخر back)" });
  const col = (r, n) => { const i = header.indexOf(n); return i === -1 ? "" : r[i] || ""; };
  const errors = []; const parsed = [];
  rows.forEach((r, i) => {
    const c = cards.parseCard({ front: col(r, "front"), back: col(r, "back"), note: col(r, "note"), type: col(r, "type").trim() || "basic" }, { courseId: d.course_id });
    if (c.error) errors.push(`السطر ${i + 2}: ${c.error}`); else parsed.push(c);
  });
  if (errors.length) return res.status(400).json({ error: "الملف يحتوي على أخطاء ولم يُستورد أي شيء", errors: errors.slice(0, 50) });
  const exists = db.prepare("SELECT 1 FROM study_cards WHERE deck_id = ? AND front = ? AND IFNULL(back,'') = ? AND archived_at IS NULL");
  let created = 0; let skipped = 0;
  db.transaction(() => { for (const c of parsed) { if (exists.get(d.id, c.front, c.back || "")) skipped++; else { insertCard(d.id, c); created++; } } })();
  res.json({ created, skipped });
});

function managedCard(req, res) {
  const c = db.prepare("SELECT * FROM study_cards WHERE id = ?").get(req.params.id);
  if (!c || !access.deckForManager(req.user, c.deck_id)) { res.status(404).json(NOT_FOUND); return null; }
  return c;
}

router.put("/cards/:id", (req, res) => {
  const cur = managedCard(req, res); if (!cur) return;
  const deck = db.prepare("SELECT course_id FROM study_decks WHERE id = ?").get(cur.deck_id);
  const c = cards.parseCard({ type: cur.type, ...(req.body || {}) }, { courseId: deck.course_id });
  if (c.error) return res.status(400).json({ error: c.error });
  db.prepare(
    `UPDATE study_cards SET type=?, front=?, back=?, note=?, front_image_id=?, front_audio_id=?, back_image_id=?, back_audio_id=?, updated_at=? WHERE id=?`
  ).run(c.type, c.front, c.back, c.note, c.front_image_id, c.front_audio_id, c.back_image_id, c.back_audio_id, nowInstant(), cur.id);
  res.json({ ok: true });
});
router.post("/cards/:id/archive", (req, res) => {
  const c = managedCard(req, res); if (!c) return;
  db.prepare("UPDATE study_cards SET archived_at = ? WHERE id = ?").run(nowInstant(), c.id);
  res.json({ ok: true });
});
router.post("/cards/:id/restore", (req, res) => {
  const c = managedCard(req, res); if (!c) return;
  db.prepare("UPDATE study_cards SET archived_at = NULL WHERE id = ?").run(c.id);
  res.json({ ok: true });
});

// Points of the course's students (teachers: only students of the classes they teach).
router.get("/points", (req, res) => {
  const courseId = Number(req.query.courseId);
  if (!access.canManageCourse(req.user, courseId)) return res.status(404).json({ error: "الكورس غير موجود" });
  const teacherFilter = access.isManagerRole(req.user) ? "" : "AND cl.id IN (SELECT class_id FROM class_teachers WHERE teacher_id = ?)";
  const students = db.prepare(
    `SELECT DISTINCT s.id, s.name FROM class_students cs JOIN classes cl ON cl.id = cs.class_id JOIN students s ON s.id = cs.student_id
     WHERE cl.course_id = ? AND cl.archived_at IS NULL AND s.archived_at IS NULL ${teacherFilter} ORDER BY s.name COLLATE NOCASE`
  ).all(...(teacherFilter ? [courseId, req.user.linkedTeacherId] : [courseId]));
  const totals = points.totalsForCourse(courseId);
  res.json(students.map((s) => ({ studentId: s.id, name: s.name, points: totals.get(s.id) || 0 })));
});

module.exports = router;
