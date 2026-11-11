// Assignments (study tools S3): who gets them, progress, completion and reminders.
//
// An assignment belongs to ONE class; its students are those currently enrolled there.
// Completion is recorded once in study_assignment_status.completed_at:
//   practice   — a finished attempt started from the assignment (and ≥ min_score if set);
//                the best score is kept.
//   deck       — every card (and direction) of the deck studied at least once.
//   submission — the student handed something in; the teacher may add feedback/a score.
// "Late" = completed after the due date (calendar day in APP_TIMEZONE).

const { db } = require("../db/db");
const { nowInstant, todayISO } = require("./clock");
const access = require("./studyAccess");
const points = require("./points");
const { notify, userOfStudent } = require("./notify");

const KINDS = ["practice", "deck", "submission"];
const KIND_LABELS = { practice: "تدريب", deck: "مراجعة كروت", submission: "تسليم" };

const ENROLLED_TODAY = `cs.class_id = ? AND substr(cs.enrolled_at, 1, 10) <= ? AND (cs.withdrawn_at IS NULL OR substr(cs.withdrawn_at, 1, 10) >= ?)`;

function studentsOfClass(classId) {
  const t = todayISO();
  return db.prepare(
    `SELECT s.id, s.name FROM class_students cs JOIN students s ON s.id = cs.student_id
     WHERE ${ENROLLED_TODAY} AND s.archived_at IS NULL AND s.status = 'active' ORDER BY s.name COLLATE NOCASE`
  ).all(classId, t, t);
}

// Classes the student is in today (open, not archived).
function studentClassIds(studentId) {
  const st = db.prepare("SELECT status, archived_at FROM students WHERE id = ?").get(studentId);
  if (!st || st.archived_at || st.status !== "active") return [];
  const t = todayISO();
  return db.prepare(
    `SELECT cs.class_id AS id FROM class_students cs JOIN classes cl ON cl.id = cs.class_id
     WHERE cs.student_id = ? AND cl.archived_at IS NULL AND cl.status != 'closed'
       AND substr(cs.enrolled_at, 1, 10) <= ? AND (cs.withdrawn_at IS NULL OR substr(cs.withdrawn_at, 1, 10) >= ?)`
  ).all(studentId, t, t).map((r) => r.id);
}

function assignmentForStudent(studentId, id) {
  const a = db.prepare("SELECT * FROM study_assignments WHERE id = ? AND archived_at IS NULL").get(id);
  if (!a || !studentClassIds(studentId).includes(a.class_id)) return null;
  return a;
}

// May this staff member / teacher manage assignments of this class?
function canManageClass(user, classId) {
  const cl = db.prepare("SELECT * FROM classes WHERE id = ?").get(classId);
  if (!cl) return null;
  if (access.isManagerRole(user)) return cl;
  if (user.role === "teacher" && user.linkedTeacherId &&
      db.prepare("SELECT 1 FROM class_teachers WHERE class_id = ? AND teacher_id = ?").get(classId, user.linkedTeacherId)) return cl;
  return null;
}
function assignmentForManager(user, id) {
  const a = db.prepare("SELECT * FROM study_assignments WHERE id = ?").get(id);
  return a && canManageClass(user, a.class_id) ? a : null;
}

function statusRow(aId, sid) {
  return db.prepare("SELECT * FROM study_assignment_status WHERE assignment_id = ? AND student_id = ?").get(aId, sid);
}
function upsertStatus(aId, sid, fields) {
  const cur = statusRow(aId, sid);
  if (!cur) db.prepare("INSERT INTO study_assignment_status (assignment_id, student_id) VALUES (?,?)").run(aId, sid);
  const keys = Object.keys(fields);
  if (keys.length) db.prepare(`UPDATE study_assignment_status SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE assignment_id = ? AND student_id = ?`).run(...keys.map((k) => fields[k]), aId, sid);
}

function completionDay(iso) { return iso ? todayISO(new Date(iso)) : null; }

