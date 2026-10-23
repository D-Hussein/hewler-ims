// Curriculum management (LMS phase 2): modules, lessons and attachments of a course.
//
// Used by admin/staff for every course and by teachers for the courses of the classes
// they teach — enforced here per request through utils/lmsAccess, never by the UI.
// Nothing is deleted: modules, lessons and attachments are archived and restorable, so
// student progress and results attached to them are never lost.

const express = require("express");
const { db } = require("../db/db");
const audit = require("../utils/audit");
const { nowInstant } = require("../utils/clock");
const access = require("../utils/lmsAccess");
const { parseModule, parseLesson, text, webUrl, LIMITS } = require("../utils/lmsValidate");
const attachments = require("../utils/attachments");
const curriculumImport = require("../utils/curriculumImport");

const router = express.Router();

const FORBIDDEN = { error: "لا تملك صلاحية إدارة محتوى هذا الكورس" };

// Loads a row and checks the caller may manage the course it belongs to. Sends the
// 404/403 itself and returns null when the request must stop. A missing row and a row in
// a course the caller cannot manage both answer 404 to teachers, so ids of other
// teachers' content cannot be probed.
function loadManaged(req, res, kind, id) {
  const courseId =
    kind === "course" ? Number(id)
      : kind === "module" ? access.courseOfModule(id)
        : kind === "lesson" ? access.courseOfLesson(id)
          : access.courseOfAttachment(id);
  const notFound = { course: "الكورس غير موجود", module: "الوحدة غير موجودة", lesson: "الدرس غير موجود", attachment: "المرفق غير موجود" }[kind];
  if (!courseId) { res.status(404).json({ error: notFound }); return null; }
  if (!access.canManageCourse(req.user, courseId)) {
    if (kind === "course" && !access.isManagerRole(req.user)) res.status(403).json(FORBIDDEN);
    else res.status(404).json({ error: notFound });
    return null;
  }
  return courseId;
}

function attachmentView(a) {
  return {
    id: a.id, kind: a.kind, title: a.title, originalName: a.original_name, mime: a.mime,
    sizeBytes: a.size_bytes, url: a.kind === "link" ? a.url : null, createdAt: a.created_at, archivedAt: a.archived_at,
  };
}

function curriculumOf(courseId, includeArchived) {
  const arch = includeArchived ? "" : "AND archived_at IS NULL";
  const modules = db
    .prepare(`SELECT * FROM course_modules WHERE course_id = ? ${arch} ORDER BY archived_at IS NOT NULL, position, id`)
    .all(courseId);
  const lessonStmt = db.prepare(`SELECT * FROM lessons WHERE module_id = ? ${arch} ORDER BY archived_at IS NOT NULL, position, id`);
  const attStmt = db.prepare(`SELECT * FROM lesson_attachments WHERE lesson_id = ? ${arch} ORDER BY id`);
  return modules.map((m) => ({
    ...m,
    lessons: lessonStmt.all(m.id).map((l) => ({ ...l, attachments: attStmt.all(l.id).map(attachmentView) })),
  }));
}

// ---------- courses ----------

router.get("/courses", (req, res) => {
  const ids = access.managedCourseIds(req.user);
  const rows = db
    .prepare(
      `SELECT c.id, c.name, c.delivery_mode, c.content_status, c.status,
              (SELECT COUNT(*) FROM course_modules m WHERE m.course_id = c.id AND m.archived_at IS NULL) as moduleCount,
              (SELECT COUNT(*) FROM lessons l JOIN course_modules m ON m.id = l.module_id
                WHERE m.course_id = c.id AND l.archived_at IS NULL AND m.archived_at IS NULL) as lessonCount,
              (SELECT COUNT(*) FROM lessons l JOIN course_modules m ON m.id = l.module_id
                WHERE m.course_id = c.id AND l.archived_at IS NULL AND m.archived_at IS NULL AND l.status = 'published') as publishedLessonCount
       FROM courses c WHERE c.archived_at IS NULL ORDER BY c.name COLLATE NOCASE`
    )
    .all()
    .filter((c) => ids === null || ids.includes(c.id));
  res.json(rows);
});

