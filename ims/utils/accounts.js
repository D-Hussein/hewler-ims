const bcrypt = require("bcryptjs");
const { db } = require("../db/db");

// The default password for an auto-created account: the last 6 digits of the
// person's phone number (non-digit characters like +, -, spaces are stripped first).
// If the phone has fewer than 6 digits, it's padded with leading zeros so the
// password still meets the system's minimum length.
function derivePasswordFromPhone(phone) {
  const digits = String(phone || "").replace(/\D/g, "");
  return digits.slice(-6).padStart(6, "0");
}

// Usernames are the person's full name. If that's already taken, " (2)", " (3)",
// etc. is appended until a free one is found.
function uniqueUsername(fullName) {
  const base = String(fullName || "").trim();
  let candidate = base;
  let suffix = 2;
  while (db.prepare("SELECT 1 FROM users WHERE username = ?").get(candidate)) {
    candidate = `${base} (${suffix})`;
    suffix++;
  }
  return candidate;
}

// Creates a login account linked to a newly-created teacher or student, with the
// username/password rules above. Returns the plaintext username/password exactly
// once (they're never recoverable again after this, since only the hash is stored) —
// the caller is expected to surface these to whoever is creating the record so they
// can be shared with the person.
function autoCreateAccount({ name, phone, role, linkedTeacherId, linkedStudentId }) {
  const username = uniqueUsername(name);
  const password = derivePasswordFromPhone(phone);
  const hash = bcrypt.hashSync(password, 10);
  db.prepare(
    `INSERT INTO users (username, password_hash, name, role, linked_teacher_id, linked_student_id)
     VALUES (?,?,?,?,?,?)`
  ).run(username, hash, name, role, linkedTeacherId || null, linkedStudentId || null);
  return { username, password };
}

// Removes the login account tied to a student — used when they're marked inactive, so
// a former student can no longer sign in. Their student record, payments, attendance
// and every other history stay completely untouched; only the login goes away.
// Returns true if an account was actually removed.
function deleteStudentAccount(studentId) {
  const info = db.prepare("DELETE FROM users WHERE linked_student_id = ?").run(studentId);
  return info.changes > 0;
}

// Same idea for a teacher: used when a teacher is archived, so an archived teacher
// can no longer sign in. Their teaching history and salary records are untouched —
// only the login row is removed.
function deleteTeacherAccount(teacherId) {
  const info = db.prepare("DELETE FROM users WHERE linked_teacher_id = ?").run(teacherId);
  return info.changes > 0;
}

// Creates a login for a student only if they don't already have one (so reactivating
// an already-credentialed student is a no-op rather than a duplicate). Returns the new
// credentials when one was created, otherwise null.
function ensureStudentAccount({ studentId, name, phone }) {
  const existing = db.prepare("SELECT 1 FROM users WHERE linked_student_id = ?").get(studentId);
  if (existing) return null;
  return autoCreateAccount({ name, phone, role: "student", linkedStudentId: studentId });
}

// Mirror of ensureStudentAccount for teachers — used when a teacher is restored from
// the archive, so they can sign in again. Returns new credentials when one was
// created, or null if they already have a login.
function ensureTeacherAccount({ teacherId, name, phone }) {
  const existing = db.prepare("SELECT 1 FROM users WHERE linked_teacher_id = ?").get(teacherId);
  if (existing) return null;
  return autoCreateAccount({ name, phone, role: "teacher", linkedTeacherId: teacherId });
}

module.exports = {
  derivePasswordFromPhone, uniqueUsername, autoCreateAccount,
  deleteStudentAccount, deleteTeacherAccount,
  ensureStudentAccount, ensureTeacherAccount,
};
