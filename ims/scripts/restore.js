// Restores a folder made by `npm run backup` into a NEW, EMPTY data directory.
//
//   npm run restore -- <backup folder> --to <new data dir>
//
// It never overwrites existing data: the target must not exist or must be empty. Every
// file is checked against the SHA-256 in manifest.json before anything is written, and
// the restored database must pass SQLite's integrity check. To switch over: stop the
// server, start it with DATA_DIR=<new data dir> (or swap the folders), and keep the old
// data folder until you have confirmed everything.

const path = require("path");
const fs = require("fs");
const crypto = require("crypto");

function fail(msg) { console.error("فشلت الاستعادة: " + msg); process.exit(1); }

const src = process.argv[2] && !process.argv[2].startsWith("--") ? path.resolve(process.argv[2]) : null;
const toIdx = process.argv.indexOf("--to");
const target = toIdx !== -1 && process.argv[toIdx + 1] ? path.resolve(process.argv[toIdx + 1]) : null;
if (!src || !target) fail("الاستخدام: npm run restore -- <مجلد النسخة> --to <مجلد بيانات جديد>");

const manifestFile = path.join(src, "manifest.json");
if (!fs.existsSync(manifestFile)) fail("لا يوجد manifest.json في المجلد المحدد");
let manifest;
try { manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8")); } catch (e) { fail("manifest.json غير صالح"); }
if (manifest.format !== "hewler-backup/1" || !Array.isArray(manifest.files)) fail("صيغة النسخة غير معروفة");

if (fs.existsSync(target) && fs.readdirSync(target).length) fail(`المجلد الهدف ليس فارغًا: ${target} — لا يُستبدل أي بيانات موجودة`);

// 1. Verify everything first.
for (const f of manifest.files) {
  // Only the two shapes the backup writes; anything else (e.g. "../x") is refused.
  if (!(f.path === "institute.db" || /^(attachments|media|marketing\/assets)\/[a-f0-9]{32}\.[a-z0-9]+$/.test(f.path))) fail(`مسار غير متوقع في manifest: ${f.path}`);
  const file = path.join(src, f.path);
  if (!fs.existsSync(file)) fail(`ملف مفقود: ${f.path}`);
  const hash = crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  if (hash !== f.sha256) fail(`الملف تالف أو معدّل: ${f.path}`);
}

// 2. Copy into the new data directory.
fs.mkdirSync(path.join(target, "attachments"), { recursive: true, mode: 0o700 });
fs.mkdirSync(path.join(target, "media"), { recursive: true, mode: 0o700 });
fs.mkdirSync(path.join(target, "marketing", "assets"), { recursive: true, mode: 0o700 });
for (const f of manifest.files) fs.copyFileSync(path.join(src, f.path), path.join(target, f.path));

// 3. The restored database must be sound.
const Database = require("better-sqlite3");
const db = new Database(path.join(target, "institute.db"), { fileMustExist: true });
const check = db.pragma("integrity_check", { simple: true });
db.close();
if (check !== "ok") fail("فحص سلامة قاعدة البيانات فشل: " + check);

console.log("");
console.log("تمت الاستعادة والتحقق بنجاح إلى:");
console.log("  " + target);
console.log(`  قاعدة البيانات + ${manifest.files.length - 1} ملف (مرفقات ووسائط) (من نسخة ${manifest.createdAt})`);
console.log("  الخطوة التالية: أوقف الخادم ثم شغّله مع DATA_DIR=" + target);
console.log("  تذكير: يلزم نفس JWT_SECRET (من .env) وإلا سيُطلب من الجميع تسجيل الدخول من جديد.");
console.log("");