router.get("/courses/:courseId", (req, res) => {
  const courseId = loadManaged(req, res, "course", req.params.courseId);
  if (!courseId) return;
  const course = db
    .prepare("SELECT id, name, description, delivery_mode, content_status, access_after_close, status FROM courses WHERE id = ?")
    .get(courseId);
  res.json({ ...course, canPublishCourse: access.isManagerRole(req.user), modules: curriculumOf(courseId, req.query.includeArchived === "1") });
});

// Publishing a course's curriculum to its students is an approval step reserved for
// admin/staff; teachers prepare and publish individual modules and lessons.
router.post("/courses/:courseId/content-status", (req, res) => {
  const courseId = loadManaged(req, res, "course", req.params.courseId);
  if (!courseId) return;
  if (!access.isManagerRole(req.user)) return res.status(403).json({ error: "نشر الكورس كاملًا يتطلب موافقة الإدارة" });
  const status = (req.body || {}).contentStatus;
  if (!["draft", "published"].includes(status)) return res.status(400).json({ error: "حالة النشر غير صالحة" });
  const course = db.prepare("SELECT name, content_status FROM courses WHERE id = ?").get(courseId);
  db.prepare("UPDATE courses SET content_status = ? WHERE id = ?").run(status, courseId);
  if (course.content_status !== status) {
    audit.record(req, {
      action: audit.ACTIONS.COURSE_CONTENT_STATUS, entity: "course", entityId: courseId,
      summary: `تغيير حالة نشر محتوى الكورس "${course.name}" إلى ${status === "published" ? "منشور" : "مسودة"}`,
      before: { contentStatus: course.content_status }, after: { contentStatus: status },
    });
  }
  res.json({ ok: true });
});

// ---------- modules ----------

router.post("/courses/:courseId/modules", (req, res) => {
  const courseId = loadManaged(req, res, "course", req.params.courseId);
  if (!courseId) return;
  const p = parseModule(req.body || {}, null);
  if (!p.ok) return res.status(400).json({ error: p.error });
  const next = db.prepare("SELECT COALESCE(MAX(position), 0) + 1 as n FROM course_modules WHERE course_id = ?").get(courseId).n;
  const info = db
    .prepare("INSERT INTO course_modules (course_id, title, description, position, status, release_at) VALUES (?,?,?,?,?,?)")
    .run(courseId, p.values.title, p.values.description, next, p.values.status, p.values.releaseAt);
  res.json({ id: info.lastInsertRowid });
});

router.put("/modules/:id", (req, res) => {
  if (!loadManaged(req, res, "module", req.params.id)) return;
  const current = db.prepare("SELECT * FROM course_modules WHERE id = ?").get(req.params.id);
  const p = parseModule(req.body || {}, current);
  if (!p.ok) return res.status(400).json({ error: p.error });
  db.prepare("UPDATE course_modules SET title=?, description=?, status=?, release_at=?, updated_at=? WHERE id=?")
    .run(p.values.title, p.values.description, p.values.status, p.values.releaseAt, nowInstant(), current.id);
  res.json({ ok: true });
});

// Reordering takes the complete list of the parent's active children, so a stale client
// (or a forged request) cannot silently drop or duplicate items.
function applyOrder(res, table, parentCol, parentId, order) {
  if (!Array.isArray(order) || order.length > 1000) { res.status(400).json({ error: "الترتيب المرسل غير صالح" }); return false; }
  const ids = db.prepare(`SELECT id FROM ${table} WHERE ${parentCol} = ? AND archived_at IS NULL`).all(parentId).map((r) => r.id);
  const sent = order.map(Number);
  const same = sent.length === ids.length && new Set(sent).size === sent.length && sent.every((id) => ids.includes(id));
  if (!same) { res.status(400).json({ error: "الترتيب لا يطابق العناصر الحالية — حدّث الصفحة وحاول مجددًا" }); return false; }
  const stmt = db.prepare(`UPDATE ${table} SET position = ?, updated_at = ? WHERE id = ?`);
  const now = nowInstant();
  db.transaction(() => sent.forEach((id, i) => stmt.run(i + 1, now, id)))();
  return true;
}

router.post("/courses/:courseId/modules/reorder", (req, res) => {
  const courseId = loadManaged(req, res, "course", req.params.courseId);
  if (!courseId) return;
  if (applyOrder(res, "course_modules", "course_id", courseId, (req.body || {}).order)) res.json({ ok: true });
});

