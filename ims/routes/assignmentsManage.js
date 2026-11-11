// Assignments for staff/teachers (/api/assignments-manage). A teacher assigns work to the
// classes they teach and sees, per student, only: done or not, when, score, and what was
// handed in for "submission" assignments.
const express = require("express");
const { db } = require("../db/db");
const { nowInstant } = require("../utils/clock");
const audit = require("../utils/audit");
const access = require("../utils/studyAccess");
const A = require("../utils/assignments");
const { notify, userOfStudent } = require("../utils/notify");

const router = express.Router();
const NOT_FOUND = { error: "غير موجود" };

// Classes of a course the caller may assign to.
router.get("/classes", (req, res) => {
  const courseId = Number(req.query.courseId);
  if (!access.canManageCourse(req.user, courseId)) return res.status(404).json({ error: "الكورس غير موجود" });
  const rows = db.prepare("SELECT id, name, status FROM classes WHERE course_id = ? AND archived_at IS NULL ORDER BY name").all(courseId);
  res.json(rows.filter((c) => A.canManageClass(req.user, c.id)));
});

router.get("/", (req, res) => {
  const courseId = Number(req.query.courseId);
  if (!access.canManageCourse(req.user, courseId)) return res.status(404).json({ error: "الكورس غير موجود" });
  const rows = db.prepare(`SELECT * FROM study_assignments WHERE course_id = ? ${req.query.includeArchived === "1" ? "" : "AND archived_at IS NULL"} ORDER BY id DESC`).all(courseId)
    .filter((a) => A.canManageClass(req.user, a.class_id));
  res.json(rows.map((a) => {
    const students = A.studentsOfClass(a.class_id);
    const st = students.map((s) => A.progressOf(a, s.id));
    const scores = st.filter((x) => x.done && x.scorePercent !== null).map((x) => x.scorePercent);
    return { ...A.assignmentView(a), students: students.length, done: st.filter((x) => x.done).length, averageScore: scores.length ? Math.round(scores.reduce((p, c) => p + c, 0) / scores.length) : null };
  }));
});

function parse(b, cur) {
  const out = {};
  const title = b.title === undefined && cur ? cur.title : String(b.title || "").trim().slice(0, 150);
  if (!title) return { error: "عنوان الوظيفة مطلوب" };
  out.title = title;
  out.instructions = b.instructions === undefined && cur ? cur.instructions : (b.instructions ? String(b.instructions).trim().slice(0, 3000) : null);
  const due = b.dueDate === undefined && cur ? cur.due_date : (b.dueDate || null);
  if (due && !/^\d{4}-\d{2}-\d{2}$/.test(due)) return { error: "تاريخ التسليم غير صالح" };
  out.due_date = due;
  const min = b.minScore === undefined && cur ? cur.min_score : (b.minScore === null || b.minScore === "" || b.minScore === undefined ? null : Number(b.minScore));
  if (min !== null && (!Number.isInteger(min) || min < 0 || min > 100)) return { error: "الحد الأدنى للنتيجة بين 0 و100" };
  out.min_score = min;
  return out;
}

router.post("/", (req, res) => {
  const b = req.body || {};
  const cl = A.canManageClass(req.user, Number(b.classId));
  if (!cl || cl.archived_at) return res.status(404).json({ error: "الفصل غير موجود" });
  if (!A.KINDS.includes(b.kind)) return res.status(400).json({ error: "نوع الوظيفة غير صالح" });
  const p = parse(b, null);
  if (p.error) return res.status(400).json({ error: p.error });
  let practiceSetId = null; let deckId = null;
  if (b.kind === "practice") {
    const s = db.prepare("SELECT * FROM practice_sets WHERE id = ? AND course_id = ? AND archived_at IS NULL").get(Number(b.practiceSetId), cl.course_id);
    if (!s) return res.status(400).json({ error: "اختر تدريبًا من هذا الكورس" });
    if (s.status !== "published") return res.status(400).json({ error: "انشر التدريب أولًا ليتمكن الطلاب من فتحه" });
    practiceSetId = s.id;
  } else if (b.kind === "deck") {
    const d = db.prepare("SELECT * FROM study_decks WHERE id = ? AND course_id = ? AND owner_student_id IS NULL AND archived_at IS NULL").get(Number(b.deckId), cl.course_id);
    if (!d) return res.status(400).json({ error: "اختر حزمة كروت من هذا الكورس" });
    if (d.status !== "published") return res.status(400).json({ error: "انشر الحزمة أولًا ليتمكن الطلاب من دراستها" });
    deckId = d.id;
  } else {
    p.min_score = null;
  }
  const info = db.prepare(
    `INSERT INTO study_assignments (course_id, class_id, kind, title, instructions, practice_set_id, deck_id, min_score, due_date, created_by)
     VALUES (?,?,?,?,?,?,?,?,?,?)`
  ).run(cl.course_id, cl.id, b.kind, p.title, p.instructions, practiceSetId, deckId, b.kind === "practice" ? p.min_score : null, p.due_date, req.user.id);
  const a = db.prepare("SELECT * FROM study_assignments WHERE id = ?").get(info.lastInsertRowid);
  // A deck assignment puts the deck into each student's review right away (students who
  // join the class later are subscribed when they open their assignments).
  if (deckId) {
    const sub = db.prepare("INSERT OR IGNORE INTO study_subscriptions (student_id, deck_id, created_at) VALUES (?,?,?)");
    db.transaction(() => A.studentsOfClass(cl.id).forEach((s) => sub.run(s.id, deckId, nowInstant())))();
  }
  A.notifyNew(a);
  res.json({ id: a.id });
});