// Deck progress: studied card-directions / all card-directions of the deck.
function deckProgress(sid, deckId) {
  const total = db.prepare("SELECT COALESCE(SUM(CASE WHEN type = 'reverse' THEN 2 ELSE 1 END),0) n FROM study_cards WHERE deck_id = ? AND archived_at IS NULL").get(deckId).n;
  const studied = db.prepare(
    "SELECT COUNT(*) n FROM study_card_states s JOIN study_cards c ON c.id = s.card_id WHERE s.student_id = ? AND c.deck_id = ? AND c.archived_at IS NULL AND (s.direction = 0 OR c.type = 'reverse')"
  ).get(sid, deckId).n;
  return { total, studied, percent: total ? Math.min(100, Math.round((studied / total) * 100)) : 0 };
}

function markDone(a, sid, score) {
  const cur = statusRow(a.id, sid);
  if (cur && cur.completed_at) return 0;
  upsertStatus(a.id, sid, { completed_at: nowInstant(), score_percent: score === undefined ? (cur ? cur.score_percent : null) : score });
  return points.award(sid, a.course_id, "assignment_done", `a${a.id}`);
}

// Called inside the practice "finish" transaction. Returns the points earned.
function onPracticeFinished(sid, assignmentId, score) {
  const a = db.prepare("SELECT * FROM study_assignments WHERE id = ?").get(assignmentId);
  if (!a || a.kind !== "practice") return 0;
  const cur = statusRow(a.id, sid);
  const best = Math.max(score, cur && cur.score_percent !== null ? cur.score_percent : -1);
  upsertStatus(a.id, sid, { score_percent: best });
  if (a.min_score !== null && best < a.min_score) return 0;
  return markDone(a, sid, best);
}

// Called after a flashcard review.
function onDeckReviewed(sid, deckId) {
  const list = db.prepare("SELECT * FROM study_assignments WHERE kind = 'deck' AND deck_id = ? AND archived_at IS NULL").all(deckId);
  let earned = 0;
  for (const a of list) {
    if (!studentClassIds(sid).includes(a.class_id)) continue;
    const cur = statusRow(a.id, sid);
    if (cur && cur.completed_at) continue;
    if (deckProgress(sid, deckId).percent >= 100) earned += markDone(a, sid, 100);
  }
  return earned;
}

function submit(sid, a, b, userId) {
  const text = b.text ? String(b.text).replace(/\r\n?/g, "\n").trim().slice(0, 5001) : "";
  if (text.length > 5000) return { error: "النص أطول من 5000 حرف" };
  const ids = {};
  for (const [f, kind] of [["imageId", "image"], ["audioId", "audio"]]) {
    const id = b[f] ? Number(b[f]) : null;
    if (id) {
      const m = db.prepare("SELECT * FROM media_files WHERE id = ?").get(id);
      if (!m || m.kind !== kind || m.course_id !== null || m.owner_user_id !== userId) return { error: "ملف غير صالح" };
    }
    ids[f] = id;
  }
  if (!text && !ids.imageId && !ids.audioId) return { error: "أضف نصًا أو صورة أو تسجيلًا صوتيًا" };
  const cur = statusRow(a.id, sid);
  if (cur && cur.reviewed_at) return { error: "راجع المعلم تسليمك؛ لا يمكن تعديله الآن" };
  let earned = 0;
  db.transaction(() => {
    upsertStatus(a.id, sid, { submission_text: text || null, submission_image_id: ids.imageId, submission_audio_id: ids.audioId, submitted_at: nowInstant() });
    earned = markDone(a, sid);
  })();
  return { ok: true, points: earned };
}

