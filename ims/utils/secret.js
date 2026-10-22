const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

// Values that must never be accepted as a real secret: the old hardcoded fallback
// and the placeholder shipped in .env.example. Anyone reading the repository knows
// them, so a token signed with one of them is forgeable by anybody.
const REJECTED_SECRETS = new Set([
  "change-this-secret-in-.env",
  "replace-this-with-a-long-random-string",
]);

const MIN_SECRET_LENGTH = 32;

function fail(lines) {
  console.error("\n" + "=".repeat(60));
  lines.forEach((l) => console.error(l));
  console.error("=".repeat(60) + "\n");
  process.exit(1);
}

// Resolves the JWT signing secret.
//
//   1. A real JWT_SECRET in the environment is always used (production path).
//   2. In production, a missing/placeholder/short secret is a hard boot failure —
//      the server must never run with a guessable signing key.
//   3. Outside production, a strong random secret is generated once and persisted
//      to data/.jwt-secret so local development needs no configuration at all and
//      sessions still survive a restart. It is unique per installation and never
//      appears in the source tree.
function resolveJwtSecret(dataDir) {
  const fromEnv = (process.env.JWT_SECRET || "").trim();
  const isProduction = process.env.NODE_ENV === "production";

  if (fromEnv) {
    if (REJECTED_SECRETS.has(fromEnv)) {
      fail([
        "JWT_SECRET لا يزال بالقيمة الافتراضية المعروفة.",
        "هذه القيمة منشورة في الكود المصدري، ومن يعرفها يستطيع انتحال صفة المدير.",
        "",
        "أنشئ قيمة عشوائية جديدة بالأمر:",
        '  node -e "console.log(require(\'crypto\').randomBytes(48).toString(\'hex\'))"',
        "ثم ضعها في ملف .env تحت JWT_SECRET",
      ]);
    }
    if (fromEnv.length < MIN_SECRET_LENGTH) {
      fail([
        `JWT_SECRET قصير جدًا (${fromEnv.length} حرفًا، والحد الأدنى ${MIN_SECRET_LENGTH}).`,
        "مفتاح قصير يمكن تخمينه؛ استخدم قيمة عشوائية طويلة.",
      ]);
    }
    return fromEnv;
  }

  if (isProduction) {
    fail([
      "JWT_SECRET غير معرَّف، والنظام يعمل في وضع الإنتاج (NODE_ENV=production).",
      "تم إيقاف التشغيل عمدًا: بدون مفتاح توقيع سري يستطيع أي شخص إنشاء جلسة مدير.",
      "",
      "أنشئ ملف .env (انسخ .env.example) وضع فيه قيمة عشوائية طويلة:",
      '  node -e "console.log(require(\'crypto\').randomBytes(48).toString(\'hex\'))"',
    ]);
  }

  // Development convenience: a per-installation random secret, persisted so that
  // restarting the dev server doesn't invalidate everyone's session.
  const secretFile = path.join(dataDir, ".jwt-secret");
  try {
    if (fs.existsSync(secretFile)) {
      const existing = fs.readFileSync(secretFile, "utf8").trim();
      if (existing.length >= MIN_SECRET_LENGTH) return existing;
    }
  } catch (e) {
    // fall through and regenerate
  }

  const generated = crypto.randomBytes(48).toString("hex");
  try {
    if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(secretFile, generated, { mode: 0o600 });
  } catch (e) {
    console.warn("تعذّر حفظ مفتاح التطوير؛ سيتم إنشاء مفتاح جديد عند كل تشغيل (ستنتهي الجلسات عند إعادة التشغيل).");
  }
  console.warn(
    "\n[تنبيه تطوير] JWT_SECRET غير معرَّف، فتم إنشاء مفتاح عشوائي خاص بهذا التثبيت في data/.jwt-secret." +
      "\n            قبل النشر للإنتاج: عرّف JWT_SECRET في .env واضبط NODE_ENV=production.\n"
  );
  return generated;
}

module.exports = { resolveJwtSecret, REJECTED_SECRETS, MIN_SECRET_LENGTH };
