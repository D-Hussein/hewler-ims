// Admin account recovery.
//
// This deliberately runs ONLY from the server's own terminal — it is not reachable
// over HTTP in any form. That is the whole security model: the right to recover the
// administrator account is proven by having shell access to the machine and its
// database, which is the same level of trust as being able to read data/institute.db
// directly. No email service is required, and no online "forgot password" surface is
// exposed to the internet.
//
// Commands:
//   npm run admin:list                    list every admin account
//   npm run admin:reset -- <username>     set a new random password for that account
//   npm run admin:create -- <username>    create a new admin account
//
// Every recovery is written to the audit log so it is never silent.

const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const { db, initDb } = require("../db/db");
const { nowInstant } = require("../utils/clock");
const { ACTIONS } = require("../utils/audit");

initDb();

const args = process.argv.slice(2);
const command = args[0];
const username = args[1];

function line() { console.log("-".repeat(58)); }

function recordRecovery(action, userId, summary) {
  try {
    db.prepare(
      `INSERT INTO audit_log (at, user_id, username, role, action, entity, entity_id, summary)
       VALUES (?,?,?,?,?,?,?,?)`
    ).run(nowInstant(), null, "(terminal)", "system", action, "user", String(userId), summary);
  } catch (e) {
    console.error("تعذّر تسجيل الحدث في سجل العمليات:", e.message);
  }
}

function listAdmins() {
  const admins = db
    .prepare("SELECT id, username, name, created_at FROM users WHERE role = 'admin' ORDER BY id")
    .all();
  line();
  if (admins.length === 0) {
    console.log("لا يوجد أي حساب مدير في النظام.");
    console.log("أنشئ واحدًا:  npm run admin:create -- <اسم_المستخدم>");
  } else {
    console.log(`حسابات المدير (${admins.length}):`);
    admins.forEach((a) => console.log(`  #${a.id}  ${a.username}   (${a.name || "—"})`));
  }
  line();
  return admins;
}

function newPassword() {
  return crypto.randomBytes(12).toString("base64url");
}

function resetPassword(name) {
  const user = db.prepare("SELECT * FROM users WHERE username = ?").get(name);
  if (!user) {
    console.error(`لا يوجد حساب باسم "${name}".`);
    listAdmins();
    process.exit(1);
  }
  const password = newPassword();
  // Bumping password_version signs the account out of every existing session, which is
  // the correct behaviour when an account is being recovered.
  db.prepare(
    "UPDATE users SET password_hash = ?, password_version = COALESCE(password_version,1) + 1 WHERE id = ?"
  ).run(bcrypt.hashSync(password, 10), user.id);

  recordRecovery(ACTIONS.ADMIN_RECOVERY, user.id, `إعادة تعيين كلمة مرور "${name}" من طرفية الخادم`);
  line();
  console.log("تم إعادة تعيين كلمة المرور:");
  console.log("  اسم المستخدم:", name);
  console.log("  كلمة المرور الجديدة:", password);
  console.log("");
  console.log("سجّل الدخول الآن وغيّرها من «تغيير كلمة المرور».");
  console.log("أُنهيت كل الجلسات المفتوحة لهذا الحساب.");
  line();
}

function createAdmin(name) {
  const exists = db.prepare("SELECT 1 FROM users WHERE username = ?").get(name);
  if (exists) {
    console.error(`اسم المستخدم "${name}" مستخدم بالفعل. لإعادة تعيين كلمته:  npm run admin:reset -- ${name}`);
    process.exit(1);
  }
  const password = newPassword();
  const info = db
    .prepare("INSERT INTO users (username, password_hash, name, role) VALUES (?,?,?,?)")
    .run(name, bcrypt.hashSync(password, 10), name, "admin");

  recordRecovery(ACTIONS.ADMIN_RECOVERY, info.lastInsertRowid, `إنشاء حساب مدير "${name}" من طرفية الخادم`);
  line();
  console.log("تم إنشاء حساب مدير جديد:");
  console.log("  اسم المستخدم:", name);
  console.log("  كلمة المرور:", password);
  console.log("");
  console.log("سجّل الدخول وغيّرها فورًا.");
  line();
}

switch (command) {
  case "list":
    listAdmins();
    break;
  case "reset":
    if (!username) { console.error("الاستخدام:  npm run admin:reset -- <اسم_المستخدم>"); process.exit(1); }
    resetPassword(username);
    break;
  case "create":
    if (!username) { console.error("الاستخدام:  npm run admin:create -- <اسم_المستخدم>"); process.exit(1); }
    createAdmin(username);
    break;
  default:
    line();
    console.log("أداة استرجاع حساب المدير (تعمل من طرفية الخادم فقط)");
    line();
    console.log("  npm run admin:list                  عرض حسابات المدير");
    console.log("  npm run admin:reset -- <username>   كلمة مرور جديدة لحساب موجود");
    console.log("  npm run admin:create -- <username>  إنشاء حساب مدير جديد");
    line();
    process.exit(command ? 1 : 0);
}