function setArchived(table, id, archived) {
  db.prepare(`UPDATE ${table} SET archived_at = ?, updated_at = ? WHERE id = ?`).run(archived ? nowInstant() : null, nowInstant(), id);
}

router.post("/modules/:id/archive", (req, res) => {
  if (!loadManaged(req, res, "module", req.params.id)) return;
  const m = db.prepare("SELECT * FROM course_modules WHERE id = ?").get(req.params.id);
  if (m.archived_at) return res.json({ ok: true, alreadyArchived: true });
  setArchived("course_modules", m.id, true);
  audit.record(req, { action: audit.ACTIONS.LMS_CONTENT_ARCHIVE, entity: "course_module", entityId: m.id, summary: `أرشفة الوحدة "${m.title}"` });
  res.json({ ok: true });
});

router.post("/modules/:id/restore", (req, res) => {
  if (!loadManaged(req, res, "module", req.params.id)) return;
  const m = db.prepare("SELECT * FROM course_modules WHERE id = ?").get(req.params.id);
  if (!m.archived_at) return res.status(400).json({ error: "هذه الوحدة غير مؤرشفة" });
  const next = db.prepare("SELECT COALESCE(MAX(position), 0) + 1 as n FROM course_modules WHERE course_id = ? AND archived_at IS NULL").get(m.course_id).n;
  db.prepare("UPDATE course_modules SET archived_at = NULL, position = ?, updated_at = ? WHERE id = ?").run(next, nowInstant(), m.id);
  audit.record(req, { action: audit.ACTIONS.LMS_CONTENT_RESTORE, entity: "course_module", entityId: m.id, summary: `استعادة الوحدة "${m.title}"` });
  res.json({ ok: true });
});

// ---------- lessons ----------

router.post("/modules/:id/lessons", (req, res) => {
  if (!loadManaged(req, res, "module", req.params.id)) return;
  const m = db.prepare("SELECT * FROM course_modules WHERE id = ?").get(req.params.id);
  if (m.archived_at) return res.status(400).json({ error: "لا يمكن إضافة دروس إلى وحدة مؤرشفة" });
  const p = parseLesson(req.body || {}, null);
  if (!p.ok) return res.status(400).json({ error: p.error });
  const v = p.values;
  const next = db.prepare("SELECT COALESCE(MAX(position), 0) + 1 as n FROM lessons WHERE module_id = ?").get(m.id).n;
  const info = db
    .prepare(
      `INSERT INTO lessons (module_id, title, description, position, duration_minutes, status, release_mode,
                            manually_unlocked, available_at, tags, created_by)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`
    )
    .run(m.id, v.title, v.description, next, v.durationMinutes, v.status, v.releaseMode, v.manuallyUnlocked, v.availableAt, v.tags, req.user.id);
  res.json({ id: info.lastInsertRowid });
});

router.put("/lessons/:id", (req, res) => {
  const courseId = loadManaged(req, res, "lesson", req.params.id);
  if (!courseId) return;
  const current = db.prepare("SELECT * FROM lessons WHERE id = ?").get(req.params.id);
  const b = req.body || {};
  const p = parseLesson(b, current);
  if (!p.ok) return res.status(400).json({ error: p.error });
  const v = p.values;

  // Optional move to another module — only within the same course, never into an
  // archived module. The lesson goes to the end of its new module.
  let moduleId = current.module_id;
  let position = current.position;
  if (b.moduleId !== undefined && Number(b.moduleId) !== current.module_id) {
    const target = db.prepare("SELECT * FROM course_modules WHERE id = ?").get(b.moduleId);
    if (!target || target.course_id !== courseId || target.archived_at) {
      return res.status(400).json({ error: "لا يمكن نقل الدرس إلا إلى وحدة نشطة في الكورس نفسه" });
    }
    moduleId = target.id;
    position = db.prepare("SELECT COALESCE(MAX(position), 0) + 1 as n FROM lessons WHERE module_id = ?").get(target.id).n;
  }

  db.prepare(
    `UPDATE lessons SET module_id=?, position=?, title=?, description=?, duration_minutes=?, status=?, release_mode=?,
            manually_unlocked=?, available_at=?, tags=?, updated_at=? WHERE id=?`
  ).run(moduleId, position, v.title, v.description, v.durationMinutes, v.status, v.releaseMode, v.manuallyUnlocked, v.availableAt, v.tags, nowInstant(), current.id);
  if (current.status !== v.status || current.manually_unlocked !== v.manuallyUnlocked) {
    audit.record(req, {
      action: audit.ACTIONS.LMS_LESSON_RELEASE, entity: "lesson", entityId: current.id,
      summary: `تغيير نشر/فتح الدرس "${v.title}"`,
      before: { status: current.status, manuallyUnlocked: current.manually_unlocked },
      after: { status: v.status, manuallyUnlocked: v.manuallyUnlocked },
    });
  }
  res.json({ ok: true });
});

