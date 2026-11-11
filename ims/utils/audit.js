// Audit log for sensitive operations.
//
// Deliberately narrow and append-only: it records WHO did WHAT to WHICH record and
// WHEN, plus a small before/after snapshot where that is what makes the entry useful
// (a deleted payment's amount, a role change from/to). It is never written to by the
// UI and there is no delete endpoint for it.
//
// It never stores passwords, password hashes, tokens or any other secret — a password
// change is recorded as the fact that it happened, nothing more.
//
// Failing to write an audit row must never break the operation the user asked for, so
// every write is wrapped: a broken log is a reporting problem, not a data-loss one.

const { db } = require("../db/db");
const { nowInstant } = require("./clock");

const ACTIONS = {
  PAYMENT_DELETE: "payment.delete",
  PAYMENT_CREATE: "payment.create",
  PAYMENT_EDIT: "payment.edit",
  TEACHER_PAYMENT_DELETE: "teacher_payment.delete",
  TEACHER_PAYMENT_CREATE: "teacher_payment.create",
  EXPENSE_DELETE: "expense.delete",
  EXPENSE_EDIT: "expense.edit",
  EXPENSE_CATEGORY_EDIT: "expense_category.edit",
  EXPENSE_CATEGORY_DELETE: "expense_category.delete",
  ASSET_CREATE: "asset.create",
  ASSET_EDIT: "asset.edit",
  ASSET_DELETE: "asset.delete",
  ATTENDANCE_EDIT_PAST: "attendance.edit_past",
  USER_ROLE_CHANGE: "user.role_change",
  USER_DELETE: "user.delete",
  USER_CREATE: "user.create",
  PASSWORD_CHANGE: "user.password_change",
  PASSWORD_RESET: "user.password_reset",
  STUDENT_ARCHIVE: "student.archive",
  TEACHER_ARCHIVE: "teacher.archive",
  COURSE_ARCHIVE: "course.archive",
  CLASS_ARCHIVE: "class.archive",
  CLASS_CLOSE: "class.close",
  STUDENT_RESTORE: "student.restore",
  COURSE_DISCOUNT_SET: "student.course_discount_set",
  COURSE_DISCOUNT_REMOVE: "student.course_discount_remove",
  TEACHER_RESTORE: "teacher.restore",
  COURSE_RESTORE: "course.restore",
  CLASS_RESTORE: "class.restore",
  ADMIN_RECOVERY: "admin.recovery",
  COURSE_CONTENT_STATUS: "course.content_status",
  LMS_CONTENT_ARCHIVE: "lms.content_archive",
  LMS_CONTENT_RESTORE: "lms.content_restore",
  LMS_LESSON_RELEASE: "lms.lesson_release",
  LMS_IMPORT: "lms.import",
  QUIZ_SETTINGS: "quiz.settings_change",
  QUIZ_GRADE: "quiz.grade",
  QUIZ_REGRADE: "quiz.regrade",
  POST_MODERATE: "lms.post_moderate",
  LIVE_RESCHEDULE: "live.reschedule",
  LIVE_CANCEL: "live.cancel",
  ASSIGNMENT_REVIEW: "assignment.review",
};

function actorFrom(req) {
  const u = (req && req.user) || {};
  return {
    userId: u.id || null,
    username: u.username || null,
    role: u.role || null,
  };
}

// record(req, { action, entity, entityId, summary, before, after })
function record(req, entry) {
  try {
    const actor = actorFrom(req);
    db.prepare(
      `INSERT INTO audit_log (at, user_id, username, role, action, entity, entity_id, summary, before_json, after_json)
       VALUES (?,?,?,?,?,?,?,?,?,?)`
    ).run(
      nowInstant(),
      actor.userId,
      actor.username,
      actor.role,
      entry.action,
      entry.entity || null,
      entry.entityId != null ? String(entry.entityId) : null,
      entry.summary || null,
      entry.before === undefined ? null : JSON.stringify(entry.before),
      entry.after === undefined ? null : JSON.stringify(entry.after)
    );
  } catch (e) {
    console.error("[audit] تعذّر تسجيل الحدث:", e.message);
  }
}

module.exports = { record, ACTIONS };