function managed(req, res) {
  const a = A.assignmentForManager(req.user, req.params.id);
  if (!a) res.status(404).json(NOT_FOUND);
  return a;
}

router.get("/:id", (req, res) => {
  const a = managed(req, res); if (!a) return;
  const students = A.studentsOfClass(a.class_id);
  res.json({ ...A.assignmentView(a), students: students.map((s) => ({ studentId: s.id, name: s.name, ...A.progressOf(a, s.id) })) });
});

router.put("/:id", (req, res) => {
  const a = managed(req, res); if (!a) return;
  const p = parse(req.body || {}, a);
  if (p.error) return res.status(400).json({ error: p.error });
  db.prepare("UPDATE study_assignments SET title=?, instructions=?, due_date=?, min_score=?, updated_at=? WHERE id=?")
    .run(p.title, p.instructions, p.due_date, a.kind === "practice" ? p.min_score : null, nowInstant(), a.id);
  res.json({ ok: true });
});

router.post("/:id/archive", (req, res) => {
  const a = managed(req, res); if (!a) return;
  db.prepare("UPDATE study_assignments SET archived_at = ? WHERE id = ?").run(nowInstant(), a.id);
  res.json({ ok: true });
});
router.post("/:id/restore", (req, res) => {
  const a = managed(req, res); if (!a) return;
  db.prepare("UPDATE study_assignments SET archived_at = NULL WHERE id = ?").run(a.id);
  res.json({ ok: true });
});

// Feedback (and an optional score) on a hand-in. Audited: it is a grade.
router.post("/:id/review/:studentId", (req, res) => {
  const a = managed(req, res); if (!a) return;
  if (a.kind !== "submission") return res.status(400).json({ error: "التقييم للوظائف من نوع «تسليم» فقط" });
  const sid = Number(req.params.studentId);
  const st = A.statusRow(a.id, sid);
  if (!st || !st.submitted_at) return res.status(404).json({ error: "لا يوجد تسليم من هذا الطالب" });
  const b = req.body || {};
  const feedback = b.feedback ? String(b.feedback).trim().slice(0, 2000) : null;
  const score = b.scorePercent === null || b.scorePercent === "" || b.scorePercent === undefined ? null : Number(b.scorePercent);
  if (score !== null && (!Number.isInteger(score) || score < 0 || score > 100)) return res.status(400).json({ error: "النتيجة بين 0 و100" });
  A.upsertStatus(a.id, sid, { feedback, score_percent: score, reviewed_at: nowInstant(), reviewed_by: req.user.id });
  audit.record(req, { action: audit.ACTIONS.ASSIGNMENT_REVIEW, entity: "study_assignment", entityId: a.id, summary: `تقييم تسليم الطالب #${sid} في الوظيفة "${a.title}"`, before: { score: st.score_percent }, after: { score } });
  notify([userOfStudent(sid)], { type: "assignment_feedback", title: `ملاحظات المعلم: ${a.title}`, body: feedback ? feedback.slice(0, 120) : null, link: `#/study/assignment/${a.id}` });
  res.json({ ok: true });
});

module.exports = router;
