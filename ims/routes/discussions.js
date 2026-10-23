// Discussion moderation for admin/staff and the course's teachers (LMS phase 8).

const express = require("express");
const { db } = require("../db/db");
const audit = require("../utils/audit");
const { nowInstant } = require("../utils/clock");
const access = require("../utils/lmsAccess");
const discussions = require("../utils/discussions");
const { notify } = require("../utils/notify");

const router = express.Router();

function viewerOf(req) {
  const role = req.user.role;
  return { userId: req.user.id, role, name: req.user.name, studentId: null, manager: true };
}
function managedLesson(req, res, lessonId) {
  const courseId = access.courseOfLesson(lessonId);
  if (!courseId || !access.canManageCourse(req.user, courseId)) { res.status(404).json({ error: "الدرس غير موجود" }); return null; }
  return db.prepare("SELECT * FROM lessons WHERE id = ?").get(lessonId);
}
function managedPost(req, res) {
  const p = db.prepare("SELECT * FROM lesson_posts WHERE id = ?").get(req.params.postId);
  if (!p) { res.status(404).json({ error: "المشاركة غير موجودة" }); return null; }
  return managedLesson(req, res, p.lesson_id) ? p : null;
}

router.get("/lessons/:lessonId", (req, res) => {
  const lesson = managedLesson(req, res, req.params.lessonId);
  if (!lesson) return;
  const m = db.prepare("SELECT m.title as module_title, c.id as course_id, c.name as course_name FROM course_modules m JOIN courses c ON c.id = m.course_id WHERE m.id = ?").get(lesson.module_id);
  res.json({ id: lesson.id, title: lesson.title, moduleTitle: m.module_title, courseId: m.course_id, courseName: m.course_name });
});

router.get("/lessons/:lessonId/posts", (req, res) => {
  if (!managedLesson(req, res, req.params.lessonId)) return;
  res.json(discussions.listThreads(Number(req.params.lessonId), viewerOf(req)));
});

router.post("/lessons/:lessonId/posts", (req, res) => {
  const lesson = managedLesson(req, res, req.params.lessonId);
  if (!lesson) return;
  const b = req.body || {};
  const out = discussions.createPost({ lessonId: lesson.id, author: viewerOf(req), kind: b.kind || "comment", body: b.body, parentId: b.parentId });
  if (!out.ok) return res.status(out.status).json({ error: out.error });
  if (out.parent && out.parent.author_user_id && out.parent.author_user_id !== req.user.id) {
    notify([out.parent.author_user_id], {
      type: "post.reply", title: `ردّ ${req.user.name} على ${out.parent.kind === "question" ? "سؤالك" : "مشاركتك"} في "${lesson.title}"`,
      body: String(b.body).slice(0, 120), link: out.parent.author_role === "student" ? `#/lesson/${lesson.id}` : null,
    });
  }
  res.json({ id: out.id });
});

router.put("/posts/:postId", (req, res) => {
  const p = managedPost(req, res);
  if (!p) return;
  const out = discussions.editPost(p, viewerOf(req), (req.body || {}).body);
  if (!out.ok) return res.status(out.status).json({ error: out.error });
  res.json({ ok: true });
});

// Moderation: delete any post in a managed course. The removed text is kept in the
// audit log so a moderation decision can always be reviewed.
router.delete("/posts/:postId", (req, res) => {
  const p = managedPost(req, res);
  if (!p) return;
  if (!p.deleted_at) {
    discussions.softDelete(p, req.user.id);
    if (p.author_user_id !== req.user.id) {
      audit.record(req, { action: audit.ACTIONS.POST_MODERATE, entity: "lesson_post", entityId: p.id, summary: `حذف مشاركة ${p.author_name} من نقاش درس`, before: { body: p.body, author: p.author_name } });
    }
  }
  res.json({ ok: true });
});

router.post("/posts/:postId/pin", (req, res) => {
  const p = managedPost(req, res);
  if (!p) return;
  if (p.parent_id) return res.status(400).json({ error: "يمكن تثبيت المشاركات الرئيسية فقط" });
  db.prepare("UPDATE lesson_posts SET pinned = ?, updated_at = ? WHERE id = ?").run((req.body || {}).pinned === false ? 0 : 1, nowInstant(), p.id);
  res.json({ ok: true });
});

router.post("/posts/:postId/status", (req, res) => {
  const p = managedPost(req, res);
  if (!p) return;
  const status = (req.body || {}).status;
  if (p.kind !== "question" || !["open", "answered", "resolved"].includes(status)) return res.status(400).json({ error: "حالة غير صالحة" });
  db.prepare("UPDATE lesson_posts SET status = ?, updated_at = ? WHERE id = ?").run(status, nowInstant(), p.id);
  res.json({ ok: true });
});

// Open (unanswered) questions across the courses this user manages.
router.get("/unanswered", (req, res) => {
  const ids = access.managedCourseIds(req.user);
  const rows = db
    .prepare(
      `SELECT p.id, p.body, p.author_name, p.created_at, p.visibility, l.id as lesson_id, l.title as lesson_title,
              m.course_id, c.name as course_name
       FROM lesson_posts p JOIN lessons l ON l.id = p.lesson_id JOIN course_modules m ON m.id = l.module_id
       JOIN courses c ON c.id = m.course_id
       WHERE p.kind = 'question' AND p.status = 'open' AND p.deleted_at IS NULL AND c.archived_at IS NULL
       ORDER BY p.id`
    )
    .all()
    .filter((r) => ids === null || ids.includes(r.course_id));
  res.json(rows);
});

module.exports = router;