// What a student / a teacher sees about one student's assignment.
function progressOf(a, sid) {
  const st = statusRow(a.id, sid) || {};
  const out = {
    done: !!st.completed_at, completedAt: st.completed_at || null, scorePercent: st.score_percent === undefined ? null : st.score_percent,
    late: !!(st.completed_at && a.due_date && completionDay(st.completed_at) > a.due_date),
    overdue: !st.completed_at && !!a.due_date && todayISO() > a.due_date,
  };
  if (a.kind === "deck" && a.deck_id) out.progress = deckProgress(sid, a.deck_id).percent;
  if (a.kind === "practice") {
    const n = db.prepare("SELECT COUNT(*) n FROM practice_attempts WHERE student_id = ? AND assignment_id = ? AND finished_at IS NOT NULL").get(sid, a.id).n;
    out.attempts = n;
  }
  if (a.kind === "submission") {
    const media = require("./media");
    out.submission = st.submitted_at ? {
      text: st.submission_text, image: media.urlFor(st.submission_image_id), audio: media.urlFor(st.submission_audio_id),
      imageId: st.submission_image_id, audioId: st.submission_audio_id, submittedAt: st.submitted_at,
    } : null;
    out.feedback = st.feedback || null; out.reviewedAt = st.reviewed_at || null;
  }
  return out;
}

function assignmentView(a) {
  const extra = {};
  if (a.practice_set_id) { const s = db.prepare("SELECT title FROM practice_sets WHERE id = ?").get(a.practice_set_id); extra.practiceTitle = s && s.title; }
  if (a.deck_id) { const d = db.prepare("SELECT title FROM study_decks WHERE id = ?").get(a.deck_id); extra.deckTitle = d && d.title; }
  const cl = db.prepare("SELECT name FROM classes WHERE id = ?").get(a.class_id);
  const co = db.prepare("SELECT name FROM courses WHERE id = ?").get(a.course_id);
  return {
    id: a.id, courseId: a.course_id, courseName: co && co.name, classId: a.class_id, className: cl && cl.name, kind: a.kind, title: a.title,
    instructions: a.instructions, practiceSetId: a.practice_set_id, deckId: a.deck_id, minScore: a.min_score, dueDate: a.due_date,
    createdAt: a.created_at, archivedAt: a.archived_at, ...extra,
  };
}

function notifyNew(a) {
  const users = studentsOfClass(a.class_id).map((s) => userOfStudent(s.id));
  notify(users, { type: "assignment", title: `وظيفة جديدة: ${a.title}`, body: a.due_date ? `موعد التسليم ${a.due_date}` : null, link: `#/study/assignment/${a.id}` });
}

// One reminder per student, from the day before the due date until the due date, for
// assignments not completed yet.
function sendDueReminders() {
  const today = todayISO();
  const d = new Date(today + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + 1);
  const tomorrow = d.toISOString().slice(0, 10);
  const list = db.prepare("SELECT * FROM study_assignments WHERE archived_at IS NULL AND due_date IS NOT NULL AND due_date >= ? AND due_date <= ?").all(today, tomorrow);
  let sent = 0;
  for (const a of list) {
    for (const s of studentsOfClass(a.class_id)) {
      const st = statusRow(a.id, s.id);
      if (st && (st.completed_at || st.reminded_at)) continue;
      upsertStatus(a.id, s.id, { reminded_at: nowInstant() });
      sent += notify([userOfStudent(s.id)], { type: "assignment_due", title: `تذكير: ${a.title}`, body: a.due_date === today ? "موعد التسليم اليوم" : "موعد التسليم غدًا", link: `#/study/assignment/${a.id}` });
    }
  }
  return sent;
}
function startReminderLoop() {
  const every = Number(process.env.STUDY_REMINDER_INTERVAL_MS) || 30 * 60000;
  const run = () => { try { sendDueReminders(); } catch (e) { console.error("[assignments] reminders:", e.message); } };
  const first = setTimeout(run, Math.min(5000, every)); if (first.unref) first.unref();
  const t = setInterval(run, every); if (t.unref) t.unref();
}

module.exports = {
  KINDS, KIND_LABELS, studentsOfClass, studentClassIds, assignmentForStudent, canManageClass, assignmentForManager, statusRow, upsertStatus,
  deckProgress, onPracticeFinished, onDeckReviewed, submit, progressOf, assignmentView, notifyNew, sendDueReminders, startReminderLoop,
};