router.post("/modules/:id/lessons/reorder", (req, res) => {
  if (!loadManaged(req, res, "module", req.params.id)) return;
  if (applyOrder(res, "lessons", "module_id", Number(req.params.id), (req.body || {}).order)) res.json({ ok: true });
});

router.post("/lessons/:id/archive", (req, res) => {
  if (!loadManaged(req, res, "lesson", req.params.id)) return;
  const l = db.prepare("SELECT * FROM lessons WHERE id = ?").get(req.params.id);
  if (l.archived_at) return res.json({ ok: true, alreadyArchived: true });
  setArchived("lessons", l.id, true);
  audit.record(req, { action: audit.ACTIONS.LMS_CONTENT_ARCHIVE, entity: "lesson", entityId: l.id, summary: `أرشفة الدرس "${l.title}"` });
  res.json({ ok: true });
});

router.post("/lessons/:id/restore", (req, res) => {
  if (!loadManaged(req, res, "lesson", req.params.id)) return;
  const l = db.prepare("SELECT * FROM lessons WHERE id = ?").get(req.params.id);
  if (!l.archived_at) return res.status(400).json({ error: "هذا الدرس غير مؤرشف" });
  const m = db.prepare("SELECT archived_at FROM course_modules WHERE id = ?").get(l.module_id);
  if (m.archived_at) return res.status(400).json({ error: "استعد الوحدة أولًا" });
  const next = db.prepare("SELECT COALESCE(MAX(position), 0) + 1 as n FROM lessons WHERE module_id = ? AND archived_at IS NULL").get(l.module_id).n;
  db.prepare("UPDATE lessons SET archived_at = NULL, position = ?, updated_at = ? WHERE id = ?").run(next, nowInstant(), l.id);
  audit.record(req, { action: audit.ACTIONS.LMS_CONTENT_RESTORE, entity: "lesson", entityId: l.id, summary: `استعادة الدرس "${l.title}"` });
  res.json({ ok: true });
});

// ---------- bulk import ----------

// body: { format: "csv" | "json", content: "<file text>", publish?: boolean }
// preview never writes; commit writes everything or nothing.
function importHandler(dryRun) {
  return (req, res) => {
    const courseId = loadManaged(req, res, "course", req.params.courseId);
    if (!courseId) return;
    const b = req.body || {};
    const parsed = curriculumImport.parse(b.format, b.content);
    if (parsed.errors) return res.status(400).json({ error: "الملف يحتوي على أخطاء ولم يُستورد أي شيء", errors: parsed.errors });
    const publish = b.publish === true;
    const report = curriculumImport.run(courseId, parsed.modules, { publish, userId: req.user.id, dryRun });
    if (!dryRun) {
      audit.record(req, {
        action: audit.ACTIONS.LMS_IMPORT, entity: "course", entityId: courseId,
        summary: `استيراد منهاج: ${report.modules.created} وحدة جديدة، ${report.lessons.created} درس جديد، ${report.lessons.updated} درس محدّث، ${report.lessons.skipped} متجاوز${publish ? " (منشور)" : " (مسودة)"}`,
        after: { modules: report.modules, lessons: report.lessons, links: report.links, publish },
      });
    }
    res.json({ dryRun, publish, ...report });
  };
}
router.post("/courses/:courseId/import/preview", importHandler(true));
router.post("/courses/:courseId/import/commit", importHandler(false));

// ---------- attachments ----------

