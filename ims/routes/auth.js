const express = require("express");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { db } = require("../db/db");
const requireAuth = require("../middleware/auth");
const loginThrottle = require("../utils/loginThrottle");
const audit = require("../utils/audit");
const { requireRole } = requireAuth;

const router = express.Router();
const SECRET = requireAuth.SECRET;
const VALID_ROLES = ["admin", "staff", "teacher", "student"];

function countAdmins() {
  return db.prepare("SELECT COUNT(*) as c FROM users WHERE role = 'admin'").get().c;
}

function signToken(user) {
  return jwt.sign(
    {
      id: user.id,
      username: user.username,
      name: user.name,
      role: user.role,
      linkedTeacherId: user.linked_teacher_id || null,
      linkedStudentId: user.linked_student_id || null,
      pv: user.password_version || 1,
    },
    SECRET,
    { expiresIn: "12h" }
  );
}
function publicUser(user) {
  return {
    id: user.id,
    username: user.username,
    name: user.name,
    role: user.role,
    linkedTeacherId: user.linked_teacher_id || null,
    linkedStudentId: user.linked_student_id || null,
  };
}

router.post("/login", (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password) {
    return res.status(400).json({ error: "اسم المستخدم وكلمة المرور مطلوبان" });
  }
  // SEC-04: refuse before doing any password work once the account or the source IP
  // has tripped the threshold.
  const blocked = loginThrottle.check(username, req.ip);
  if (blocked) return res.status(429).json({ error: blocked });

  const user = db.prepare("SELECT * FROM users WHERE username = ?").get(username);
  if (!user || !bcrypt.compareSync(password, user.password_hash)) {
    loginThrottle.fail(username, req.ip);
    return res.status(401).json({ error: "اسم المستخدم أو كلمة المرور غير صحيحة" });
  }
  loginThrottle.succeed(username, req.ip);
  res.json({ token: signToken(user), user: publicUser(user) });
});

router.get("/me", requireAuth, (req, res) => {
  res.json(req.user);
});

// SEC-03 — Card-scan lookup.
//
// This is deliberately minimal and unguessable:
//   * it is keyed by a random 32-hex `card_token`, never by the sequential student id,
//     so the endpoint cannot be walked to harvest the roster;
//   * it returns ONLY a display name — never the login username — so a scan gives an
//     attacker nothing that helps them authenticate;
//   * authentication itself happens through /scan-login below, which takes the token
//     plus the student's own password.
router.get("/scan/:cardToken", (req, res) => {
  const token = String(req.params.cardToken || "");
  if (!/^[a-f0-9]{32}$/.test(token)) {
    return res.status(404).json({ error: "بطاقة غير صالحة" });
  }
  const student = db
    .prepare("SELECT id, name FROM students WHERE card_token = ? AND archived_at IS NULL")
    .get(token);
  if (!student) return res.status(404).json({ error: "بطاقة غير صالحة" });

  const account = db.prepare("SELECT 1 FROM users WHERE linked_student_id = ?").get(student.id);
  if (!account) return res.status(404).json({ error: "لا يوجد حساب دخول مرتبط بهذه البطاقة" });

  res.json({ name: student.name });
});

// Signs in using a scanned card token + the student's own password. The username is
// resolved server-side from the token, so it never has to be disclosed to the page.
router.post("/scan-login", (req, res) => {
  const { cardToken, password } = req.body || {};
  const token = String(cardToken || "");
  if (!/^[a-f0-9]{32}$/.test(token) || !password) {
    return res.status(400).json({ error: "البطاقة وكلمة المرور مطلوبتان" });
  }
  const student = db
    .prepare("SELECT id FROM students WHERE card_token = ? AND archived_at IS NULL")
    .get(token);
  if (!student) return res.status(404).json({ error: "بطاقة غير صالحة" });

  const user = db.prepare("SELECT * FROM users WHERE linked_student_id = ?").get(student.id);
  const limitKey = "card:" + token;
  const blocked = loginThrottle.check(limitKey, req.ip);
  if (blocked) return res.status(429).json({ error: blocked });

  if (!user || !bcrypt.compareSync(password, user.password_hash)) {
    loginThrottle.fail(limitKey, req.ip);
    return res.status(401).json({ error: "كلمة المرور غير صحيحة" });
  }
  loginThrottle.succeed(limitKey, req.ip);
  res.json({ token: signToken(user), user: publicUser(user) });
});

router.post("/change-password", requireAuth, (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  if (!newPassword || newPassword.length < 6) {
    return res.status(400).json({ error: "يجب ألا تقل كلمة المرور الجديدة عن 6 أحرف" });
  }
  const user = db.prepare("SELECT * FROM users WHERE id = ?").get(req.user.id);
  if (!bcrypt.compareSync(currentPassword || "", user.password_hash)) {
    return res.status(401).json({ error: "كلمة المرور الحالية غير صحيحة" });
  }
  const hash = bcrypt.hashSync(newPassword, 10);
  // Bumping password_version immediately invalidates every token issued before now —
  // including sessions on other devices. The caller gets a freshly-signed token back
  // so the device that performed the change stays logged in.
  db.prepare("UPDATE users SET password_hash = ?, password_version = COALESCE(password_version,1) + 1 WHERE id = ?")
    .run(hash, user.id);
  const updated = db.prepare("SELECT * FROM users WHERE id = ?").get(user.id);
  audit.record(req, {
    action: audit.ACTIONS.PASSWORD_CHANGE, entity: "user", entityId: user.id,
    summary: "غيّر المستخدم كلمة مروره (أُبطلت الجلسات الأخرى)",
  });
  res.json({ ok: true, token: signToken(updated) });
});

