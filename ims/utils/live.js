// Live lessons (LMS phase 9): eligibility, join window, and reminders.
//
// Eligible students = those with a current enrolment in the session's class (or, for a
// course-wide session, in any non-archived, non-closed class of the course): enrolled on
// or before the lesson day and not withdrawn before it; student active and not archived.
// The meeting link is returned ONLY to eligible students, ONLY while the session is
// published and scheduled, and ONLY inside the join window (from join_window_minutes
// before the start until 30 minutes after the planned end). Outside it the student sees
// the time and instructions, never the link.
//
// What the platform cannot control (documented for the institute): a student who got
// the link can share it. The real gate is in Google Meet itself — the organiser's
// "host must admit" / access-type settings, which apply to anyone who is not invited.

const { db } = require("../db/db");
const { nowInstant, todayISO } = require("./clock");
const { notify, userOfStudent } = require("./notify");

const AFTER_END_GRACE_MIN = 30;
const MEET_URL = /^https:\/\/meet\.google\.com\/([a-z]{3}-[a-z]{4}-[a-z]{3})$/;

function normaliseMeetUrl(raw) {
  if (typeof raw !== "string") return null;
  let u;
  try { u = new URL(raw.trim()); } catch (e) { return null; }
  const clean = `${u.protocol}//${u.hostname}${u.pathname}`.replace(/\/+$/, "").toLowerCase();
  return MEET_URL.test(clean) ? clean : null;
}

function eligibleStudentIds(session) {
  const day = todayISO(new Date(session.starts_at)); // the lesson's calendar day for the institute
  const rows = db
    .prepare(
      `SELECT DISTINCT s.id FROM class_students cs JOIN classes cl ON cl.id = cs.class_id JOIN students s ON s.id = cs.student_id
       WHERE cl.course_id = ? ${session.class_id ? "AND cl.id = ?" : ""}
         AND cl.archived_at IS NULL AND cl.status != 'closed'
         AND s.archived_at IS NULL AND s.status = 'active'
         AND substr(cs.enrolled_at, 1, 10) <= ? AND (cs.withdrawn_at IS NULL OR substr(cs.withdrawn_at, 1, 10) >= ?)`
    )
    .all(...(session.class_id ? [session.course_id, session.class_id, day, day] : [session.course_id, day, day]));
  return rows.map((r) => r.id);
}

function isEligible(studentId, session) {
  return eligibleStudentIds(session).includes(Number(studentId));
}

function windowOf(s) {
  const start = Date.parse(s.starts_at);
  return { opens: start - s.join_window_minutes * 60000, closes: start + (s.duration_minutes + AFTER_END_GRACE_MIN) * 60000, start, end: start + s.duration_minutes * 60000 };
}

function joinState(s, now = Date.now()) {
  if (s.status === "cancelled") return "cancelled";
  if (!s.meet_url) return "no_link";
  const w = windowOf(s);
  if (now < w.opens) return "not_yet";
  if (now > w.closes) return "ended";
  return "open";
}

// The student's view. The link appears only when joinState is "open".
function studentView(s, studentId) {
  const state = joinState(s);
  const w = windowOf(s);
  const course = db.prepare("SELECT name FROM courses WHERE id = ?").get(s.course_id);
  const cls = s.class_id ? db.prepare("SELECT name FROM classes WHERE id = ?").get(s.class_id) : null;
  const att = db.prepare("SELECT status FROM live_attendance WHERE session_id = ? AND student_id = ?").get(s.id, studentId);
  return {
    id: s.id, title: s.title, description: s.description, courseId: s.course_id, courseName: course && course.name,
    className: cls && cls.name, startsAt: s.starts_at, endsAt: new Date(w.end).toISOString(), timezone: s.timezone,
    durationMinutes: s.duration_minutes, status: s.status, joinState: state,
    joinOpensAt: new Date(w.opens).toISOString(),
    meetUrl: state === "open" ? s.meet_url : null,
    attendance: att ? att.status : null,
  };
}

// Sessions an eligible student should see: published, not ended more than 7 days ago.
function sessionsForStudent(studentId) {
  const since = new Date(Date.now() - 7 * 86400e3).toISOString();
  return db
    .prepare("SELECT * FROM live_sessions WHERE published = 1 AND starts_at >= ? ORDER BY starts_at")
    .all(since)
    .filter((s) => isEligible(studentId, s))
    .map((s) => studentView(s, studentId));
}

function notifyEligible(session, { type, title, body }) {
  const users = eligibleStudentIds(session).map(userOfStudent);
  return notify(users, { type, title, body, link: "#/live" });
}

// Sends the "starting soon" reminder once per session, LIVE_REMINDER_MINUTES (default
// 60) before the start, to eligible students. In-app only.
function sendDueReminders(now = Date.now()) {
  const minutes = Number(process.env.LIVE_REMINDER_MINUTES) || 60;
  const horizon = new Date(now + minutes * 60000).toISOString();
  const due = db
    .prepare("SELECT * FROM live_sessions WHERE status = 'scheduled' AND published = 1 AND reminder_sent_at IS NULL AND starts_at <= ? AND starts_at >= ?")
    .all(horizon, new Date(now).toISOString());
  for (const s of due) {
    // Mark first so two overlapping runs can never double-send.
    const claimed = db.prepare("UPDATE live_sessions SET reminder_sent_at = ? WHERE id = ? AND reminder_sent_at IS NULL").run(nowInstant(), s.id).changes;
    if (claimed) notifyEligible(s, { type: "live.reminder", title: `يبدأ الدرس المباشر "${s.title}" قريبًا`, body: "افتح صفحة الدروس المباشرة للانضمام عند فتح الرابط." });
  }
  return due.length;
}

function startReminderLoop() {
  const every = Number(process.env.LIVE_REMINDER_INTERVAL_MS) || 5 * 60000;
  const run = () => { try { sendDueReminders(); } catch (e) { console.error("[live] reminders:", e.message); } };
  run();
  const t = setInterval(run, every);
  if (t.unref) t.unref();
}

module.exports = { normaliseMeetUrl, eligibleStudentIds, isEligible, joinState, windowOf, studentView, sessionsForStudent, notifyEligible, sendDueReminders, startReminderLoop };
