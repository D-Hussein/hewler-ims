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
const video = require("../utils/video");
const progress = require("../utils/lmsProgress");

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

function videoView(a) {
  if (!a) return null;
  return {
    id: a.id, provider: a.provider, externalId: a.external_id, status: a.status, title: a.title,
    durationSeconds: a.duration_seconds, error: a.error, attempts: a.attempts, updatedAt: a.updated_at,
  };
}

function curriculumOf(courseId, includeArchived) {
  const arch = includeArchived ? "" : "AND archived_at IS NULL";
  const modules = db
    .prepare(`SELECT * FROM course_modules WHERE course_id = ? ${arch} ORDER BY archived_at IS NOT NULL, position, id`)
    .all(courseId);
  const lessonStmt = db.prepare(`SELECT * FROM lessons WHERE module_id = ? ${arch} ORDER BY archived_at IS NOT NULL, position, id`);
  const attStmt = db.prepare(`SELECT * FROM lesson_attachments WHERE lesson_id = ? ${arch} ORDER BY id`);
  const videoStmt = db.prepare("SELECT * FROM video_assets WHERE id = ?");
  return modules.map((m) => ({
    ...m,
    lessons: lessonStmt.all(m.id).map((l) => ({
      ...l,
      attachments: attStmt.all(l.id).map(attachmentView),
      video: l.video_asset_id ? videoView(videoStmt.get(l.video_asset_id)) : null,
    })),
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

// ---------- progress reports ----------

// A teacher sees only the students of the classes they teach; admin/staff see everyone.
router.get("/courses/:courseId/progress", (req, res) => {
  const courseId = loadManaged(req, res, "course", req.params.courseId);
  if (!courseId) return;
  const teacherId = access.isManagerRole(req.user) ? null : req.user.linkedTeacherId;
  const course = db.prepare("SELECT id, name, delivery_mode, content_status FROM courses WHERE id = ?").get(courseId);
  res.json({ course, ...progress.courseReport(courseId, teacherId) });
});

router.get("/progress-overview", (req, res) => {
  const ids = access.managedCourseIds(req.user);
  const teacherId = access.isManagerRole(req.user) ? null : req.user.linkedTeacherId;
  const courses = db.prepare("SELECT id, name FROM courses WHERE archived_at IS NULL ORDER BY name COLLATE NOCASE").all()
    .filter((c) => ids === null || ids.includes(c.id));
  res.json(courses.map((c) => ({ id: c.id, name: c.name, ...progress.courseReport(c.id, teacherId).summary })));
});

// One student's online progress across their courses — for the admin student profile.
router.get("/students/:studentId/progress", (req, res) => {
  if (!access.isManagerRole(req.user)) return res.status(403).json(FORBIDDEN);
  const student = db.prepare("SELECT id FROM students WHERE id = ?").get(req.params.studentId);
  if (!student) return res.status(404).json({ error: "الطالب غير موجود" });
  const courses = db
    .prepare(
      `SELECT DISTINCT c.id, c.name, c.delivery_mode FROM class_students cs JOIN classes cl ON cl.id = cs.class_id
       JOIN courses c ON c.id = cl.course_id WHERE cs.student_id = ? AND c.archived_at IS NULL ORDER BY c.name COLLATE NOCASE`
    )
    .all(student.id)
    .map((c) => ({ ...c, ...progress.studentCourseProgress(student.id, c.id) }))
    .filter((c) => c.totalLessons > 0);
  res.json(courses);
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
  // The gating quiz must belong to the same course and must not sit inside the module it
  // unlocks (that module could then never be opened).
  if (p.values.prerequisiteQuizId) {
    const q = db.prepare("SELECT * FROM quizzes WHERE id = ?").get(p.values.prerequisiteQuizId);
    if (!q || q.course_id !== current.course_id || q.archived_at) return res.status(400).json({ error: "الاختبار المطلوب غير موجود في هذا الكورس" });
    if (q.module_id === current.id) return res.status(400).json({ error: "لا يمكن أن تشترط الوحدة اجتياز اختبار موجود داخلها" });
  }
  db.prepare("UPDATE course_modules SET title=?, description=?, status=?, release_at=?, prerequisite_quiz_id=?, updated_at=? WHERE id=?")
    .run(p.values.title, p.values.description, p.values.status, p.values.releaseAt, p.values.prerequisiteQuizId, nowInstant(), current.id);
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

// ---------- video ----------
//
// Flows:
//  link   — PUT /lessons/:id/video { provider, reference } attaches an existing video
//           (YouTube/Vimeo link, or a Bunny GUID).
//  upload — POST /lessons/:id/video/upload creates a Bunny video and returns a signed,
//           expiring TUS upload the browser sends DIRECTLY to Bunny; then
//           POST /videos/:id/refresh reads the processing status back. A failed upload is
//           retried with POST /videos/:id/retry (new provider object, attempts + 1).
// A student only ever sees a video whose status is "ready" (Phase 5 enforces this).

function loadManagedAsset(req, res) {
  const a = db.prepare("SELECT * FROM video_assets WHERE id = ?").get(req.params.id);
  if (!a || !access.canManageCourse(req.user, a.course_id)) { res.status(404).json({ error: "الفيديو غير موجود" }); return null; }
  return a;
}
function setAsset(id, fields) {
  const keys = Object.keys(fields);
  db.prepare(`UPDATE video_assets SET ${keys.map((k) => k + " = ?").join(", ")}, updated_at = ? WHERE id = ?`)
    .run(...keys.map((k) => fields[k]), nowInstant(), id);
}
function providerFailure(res, e, next) {
  if (e && e.isProviderError) return res.status(502).json({ error: e.message, retryable: e.retryable });
  next(e);
}

router.get("/video-providers", (req, res) => {
  res.json(video.describeProviders());
});

router.put("/lessons/:id/video", async (req, res, next) => {
  const courseId = loadManaged(req, res, "lesson", req.params.id);
  if (!courseId) return;
  const b = req.body || {};
  const provider = video.get(b.provider);
  if (!provider) return res.status(400).json({ error: "مزود الفيديو غير معروف" });
  if (!provider.configured()) return res.status(400).json({ error: "مزود الفيديو غير مُعدّ على الخادم" });
  const ref = provider.parseReference(b.reference);
  if (!ref.ok) return res.status(400).json({ error: ref.error });
  const lesson = db.prepare("SELECT * FROM lessons WHERE id = ?").get(req.params.id);
  try {
    // YouTube/Vimeo links cannot be verified without their APIs; they are marked ready
    // and play (or show the provider's own error) in the embed. Bunny is checked.
    let status = "ready";
    let durationSeconds = null;
    if (provider.fetchStatus) ({ status, durationSeconds } = await provider.fetchStatus(ref.externalId));
    const info = db
      .prepare("INSERT INTO video_assets (course_id, provider, external_id, status, title, duration_seconds, created_by) VALUES (?,?,?,?,?,?,?)")
      .run(courseId, provider.id, ref.externalId, status, lesson.title, durationSeconds, req.user.id);
    db.prepare("UPDATE lessons SET video_asset_id = ?, updated_at = ? WHERE id = ?").run(info.lastInsertRowid, nowInstant(), lesson.id);
    res.json({ id: info.lastInsertRowid, status });
  } catch (e) { providerFailure(res, e, next); }
});

router.delete("/lessons/:id/video", (req, res) => {
  if (!loadManaged(req, res, "lesson", req.params.id)) return;
  db.prepare("UPDATE lessons SET video_asset_id = NULL, updated_at = ? WHERE id = ?").run(nowInstant(), req.params.id);
  res.json({ ok: true });
});

router.post("/lessons/:id/video/upload", async (req, res, next) => {
  const courseId = loadManaged(req, res, "lesson", req.params.id);
  if (!courseId) return;
  const provider = video.get("bunny");
  if (!provider.configured()) {
    return res.status(400).json({ error: "الرفع المباشر يتطلب إعداد Bunny Stream على الخادم (راجع docs/LMS_SETUP.md). يمكنك ربط فيديو YouTube بدلًا من ذلك." });
  }
  const lesson = db.prepare("SELECT * FROM lessons WHERE id = ?").get(req.params.id);
  const current = lesson.video_asset_id ? db.prepare("SELECT * FROM video_assets WHERE id = ?").get(lesson.video_asset_id) : null;
  // A double click or a page reload while an upload is in progress must not create a
  // second provider video: re-sign the unfinished one so the browser can resume it.
  if (current && current.provider === "bunny" && current.external_id && ["pending", "uploading"].includes(current.status) && !(req.body || {}).restart) {
    return res.json({ id: current.id, status: current.status, resumed: true, upload: provider.signUpload(current.external_id) });
  }
  const info = db
    .prepare("INSERT INTO video_assets (course_id, provider, status, title, created_by) VALUES (?, 'bunny', 'pending', ?, ?)")
    .run(courseId, lesson.title, req.user.id);
  const assetId = info.lastInsertRowid;
  db.prepare("UPDATE lessons SET video_asset_id = ?, updated_at = ? WHERE id = ?").run(assetId, nowInstant(), lesson.id);
  try {
    const externalId = await provider.createVideo(lesson.title);
    setAsset(assetId, { external_id: externalId });
    res.json({ id: assetId, status: "pending", upload: provider.signUpload(externalId) });
  } catch (e) {
    if (e && e.isProviderError) setAsset(assetId, { status: "failed", error: e.message });
    providerFailure(res, e, next);
  }
});

router.post("/videos/:id/uploading", (req, res) => {
  const a = loadManagedAsset(req, res);
  if (!a) return;
  if (!["pending", "uploading", "failed"].includes(a.status)) return res.status(400).json({ error: "حالة الفيديو لا تسمح بذلك" });
  setAsset(a.id, { status: "uploading", error: null });
  res.json({ ok: true });
});

// The browser reports an upload it could not finish (network loss, cancelled tab…).
router.post("/videos/:id/failed", (req, res) => {
  const a = loadManagedAsset(req, res);
  if (!a) return;
  if (a.status === "ready") return res.status(400).json({ error: "الفيديو جاهز بالفعل" });
  const reason = String((req.body || {}).reason || "فشل الرفع").slice(0, 300);
  setAsset(a.id, { status: "failed", error: reason });
  res.json({ ok: true });
});

router.post("/videos/:id/refresh", async (req, res, next) => {
  const a = loadManagedAsset(req, res);
  if (!a) return;
  const provider = video.get(a.provider);
  if (!provider || !provider.fetchStatus || !a.external_id) return res.json(videoView(a));
  try {
    const st = await provider.fetchStatus(a.external_id);
    setAsset(a.id, { status: st.status, duration_seconds: st.durationSeconds, error: st.status === "failed" ? "فشلت معالجة الفيديو لدى المزود" : null });
    res.json(videoView(db.prepare("SELECT * FROM video_assets WHERE id = ?").get(a.id)));
  } catch (e) { providerFailure(res, e, next); }
});

router.post("/videos/:id/retry", async (req, res, next) => {
  const a = loadManagedAsset(req, res);
  if (!a) return;
  if (a.provider !== "bunny") return res.status(400).json({ error: "إعادة المحاولة متاحة للفيديوهات المرفوعة فقط" });
  if (a.status === "ready") return res.status(400).json({ error: "الفيديو جاهز بالفعل" });
  const provider = video.get("bunny");
  if (!provider.configured()) return res.status(400).json({ error: "مزود الفيديو غير مُعدّ على الخادم" });
  try {
    const externalId = await provider.createVideo(a.title);
    setAsset(a.id, { external_id: externalId, status: "pending", error: null, attempts: a.attempts + 1 });
    res.json({ id: a.id, status: "pending", attempts: a.attempts + 1, upload: provider.signUpload(externalId) });
  } catch (e) {
    if (e && e.isProviderError) setAsset(a.id, { status: "failed", error: e.message, attempts: a.attempts + 1 });
    providerFailure(res, e, next);
  }
});

// Preview for the people editing the course (students get playback through the
// access-checked learner API instead).
router.get("/lessons/:id/video/playback", (req, res) => {
  if (!loadManaged(req, res, "lesson", req.params.id)) return;
  const lesson = db.prepare("SELECT video_asset_id FROM lessons WHERE id = ?").get(req.params.id);
  const a = lesson.video_asset_id ? db.prepare("SELECT * FROM video_assets WHERE id = ?").get(lesson.video_asset_id) : null;
  if (!a) return res.status(404).json({ error: "لا يوجد فيديو لهذا الدرس" });
  if (a.status !== "ready") return res.status(409).json({ error: "الفيديو غير جاهز بعد", status: a.status });
  res.json(video.get(a.provider).playback(a));
});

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
