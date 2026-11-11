// Media for study material: upload (authenticated) and signed-link download.
const express = require("express");
const { db } = require("../db/db");
const requireAuth = require("../middleware/auth");
const access = require("../utils/studyAccess");
const media = require("../utils/media");

const router = express.Router();

// GET /api/media/:id?e=&s= — no Authorization header (it is an <img>/<audio> source);
// the signed, expiring query string is the permission.
router.get("/:id", (req, res) => {
  if (!media.verify(req.params.id, req.query.e, req.query.s)) return res.status(403).json({ error: "رابط الملف غير صالح أو منتهي" });
  const row = db.prepare("SELECT * FROM media_files WHERE id = ?").get(req.params.id);
  if (!row) return res.status(404).json({ error: "الملف غير موجود" });
  media.send(res, row);
});

// PUT /api/media?kind=image|audio[&courseId=] — the body is the file.
// courseId: material of a course (staff/teacher who manage it). Without courseId: the
// caller's own file (a student's own cards), counted against a 50 MB quota.
router.put("/", requireAuth, async (req, res, next) => {
  const kind = req.query.kind;
  if (!["image", "audio"].includes(kind)) { req.resume(); return res.status(400).json({ error: "نوع الملف غير مدعوم" }); }
  let courseId = null;
  if (req.query.courseId) {
    courseId = Number(req.query.courseId);
    if (req.user.role === "student" || !access.canManageCourse(req.user, courseId)) { req.resume(); return res.status(403).json({ error: "لا تملك صلاحية رفع ملفات لهذا الكورس" }); }
  } else if (req.user.role === "student") {
    const declared = Number(req.headers["content-length"]) || 0;
    if (media.usedByUser(req.user.id) + declared > media.STUDENT_QUOTA) { req.resume(); return res.status(413).json({ error: "امتلأت مساحتك (50 ميغابايت) — احذف بعض الكروت القديمة أو استخدم ملفات أصغر" }); }
  }
  try {
    const f = await media.store(req, kind);
    const info = db
      .prepare("INSERT INTO media_files (owner_user_id, course_id, kind, mime, size_bytes, stored_name, sha256) VALUES (?,?,?,?,?,?,?)")
      .run(req.user.id, courseId, f.kind, f.mime, f.size, f.storedName, f.sha256);
    res.json({ id: info.lastInsertRowid, url: media.urlFor(info.lastInsertRowid), kind: f.kind, sizeBytes: f.size });
  } catch (e) {
    if (e.status) return res.status(e.status).json({ error: e.message });
    next(e);
  }
});

module.exports = router;
