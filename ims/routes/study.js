// Student study space (/api/study): flashcards with spaced repetition, own decks,
// points. The student is always the logged-in user (JWT), never a request field.

const express = require("express");
const { db } = require("../db/db");
const requireAuth = require("../middleware/auth");
const { requireRole } = requireAuth;
const { nowInstant } = require("../utils/clock");
const access = require("../utils/studyAccess");
const cards = require("../utils/flashcards");
const points = require("../utils/points");

const router = express.Router();
router.use(requireAuth, requireRole("student"));
router.use((req, res, next) => {
  if (!req.user.linkedStudentId) return res.status(400).json({ error: "هذا الحساب غير مرتبط بسجل طالب" });
  req.sid = req.user.linkedStudentId;
  next();
});

const NOT_FOUND = { error: "غير موجود أو غير متاح لك" };

function deckSummary(d, sid, subscribed) {
  const total = db.prepare("SELECT COUNT(*) c FROM study_cards WHERE deck_id = ? AND archived_at IS NULL").get(d.id).c;
  const course = d.course_id ? db.prepare("SELECT name FROM courses WHERE id = ?").get(d.course_id) : null;
  const studied = db.prepare(
    "SELECT COUNT(*) c FROM study_card_states s JOIN study_cards c ON c.id = s.card_id WHERE s.student_id = ? AND c.deck_id = ? AND c.archived_at IS NULL"
  ).get(sid, d.id).c;
  const due = db.prepare(
    "SELECT COUNT(*) c FROM study_card_states s JOIN study_cards c ON c.id = s.card_id WHERE s.student_id = ? AND c.deck_id = ? AND c.archived_at IS NULL AND s.due_at <= ?"
  ).get(sid, d.id, new Date().toISOString()).c;
  return {
    id: d.id, title: d.title, description: d.description, courseId: d.course_id, courseName: course && course.name,
    own: !!d.owner_student_id, subscribed: !!subscribed || !!d.owner_student_id, cardCount: total, studiedCount: studied, dueCount: due,
  };
}

router.get("/overview", (req, res) => {
  const sid = req.sid;
  const courseIds = access.studentCourseIds(sid);
  const subs = new Set(db.prepare("SELECT deck_id FROM study_subscriptions WHERE student_id = ?").all(sid).map((r) => r.deck_id));
  const own = db.prepare("SELECT * FROM study_decks WHERE owner_student_id = ? AND archived_at IS NULL ORDER BY id DESC").all(sid);
  const institute = courseIds.length
    ? db.prepare(`SELECT * FROM study_decks WHERE owner_student_id IS NULL AND status = 'published' AND archived_at IS NULL AND course_id IN (${courseIds.map(() => "?").join(",")}) ORDER BY id DESC`).all(...courseIds)
    : [];
  const q = cards.queue(sid, { limit: 0 });
  const courses = courseIds.length ? db.prepare(`SELECT id, name FROM courses WHERE id IN (${courseIds.map(() => "?").join(",")}) ORDER BY name`).all(...courseIds) : [];
  res.json({
    due: q.dueCount, newToday: q.newCount, newWaiting: q.newWaiting,
    points: points.totalsForStudent(sid),
    courses,
    ownDecks: own.map((d) => deckSummary(d, sid, true)),
    instituteDecks: institute.map((d) => deckSummary(d, sid, subs.has(d.id))),
    settings: cards.settingsOf(sid),
  });
});

router.get("/decks/:id", (req, res) => {
  const d = access.deckForStudent(req.sid, req.params.id);
  if (!d) return res.status(404).json(NOT_FOUND);
  const list = db.prepare("SELECT * FROM study_cards WHERE deck_id = ? AND archived_at IS NULL ORDER BY position, id").all(d.id);
  const subscribed = !!db.prepare("SELECT 1 FROM study_subscriptions WHERE student_id = ? AND deck_id = ?").get(req.sid, d.id);
  res.json({ ...deckSummary(d, req.sid, subscribed), cards: list.map(cards.cardView) });
});