function withLinkedNames(u) {
  const teacherName = u.linked_teacher_id
    ? (db.prepare("SELECT name FROM teachers WHERE id = ?").get(u.linked_teacher_id) || {}).name
    : null;
  const studentName = u.linked_student_id
    ? (db.prepare("SELECT name FROM students WHERE id = ?").get(u.linked_student_id) || {}).name
    : null;
  return { ...publicUser(u), linkedTeacherName: teacherName, linkedStudentName: studentName };
}

// --- Admin-only account management ---

router.get("/users", requireAuth, requireRole("admin"), (req, res) => {
  const rows = db.prepare("SELECT * FROM users ORDER BY role, name COLLATE NOCASE").all();
  res.json(rows.map(withLinkedNames));
});

router.post("/users", requireAuth, requireRole("admin"), (req, res) => {
  const { username, password, name, role, linkedTeacherId, linkedStudentId } = req.body || {};
  if (!username || !password || !name) return res.status(400).json({ error: "اسم المستخدم وكلمة المرور والاسم مطلوبة" });
  if (password.length < 6) return res.status(400).json({ error: "يجب ألا تقل كلمة المرور عن 6 أحرف" });
  const finalRole = VALID_ROLES.includes(role) ? role : "staff";
  if (finalRole === "teacher" && !linkedTeacherId) return res.status(400).json({ error: "يجب اختيار المعلم المرتبط بهذا الحساب" });
  if (finalRole === "student" && !linkedStudentId) return res.status(400).json({ error: "يجب اختيار الطالب المرتبط بهذا الحساب" });
  try {
    const hash = bcrypt.hashSync(password, 10);
    const info = db
      .prepare("INSERT INTO users (username, password_hash, name, role, linked_teacher_id, linked_student_id) VALUES (?,?,?,?,?,?)")
      .run(username, hash, name, finalRole, finalRole === "teacher" ? linkedTeacherId : null, finalRole === "student" ? linkedStudentId : null);
    audit.record(req, {
      action: audit.ACTIONS.USER_CREATE, entity: "user", entityId: info.lastInsertRowid,
      summary: `إنشاء حساب "${username}" بدور ${finalRole}`,
      after: { username, name, role: finalRole },
    });
    res.json({ id: info.lastInsertRowid });
  } catch (e) {
    res.status(400).json({ error: "اسم المستخدم هذا مستخدم بالفعل" });
  }
});

router.put("/users/:id", requireAuth, requireRole("admin"), (req, res) => {
  const { name, role, linkedTeacherId, linkedStudentId, newPassword } = req.body || {};
  const existing = db.prepare("SELECT * FROM users WHERE id = ?").get(req.params.id);
  if (!existing) return res.status(404).json({ error: "الحساب غير موجود" });
  if (!name) return res.status(400).json({ error: "الاسم مطلوب" });
  const finalRole = VALID_ROLES.includes(role) ? role : existing.role;
  if (finalRole === "teacher" && !linkedTeacherId) return res.status(400).json({ error: "يجب اختيار المعلم المرتبط بهذا الحساب" });
  if (finalRole === "student" && !linkedStudentId) return res.status(400).json({ error: "يجب اختيار الطالب المرتبط بهذا الحساب" });

  // BUG-05: never let the system end up with zero administrators. This applies to any
  // admin (including yourself) — demoting a non-last admin stays allowed.
  if (existing.role === "admin" && finalRole !== "admin" && countAdmins() <= 1) {
    return res.status(400).json({ error: "لا يمكن تغيير دور آخر حساب مدير في النظام — عيّن مديرًا آخر أولًا." });
  }

  // Password length is validated BEFORE any write, so a rejected password can no
  // longer leave the name/role change half-applied.
  if (newPassword && newPassword.length < 6) {
    return res.status(400).json({ error: "يجب ألا تقل كلمة المرور عن 6 أحرف" });
  }

  db.prepare(
    "UPDATE users SET name=?, role=?, linked_teacher_id=?, linked_student_id=? WHERE id=?"
  ).run(name, finalRole, finalRole === "teacher" ? linkedTeacherId : null, finalRole === "student" ? linkedStudentId : null, req.params.id);

  if (existing.role !== finalRole) {
    audit.record(req, {
      action: audit.ACTIONS.USER_ROLE_CHANGE, entity: "user", entityId: req.params.id,
      summary: `تغيير دور "${existing.username}"`,
      before: { role: existing.role }, after: { role: finalRole },
    });
  }
  if (newPassword) {
    db.prepare("UPDATE users SET password_hash = ?, password_version = COALESCE(password_version,1) + 1 WHERE id = ?")
      .run(bcrypt.hashSync(newPassword, 10), req.params.id);
    audit.record(req, {
      action: audit.ACTIONS.PASSWORD_RESET, entity: "user", entityId: req.params.id,
      summary: `أعاد المدير تعيين كلمة مرور "${existing.username}" (أُبطلت جلساته)`,
    });
  }
  res.json({ ok: true });
});

router.delete("/users/:id", requireAuth, requireRole("admin"), (req, res) => {
  if (Number(req.params.id) === req.user.id) {
    return res.status(400).json({ error: "لا يمكنك حذف حسابك الخاص" });
  }
  const target = db.prepare("SELECT role FROM users WHERE id = ?").get(req.params.id);
  if (!target) return res.status(404).json({ error: "الحساب غير موجود" });
  if (target.role === "admin" && countAdmins() <= 1) {
    return res.status(400).json({ error: "لا يمكن حذف آخر حساب مدير في النظام" });
  }
  db.prepare("DELETE FROM users WHERE id = ?").run(req.params.id);
  audit.record(req, {
    action: audit.ACTIONS.USER_DELETE, entity: "user", entityId: req.params.id,
    summary: "حذف حساب دخول", before: { role: target.role },
  });
  res.json({ ok: true });
});

module.exports = router;
