// Student assignments (/api/assignments): the student's own list, details and hand-in.
const express = require("express");
const { db } = require("../db/db");
const requireAuth = require("../middleware/auth");
const { requireRole } = requireAuth;
const { nowInstant } = require("../utils/clock");
const A = require("../utils/assignments");

const router = express.Router();
router.use(requireAuth, requireRole("student"));
router.use((req, res, next) => {
  if (!req.user.linkedStudentId) return res.status(400).json({ error: "هذا الحساب غير مرتبط بسجل طالب" });
  req.sid = req.user.linkedStudentId;
  next();
});

// A deck assignment subscribes the student to the deck so its cards enter the review.
function ensureDeckSubscription(sid, a) {
  if (a.kind === "deck" && a.deck_id) db.prepare("INSERT OR IGNORE INTO study_subscriptions (student_id, deck_id, created_at) VALUES (?,?,?)").run(sid, a.deck_id, nowInstant());
}

router.get("/", (req, res) => {
  const ids = A.studentClassIds(req.sid);
  if (!ids.length) return res.json([]);
  const list = db.prepare(`SELECT * FROM study_assignments WHERE archived_at IS NULL AND class_id IN (${ids.map(() => "?").join(",")}) ORDER BY id DESC`).all(...ids);
  const out = list.map((a) => { ensureDeckSubscription(req.sid, a); return { ...A.assignmentView(a), ...A.progressOf(a, req.sid) }; });
  // open first (by due date), then done
  out.sort((x, y) => (x.done - y.done) || String(x.dueDate || "9999").localeCompare(String(y.dueDate || "9999")) || y.id - x.id);
  res.json(out);
});

router.get("/:id", (req, res) => {
  const a = A.assignmentForStudent(req.sid, req.params.id);
  if (!a) return res.status(404).json({ error: "غير موجود أو غير متاح لك" });
  ensureDeckSubscription(req.sid, a);
  res.json({ ...A.assignmentView(a), ...A.progressOf(a, req.sid) });
});

router.post("/:id/submit", (req, res) => {
  const a = A.assignmentForStudent(req.sid, req.params.id);
  if (!a || a.kind !== "submission") return res.status(404).json({ error: "غير موجود أو غير متاح لك" });
  const r = A.submit(req.sid, a, req.body || {}, req.user.id);
  if (r.error) return res.status(400).json({ error: r.error });
  res.json(r);
});

module.exports = router;