router.post("/decks/:id/subscribe", (req, res) => {
  const d = access.deckForStudent(req.sid, req.params.id);
  if (!d || d.owner_student_id) return res.status(404).json(NOT_FOUND);
  db.prepare("INSERT OR IGNORE INTO study_subscriptions (student_id, deck_id, created_at) VALUES (?,?,?)").run(req.sid, d.id, nowInstant());
  res.json({ ok: true });
});
// Stopping keeps the memory states: subscribing again later resumes where it left off.
router.delete("/decks/:id/subscribe", (req, res) => {
  db.prepare("DELETE FROM study_subscriptions WHERE student_id = ? AND deck_id = ?").run(req.sid, req.params.id);
  res.json({ ok: true });
});

// ---------- the student's own decks ----------

function parseDeck(b, sid) {
  const title = String(b.title || "").trim().slice(0, 120);
  if (!title) return { error: "عنوان الحزمة مطلوب" };
  const description = b.description ? String(b.description).trim().slice(0, 1000) : null;
  let courseId = null;
  if (b.courseId) {
    courseId = Number(b.courseId);
    if (!access.studentCourseIds(sid).includes(courseId)) return { error: "المادة غير صالحة" };
  }
  return { title, description, courseId };
}
function ownDeck(req, res) {
  const d = db.prepare("SELECT * FROM study_decks WHERE id = ? AND owner_student_id = ? AND archived_at IS NULL").get(req.params.id, req.sid);
  if (!d) res.status(404).json(NOT_FOUND);
  return d;
}

router.post("/decks", (req, res) => {
  const p = parseDeck(req.body || {}, req.sid);
  if (p.error) return res.status(400).json({ error: p.error });
  const count = db.prepare("SELECT COUNT(*) c FROM study_decks WHERE owner_student_id = ? AND archived_at IS NULL").get(req.sid).c;
  if (count >= 100) return res.status(400).json({ error: "وصلت إلى الحد الأقصى (100 حزمة)" });
  const info = db.prepare("INSERT INTO study_decks (course_id, owner_student_id, title, description, status, created_by) VALUES (?,?,?,?, 'published', ?)")
    .run(p.courseId, req.sid, p.title, p.description, req.user.id);
  res.json({ id: info.lastInsertRowid });
});

router.put("/decks/:id", (req, res) => {
  const d = ownDeck(req, res); if (!d) return;
  const p = parseDeck(req.body || {}, req.sid);
  if (p.error) return res.status(400).json({ error: p.error });
  db.prepare("UPDATE study_decks SET title=?, description=?, course_id=?, updated_at=? WHERE id=?").run(p.title, p.description, p.courseId, nowInstant(), d.id);
  res.json({ ok: true });
});

router.post("/decks/:id/archive", (req, res) => {
  const d = ownDeck(req, res); if (!d) return;
  db.prepare("UPDATE study_decks SET archived_at = ? WHERE id = ?").run(nowInstant(), d.id);
  res.json({ ok: true });
});

router.post("/decks/:id/cards", (req, res) => {
  const d = ownDeck(req, res); if (!d) return;
  const c = cards.parseCard(req.body || {}, { userId: req.user.id });
  if (c.error) return res.status(400).json({ error: c.error });
  const n = db.prepare("SELECT COUNT(*) c FROM study_cards WHERE deck_id = ? AND archived_at IS NULL").get(d.id).c;
  if (n >= 2000) return res.status(400).json({ error: "الحد الأقصى 2000 كرت في الحزمة" });
  const info = db.prepare(
    `INSERT INTO study_cards (deck_id, type, front, back, note, front_image_id, front_audio_id, back_image_id, back_audio_id, position)
     VALUES (?,?,?,?,?,?,?,?,?, (SELECT COALESCE(MAX(position),0)+1 FROM study_cards WHERE deck_id = ?))`
  ).run(d.id, c.type, c.front, c.back, c.note, c.front_image_id, c.front_audio_id, c.back_image_id, c.back_audio_id, d.id);
  res.json({ id: info.lastInsertRowid });
});

