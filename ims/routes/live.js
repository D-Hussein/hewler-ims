// Live lessons management (LMS phase 9) for admin/staff (any course) and teachers
// (only classes they teach). Two modes:
//   manual — the teacher pastes a Google Meet link (always available);
//   google — the platform creates/updates/cancels the meeting through the Google
//            Calendar API (only when GOOGLE_* credentials are configured).

const express = require("express");
const crypto = require("crypto");
const { db } = require("../db/db");
const audit = require("../utils/audit");
const { nowInstant, TIME_ZONE } = require("../utils/clock");
const access = require("../utils/lmsAccess");
const v = require("../utils/lmsValidate");
const live = require("../utils/live");
const meet = require("../utils/googleMeet");
const { ATTENDANCE_STATUSES } = require("../utils/validate");

const router = express.Router();
const NOT_FOUND = { error: "الدرس المباشر غير موجود" };

function isValidZone(tz) {
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return true; } catch (e) { return false; }
}
function teacherClassIds(req) {
  return db.prepare("SELECT class_id FROM class_teachers WHERE teacher_id = ?").all(req.user.linkedTeacherId).map((r) => r.class_id);
}
// Teachers may only run sessions for classes they teach; course-wide sessions are for
// admin/staff.
function canManageSession(req, courseId, classId) {
  if (!access.canManageCourse(req.user, courseId)) return false;
  if (access.isManagerRole(req.user)) return true;
  return !!classId && teacherClassIds(req).includes(Number(classId));
}
function loadSession(req, res) {
  const s = db.prepare("SELECT * FROM live_sessions WHERE id = ?").get(req.params.id);
  if (!s || !canManageSession(req, s.course_id, s.class_id)) { res.status(404).json(NOT_FOUND); return null; }
  return s;
}

function parseSession(b, current) {
  const has = (k) => b[k] !== undefined;
  const cur = current || {};
  const title = has("title") || !current ? v.text(b.title, { field: "عنوان الدرس", max: v.LIMITS.title, required: true }) : { ok: true, value: cur.title };
  if (!title.ok) return title;
  const description = has("description") ? v.text(b.description, { field: "التعليمات", max: v.LIMITS.description }) : { ok: true, value: cur.description || null };
  if (!description.ok) return description;
  const startsAt = has("startsAt") || !current ? v.instant(b.startsAt, "موعد الدرس") : { ok: true, value: cur.starts_at };
  if (!startsAt.ok) return startsAt;
  if (!startsAt.value) return { ok: false, error: "موعد الدرس مطلوب" };
  const duration = has("durationMinutes") || !current ? v.intInRange(b.durationMinutes === undefined ? 60 : b.durationMinutes, 10, 600, "المدة بالدقائق") : { ok: true, value: cur.duration_minutes };
  if (!duration.ok) return duration;
  const win = has("joinWindowMinutes") ? v.intInRange(b.joinWindowMinutes, 0, 120, "فتح الرابط قبل الموعد") : { ok: true, value: cur.join_window_minutes ?? 15 };
  if (!win.ok) return win;
  const timezone = has("timezone") ? String(b.timezone || "") : cur.timezone || TIME_ZONE;
  if (!isValidZone(timezone)) return { ok: false, error: "المنطقة الزمنية غير صالحة" };
  return {
    ok: true,
    values: {
      title: title.value, description: description.value, startsAt: startsAt.value, durationMinutes: duration.value ?? 60,
      joinWindowMinutes: win.value ?? 15, timezone, published: has("published") ? (b.published ? 1 : 0) : cur.published ?? 1,
    },
  };
}

function managerView(s) {
  const eligible = live.eligibleStudentIds(s).length;
  const cls = s.class_id ? db.prepare("SELECT name FROM classes WHERE id = ?").get(s.class_id) : null;
  const course = db.prepare("SELECT name FROM courses WHERE id = ?").get(s.course_id);
  return {
    id: s.id, courseId: s.course_id, courseName: course && course.name, classId: s.class_id, className: cls && cls.name,
    title: s.title, description: s.description, startsAt: s.starts_at, timezone: s.timezone, durationMinutes: s.duration_minutes,
    mode: s.mode, meetUrl: s.meet_url, hasGoogleEvent: !!s.google_event_id, status: s.status, published: !!s.published,
    joinWindowMinutes: s.join_window_minutes, joinState: live.joinState(s), eligibleCount: eligible, cancelledAt: s.cancelled_at,
  };
}
function providerFailure(res, e, next) {
  if (e && e.isProviderError) return res.status(502).json({ error: e.message, retryable: e.retryable });
  next(e);
}

router.get("/google-status", (req, res) => {
  res.json({ configured: meet.configured() });
});

router.get("/", (req, res) => {
  const ids = access.managedCourseIds(req.user);
  const courseId = req.query.courseId ? Number(req.query.courseId) : null;
  const tClasses = access.isManagerRole(req.user) ? null : teacherClassIds(req);
  const rows = db.prepare("SELECT * FROM live_sessions ORDER BY starts_at DESC LIMIT 500").all()
    .filter((s) => (ids === null || ids.includes(s.course_id)) && (!courseId || s.course_id === courseId))
    .filter((s) => tClasses === null || (s.class_id && tClasses.includes(s.class_id)));
  res.json(rows.map(managerView));
});

