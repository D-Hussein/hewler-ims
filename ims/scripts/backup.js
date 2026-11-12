// Full backup of everything needed to restore the institute's data:
//   * the database — a consistent online snapshot (SQLite backup API), safe while the
//     server is running;
//   * the lesson attachments folder (DATA_DIR/attachments), which the in-app
//     "download backup" button does NOT include;
//   * manifest.json — SHA-256 and size of every file, row counts, and the NAMES (never the
//     values) of the environment variables this installation had set.
//
// Secrets are deliberately NOT copied: .env, data/.jwt-secret and
// initial-admin-password.txt. Keep .env (or the production JWT_SECRET) in a password
// manager/secret store; a restored system needs it to keep existing sessions valid.
//
//   npm run backup                     → DATA_DIR/backups/hewler-backup-<time>/
//   npm run backup -- --out /mnt/usb   → /mnt/usb/hewler-backup-<time>/
//
// Copy the resulting folder OFF the server. Restore with: npm run restore -- <folder> --to <new data dir>

const path = require("path");
const fs = require("fs");
const crypto = require("crypto");

const dataDir = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(__dirname, "..", "data");
const dbFile = path.join(dataDir, "institute.db");
// Checked before loading db/db.js, which would otherwise create an empty database.
if (!fs.existsSync(dbFile)) {
  console.error(`لم يتم العثور على قاعدة البيانات: ${dbFile}`);
  process.exit(1);
}
const Database = require("better-sqlite3");

const STORED_NAME = /^[a-f0-9]{32}\.[a-z0-9]+$/; // names written by utils/attachments.js and utils/media.js
const ENV_NAMES = ["NODE_ENV", "PORT", "APP_TIMEZONE", "CORS_ORIGINS", "JWT_SECRET", "ATTACHMENT_MAX_MB",
  "BUNNY_STREAM_LIBRARY_ID", "BUNNY_STREAM_API_KEY", "BUNNY_STREAM_TOKEN_KEY", "BUNNY_STREAM_PLAYBACK_TTL",
  "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_REFRESH_TOKEN", "GOOGLE_CALENDAR_ID", "LIVE_REMINDER_MINUTES"];

function sha256(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function argValue(flag) {
  const i = process.argv.indexOf(flag);
  return i !== -1 ? process.argv[i + 1] : null;
}

async function main() {
  require("dotenv").config({ path: path.join(__dirname, "..", ".env") });
  const outRoot = path.resolve(argValue("--out") || path.join(dataDir, "backups"));
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const dest = path.join(outRoot, `hewler-backup-${stamp}`);
  fs.mkdirSync(path.join(dest, "attachments"), { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.join(dest, "media"), { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.join(dest, "marketing", "assets"), { recursive: true, mode: 0o700 });

  const src = new Database(dbFile, { readonly: true, fileMustExist: true });
  await src.backup(path.join(dest, "institute.db"));
  const counts = {};
  for (const t of ["students", "teachers", "courses", "classes", "payments", "teacher_payments", "lessons", "lesson_attachments", "quiz_attempts", "study_cards", "media_files"]) {
    try { counts[t] = src.prepare(`SELECT COUNT(*) c FROM ${t}`).get().c; } catch (e) { counts[t] = null; }
  }
  let referenced = [];
  try { referenced = src.prepare("SELECT stored_name FROM lesson_attachments WHERE kind = 'file' AND stored_name IS NOT NULL").all().map((r) => r.stored_name); } catch (e) { /* pre-LMS database */ }
  src.close();

  const attDir = path.join(dataDir, "attachments");
  const files = [{ path: "institute.db", bytes: fs.statSync(path.join(dest, "institute.db")).size, sha256: sha256(path.join(dest, "institute.db")) }];
  const present = fs.existsSync(attDir) ? fs.readdirSync(attDir).filter((n) => STORED_NAME.test(n)) : [];
  for (const name of present) {
    const to = path.join(dest, "attachments", name);
    fs.copyFileSync(path.join(attDir, name), to);
    files.push({ path: `attachments/${name}`, bytes: fs.statSync(to).size, sha256: sha256(to) });
  }
  const missing = referenced.filter((n) => !present.includes(n));
  // Study media (flashcard images/audio, utils/media.js) — same naming scheme.
  const mediaDir = path.join(dataDir, "media");
  const mediaFiles = fs.existsSync(mediaDir) ? fs.readdirSync(mediaDir).filter((n) => STORED_NAME.test(n)) : [];
  for (const name of mediaFiles) {
    const to = path.join(dest, "media", name);
    fs.copyFileSync(path.join(mediaDir, name), to);
    files.push({ path: `media/${name}`, bytes: fs.statSync(to).size, sha256: sha256(to) });
  }
  // Marketing assets (uploaded/AI images, clips, music). Rendered reels are not copied:
  // they can be rendered again from their designs.
  const mktDir = path.join(dataDir, "marketing", "assets");
  const mktFiles = fs.existsSync(mktDir) ? fs.readdirSync(mktDir).filter((n) => STORED_NAME.test(n)) : [];
  for (const name of mktFiles) {
    const to = path.join(dest, "marketing", "assets", name);
    fs.copyFileSync(path.join(mktDir, name), to);
    files.push({ path: `marketing/assets/${name}`, bytes: fs.statSync(to).size, sha256: sha256(to) });
  }

  const manifest = {
    format: "hewler-backup/1",
    createdAt: new Date().toISOString(),
    sourceDataDir: dataDir,
    node: process.version,
    counts,
    files,
    attachmentsReferenced: referenced.length,
    attachmentsMissingOnDisk: missing,
    environmentVariablesSet: ENV_NAMES.filter((n) => (process.env[n] || "").trim() !== ""), // names only
    notIncluded: [".env", ".jwt-secret", "initial-admin-password.txt"],
  };
  fs.writeFileSync(path.join(dest, "manifest.json"), JSON.stringify(manifest, null, 2), { mode: 0o600 });

  console.log("");
  console.log("تم إنشاء نسخة احتياطية كاملة:");
  console.log("  " + dest);
  console.log(`  قاعدة البيانات + ${present.length} ملف مرفق + ${mediaFiles.length} ملف وسائط للمذاكرة + ${mktFiles.length} ملف تسويق`);
  if (missing.length) console.log(`  ⚠ ${missing.length} مرفق مسجل في قاعدة البيانات غير موجود على القرص (انظر manifest.json)`);
  console.log("  لم تُنسخ الأسرار (.env و .jwt-secret) — احتفظ بها في مكان آمن منفصل.");
  console.log("  انسخ المجلد إلى خارج السيرفر.");
  console.log("");
}

main().catch((e) => { console.error("فشل إنشاء النسخة الاحتياطية:", e.message); process.exit(1); });