function ownCard(req, res) {
  const c = db.prepare(
    "SELECT c.* FROM study_cards c JOIN study_decks d ON d.id = c.deck_id WHERE c.id = ? AND d.owner_student_id = ? AND d.archived_at IS NULL AND c.archived_at IS NULL"
  ).get(req.params.id, req.sid);
  if (!c) res.status(404).json(NOT_FOUND);
  return c;
}

router.put("/cards/:id", (req, res) => {
  const cur = ownCard(req, res); if (!cur) return;
  const c = cards.parseCard({ type: cur.type, ...(req.body || {}) }, { userId: req.user.id });
  if (c.error) return res.status(400).json({ error: c.error });
  db.prepare(
    `UPDATE study_cards SET type=?, front=?, back=?, note=?, front_image_id=?, front_audio_id=?, back_image_id=?, back_audio_id=?, updated_at=? WHERE id=?`
  ).run(c.type, c.front, c.back, c.note, c.front_image_id, c.front_audio_id, c.back_image_id, c.back_audio_id, nowInstant(), cur.id);
  res.json({ ok: true });
});

router.post("/cards/:id/archive", (req, res) => {
  const cur = ownCard(req, res); if (!cur) return;
  db.prepare("UPDATE study_cards SET archived_at = ? WHERE id = ?").run(nowInstant(), cur.id);
  res.json({ ok: true });
});

// ---------- reviewing ----------

router.get("/review", (req, res) => {
  if (req.query.deckId && !cards.activeDecks(req.sid, req.query.deckId).length) return res.status(404).json(NOT_FOUND);
  res.json(cards.queue(req.sid, { deckId: req.query.deckId ? Number(req.query.deckId) : null, limit: 100 }));
});

router.post("/review", (req, res) => {
  const out = cards.applyReview(req.sid, req.body || {});
  if (!out.ok) return res.status(out.status).json({ error: out.error });
  res.json(out);
});

// Offline support: the device downloads a pack, reviews without a connection, and sends
// its ratings back in the order they happened. Each rating carries a clientId, so a
// batch that is sent twice (lost response, retry) is applied only once.
router.get("/offline-pack", (req, res) => res.json(cards.offlinePack(req.sid)));

router.post("/review/batch", (req, res) => {
  const list = (req.body || {}).reviews;
  if (!Array.isArray(list) || list.length > 500) return res.status(400).json({ error: "دفعة المراجعات غير صالحة" });
  const sorted = list.slice().sort((a, b) => String(a.reviewedAt || "").localeCompare(String(b.reviewedAt || "")));
  let earned = 0;
  const results = sorted.map((r) => {
    if (!r || !r.clientId) return { clientId: null, ok: false, error: "clientId مطلوب" };
    const out = cards.applyReview(req.sid, r);
    if (out.ok) earned += out.points || 0;
    // a card deleted meanwhile is "done" for the device: nothing to retry
    return { clientId: String(r.clientId).slice(0, 64), ok: out.ok || out.status === 404, duplicate: !!out.duplicate, error: out.ok ? undefined : out.error };
  });
  res.json({ results, points: earned });
});

router.get("/settings", (req, res) => res.json(cards.settingsOf(req.sid)));
router.put("/settings", (req, res) => {
  const b = req.body || {};
  const n = Number(b.newPerDay);
  if (!Number.isInteger(n) || n < 0 || n > 200) return res.status(400).json({ error: "عدد الكروت الجديدة يوميًا يجب أن يكون بين 0 و200" });
  const t = b.reminderTime ? String(b.reminderTime) : null;
  if (t && !/^([01]\d|2[0-3]):[0-5]\d$/.test(t)) return res.status(400).json({ error: "وقت التذكير غير صالح" });
  db.prepare(
    `INSERT INTO study_settings (student_id, new_per_day, reminder_time, updated_at) VALUES (?,?,?,?)
     ON CONFLICT(student_id) DO UPDATE SET new_per_day = excluded.new_per_day, reminder_time = excluded.reminder_time, updated_at = excluded.updated_at`
  ).run(req.sid, n, t, nowInstant());
  res.json({ ok: true });
});

router.get("/points", (req, res) => res.json(points.totalsForStudent(req.sid)));

module.exports = router;