// Courses/classes this user can schedule for (feeds the form).
router.get("/targets", (req, res) => {
  const ids = access.managedCourseIds(req.user);
  const tClasses = access.isManagerRole(req.user) ? null : teacherClassIds(req);
  const classes = db
    .prepare(
      `SELECT cl.id, cl.name, cl.course_id, c.name as course_name, c.delivery_mode FROM classes cl JOIN courses c ON c.id = cl.course_id
       WHERE cl.archived_at IS NULL AND cl.status != 'closed' AND c.archived_at IS NULL ORDER BY c.name COLLATE NOCASE, cl.name COLLATE NOCASE`
    )
    .all()
    .filter((c) => (ids === null || ids.includes(c.course_id)) && (tClasses === null || tClasses.includes(c.id)));
  res.json({ canScheduleCourseWide: access.isManagerRole(req.user), defaultTimezone: TIME_ZONE, googleConfigured: meet.configured(), classes });
});

router.post("/", async (req, res, next) => {
  const b = req.body || {};
  const courseId = Number(b.courseId);
  const classId = b.classId ? Number(b.classId) : null;
  if (classId) {
    const cls = db.prepare("SELECT * FROM classes WHERE id = ?").get(classId);
    if (!cls || cls.course_id !== courseId || cls.archived_at) return res.status(400).json({ error: "الفصل لا ينتمي إلى هذا الكورس" });
  }
  if (!canManageSession(req, courseId, classId)) return res.status(403).json({ error: "لا تملك صلاحية جدولة درس مباشر لهذا الفصل/الكورس" });
  const p = parseSession(b, null);
  if (!p.ok) return res.status(400).json({ error: p.error });
  const x = p.values;
  const mode = b.mode === "google" ? "google" : "manual";
  let meetUrl = null;
  let eventId = null;
  if (mode === "manual") {
    meetUrl = live.normaliseMeetUrl(b.meetUrl);
    if (!meetUrl) return res.status(400).json({ error: "أدخل رابط Google Meet صحيحًا مثل https://meet.google.com/abc-defg-hij" });
  } else {
    if (!meet.configured()) return res.status(400).json({ error: "الإنشاء التلقائي غير مُعدّ على الخادم — استخدم رابطًا يدويًا (راجع docs/LMS_SETUP.md)" });
    try {
      const m = await meet.createMeeting(x, crypto.randomUUID());
      eventId = m.eventId;
      meetUrl = m.meetUrl ? live.normaliseMeetUrl(m.meetUrl) : null;
    } catch (e) { return providerFailure(res, e, next); }
  }
  const info = db
    .prepare(
      `INSERT INTO live_sessions (course_id, class_id, title, description, starts_at, timezone, duration_minutes, mode, meet_url, google_event_id, published, join_window_minutes, created_by)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`
    )
    .run(courseId, classId, x.title, x.description, x.startsAt, x.timezone, x.durationMinutes, mode, meetUrl, eventId, x.published, x.joinWindowMinutes, req.user.id);
  const s = db.prepare("SELECT * FROM live_sessions WHERE id = ?").get(info.lastInsertRowid);
  if (s.published) live.notifyEligible(s, { type: "live.new", title: `درس مباشر جديد: "${s.title}"`, body: "تمت جدولة درس مباشر — افتح صفحة الدروس المباشرة لمعرفة الموعد." });
  res.json(managerView(s));
});

router.put("/:id", async (req, res, next) => {
  const s = loadSession(req, res);
  if (!s) return;
  if (s.status === "cancelled") return res.status(400).json({ error: "لا يمكن تعديل درس ملغى" });
  const b = req.body || {};
  const p = parseSession(b, s);
  if (!p.ok) return res.status(400).json({ error: p.error });
  const x = p.values;
  let meetUrl = s.meet_url;
  if (s.mode === "manual" && b.meetUrl !== undefined) {
    meetUrl = live.normaliseMeetUrl(b.meetUrl);
    if (!meetUrl) return res.status(400).json({ error: "رابط Google Meet غير صحيح" });
  }
  const timeChanged = x.startsAt !== s.starts_at || x.durationMinutes !== s.duration_minutes;
  if (s.mode === "google" && s.google_event_id && (timeChanged || x.title !== s.title || x.description !== s.description)) {
    try {
      const m = await meet.updateMeeting(s.google_event_id, x);
      if (m.meetUrl) meetUrl = live.normaliseMeetUrl(m.meetUrl) || meetUrl;
    } catch (e) { return providerFailure(res, e, next); }
  }
  db.prepare(
    `UPDATE live_sessions SET title=?, description=?, starts_at=?, timezone=?, duration_minutes=?, meet_url=?, published=?, join_window_minutes=?,
            reminder_sent_at = CASE WHEN ? THEN NULL ELSE reminder_sent_at END, updated_at=? WHERE id=?`
  ).run(x.title, x.description, x.startsAt, x.timezone, x.durationMinutes, meetUrl, x.published, x.joinWindowMinutes, timeChanged ? 1 : 0, nowInstant(), s.id);
  const fresh = db.prepare("SELECT * FROM live_sessions WHERE id = ?").get(s.id);
  if (timeChanged && fresh.published) {
    live.notifyEligible(fresh, { type: "live.rescheduled", title: `تغيّر موعد الدرس المباشر "${fresh.title}"`, body: "راجع الموعد الجديد في صفحة الدروس المباشرة." });
    audit.record(req, { action: audit.ACTIONS.LIVE_RESCHEDULE, entity: "live_session", entityId: s.id, summary: `تغيير موعد الدرس المباشر "${s.title}"`, before: { startsAt: s.starts_at, durationMinutes: s.duration_minutes }, after: { startsAt: x.startsAt, durationMinutes: x.durationMinutes } });
  }
  res.json(managerView(fresh));
});