// Raw upload: the request body IS the file (Content-Type: application/octet-stream),
// streamed to disk. ?filename= carries the original name, ?title= an optional label.
// Uploading the identical file to the same lesson twice (double click, retry after a
// dropped response) returns the existing attachment instead of a duplicate.
router.put("/lessons/:id/attachments", async (req, res, next) => {
  if (!loadManaged(req, res, "lesson", req.params.id)) return req.resume();
  const lesson = db.prepare("SELECT * FROM lessons WHERE id = ?").get(req.params.id);
  if (lesson.archived_at) { req.resume(); return res.status(400).json({ error: "لا يمكن إرفاق ملفات بدرس مؤرشف" }); }
  const original = attachments.sanitizeFilename(req.query.filename);
  const type = original && attachments.typeFor(original);
  if (!type) {
    req.resume();
    return res.status(400).json({ error: "نوع الملف غير مسموح. المسموح: " + Object.keys(attachments.TYPES).join(" ") });
  }
  const t = text(req.query.title, { field: "عنوان المرفق", max: LIMITS.title });
  if (!t.ok) { req.resume(); return res.status(400).json({ error: t.error }); }
  try {
    const stored = await attachments.storeUpload(req, type);
    const dup = db
      .prepare("SELECT id FROM lesson_attachments WHERE lesson_id = ? AND sha256 = ? AND archived_at IS NULL")
      .get(lesson.id, stored.sha256);
    if (dup) {
      attachments.removeStored(stored.storedName);
      return res.json({ id: dup.id, duplicate: true });
    }
    const info = db
      .prepare(
        `INSERT INTO lesson_attachments (lesson_id, kind, title, original_name, stored_name, mime, size_bytes, sha256, created_by)
         VALUES (?, 'file', ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(lesson.id, t.value || original, original, stored.storedName, type.mime, stored.size, stored.sha256, req.user.id);
    res.json({ id: info.lastInsertRowid });
  } catch (e) {
    if (e.status) return res.status(e.status).json({ error: e.message });
    next(e);
  }
});

router.post("/lessons/:id/attachment-links", (req, res) => {
  if (!loadManaged(req, res, "lesson", req.params.id)) return;
  const b = req.body || {};
  const t = text(b.title, { field: "عنوان الرابط", max: LIMITS.title, required: true });
  if (!t.ok) return res.status(400).json({ error: t.error });
  const u = webUrl(b.url, "الرابط");
  if (!u.ok) return res.status(400).json({ error: u.error });
  const info = db
    .prepare("INSERT INTO lesson_attachments (lesson_id, kind, title, url, created_by) VALUES (?, 'link', ?, ?, ?)")
    .run(req.params.id, t.value, u.value, req.user.id);
  res.json({ id: info.lastInsertRowid });
});

router.get("/attachments/:id/download", (req, res) => {
  if (!loadManaged(req, res, "attachment", req.params.id)) return;
  const a = db.prepare("SELECT * FROM lesson_attachments WHERE id = ?").get(req.params.id);
  if (a.kind !== "file") return res.status(400).json({ error: "هذا المرفق رابط وليس ملفًا" });
  attachments.sendAttachment(res, a);
});

router.post("/attachments/:id/archive", (req, res) => {
  if (!loadManaged(req, res, "attachment", req.params.id)) return;
  const a = db.prepare("SELECT * FROM lesson_attachments WHERE id = ?").get(req.params.id);
  if (!a.archived_at) {
    db.prepare("UPDATE lesson_attachments SET archived_at = ? WHERE id = ?").run(nowInstant(), a.id);
    audit.record(req, { action: audit.ACTIONS.LMS_CONTENT_ARCHIVE, entity: "lesson_attachment", entityId: a.id, summary: `أرشفة المرفق "${a.title}"` });
  }
  res.json({ ok: true });
});

router.post("/attachments/:id/restore", (req, res) => {
  if (!loadManaged(req, res, "attachment", req.params.id)) return;
  const parent = db.prepare("SELECT l.archived_at FROM lesson_attachments a JOIN lessons l ON l.id = a.lesson_id WHERE a.id = ?").get(req.params.id);
  if (parent.archived_at) return res.status(400).json({ error: "استعد الدرس أولًا" });
  db.prepare("UPDATE lesson_attachments SET archived_at = NULL WHERE id = ?").run(req.params.id);
  res.json({ ok: true });
});

module.exports = router;