router.post("/:id/cancel", async (req, res) => {
  const s = loadSession(req, res);
  if (!s) return;
  if (s.status === "cancelled") return res.json({ ...managerView(s), alreadyCancelled: true });
  let googleWarning = null;
  if (s.mode === "google" && s.google_event_id) {
    // The lesson is cancelled for students even if Google is unreachable; the user is
    // told to remove the calendar event by hand in that case.
    try { await meet.cancelMeeting(s.google_event_id); } catch (e) { googleWarning = e.isProviderError ? e.message : "تعذّر حذف الحدث من تقويم Google"; }
  }
  db.prepare("UPDATE live_sessions SET status = 'cancelled', cancelled_at = ?, updated_at = ? WHERE id = ?").run(nowInstant(), nowInstant(), s.id);
  const fresh = db.prepare("SELECT * FROM live_sessions WHERE id = ?").get(s.id);
  if (fresh.published) live.notifyEligible(fresh, { type: "live.cancelled", title: `أُلغي الدرس المباشر "${s.title}"`, body: null });
  audit.record(req, { action: audit.ACTIONS.LIVE_CANCEL, entity: "live_session", entityId: s.id, summary: `إلغاء الدرس المباشر "${s.title}"` });
  res.json({ ...managerView(fresh), googleWarning });
});

// ---------- attendance (manual) ----------

router.get("/:id/attendance", (req, res) => {
  const s = loadSession(req, res);
  if (!s) return;
  const ids = live.eligibleStudentIds(s);
  const att = new Map(db.prepare("SELECT * FROM live_attendance WHERE session_id = ?").all(s.id).map((r) => [r.student_id, r]));
  const joins = new Map(db.prepare("SELECT * FROM live_join_log WHERE session_id = ?").all(s.id).map((r) => [r.student_id, r]));
  // Students who already have a record stay listed even if no longer eligible.
  const all = [...new Set([...ids, ...att.keys()])];
  const students = all.length ? db.prepare(`SELECT id, name FROM students WHERE id IN (${all.map(() => "?").join(",")}) ORDER BY name COLLATE NOCASE`).all(...all) : [];
  res.json({
    session: managerView(s),
    students: students.map((st) => ({
      studentId: st.id, name: st.name, eligible: ids.includes(st.id),
      status: att.get(st.id) ? att.get(st.id).status : null, source: att.get(st.id) ? att.get(st.id).source : null,
      openedLinkAt: joins.get(st.id) ? joins.get(st.id).first_join_at : null,
    })),
  });
});

router.put("/:id/attendance", (req, res) => {
  const s = loadSession(req, res);
  if (!s) return;
  if (s.status === "cancelled") return res.status(400).json({ error: "الدرس ملغى" });
  if (Date.now() < Date.parse(s.starts_at)) return res.status(400).json({ error: "لا يمكن تسجيل الحضور قبل بدء الدرس" });
  const records = (req.body || {}).records;
  if (!records || typeof records !== "object") return res.status(400).json({ error: "سجلات الحضور مطلوبة" });
  const ids = live.eligibleStudentIds(s);
  for (const [sid, st] of Object.entries(records)) {
    if (!ids.includes(Number(sid))) return res.status(400).json({ error: "أحد الطلاب غير مؤهل لهذا الدرس" });
    if (!ATTENDANCE_STATUSES.includes(st)) return res.status(400).json({ error: "حالة حضور غير صالحة" });
  }
  const now = nowInstant();
  const up = db.prepare(
    `INSERT INTO live_attendance (session_id, student_id, status, source, recorded_by, recorded_at) VALUES (?,?,?, 'manual', ?, ?)
     ON CONFLICT(session_id, student_id) DO UPDATE SET status = excluded.status, source = 'manual', recorded_by = excluded.recorded_by, recorded_at = excluded.recorded_at`
  );
  db.transaction(() => Object.entries(records).forEach(([sid, st]) => up.run(s.id, Number(sid), st, req.user.id, now)))();
  res.json({ ok: true });
});

module.exports = router;
