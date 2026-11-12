require("dotenv").config();
const express = require("express");
const path = require("path");
const cors = require("cors");
const { initDb } = require("./db/db");
const { describeTimeZone } = require("./utils/clock");
const requireAuth = require("./middleware/auth");
const { requireRole } = requireAuth;
const adminOnly = requireRole("admin", "staff");

const app = express();

// SEC-06 — CORS.
// The browser app is served by this same server, so it needs no cross-origin access at
// all: same-origin requests don't involve CORS. By default we therefore allow no
// cross-origin callers. Extra origins can be whitelisted explicitly via CORS_ORIGINS
// (comma-separated) for setups that host the frontend elsewhere; in development,
// localhost is allowed so tooling on another port still works.
const configuredOrigins = (process.env.CORS_ORIGINS || "")
  .split(",").map((o) => o.trim()).filter(Boolean);
const isProduction = process.env.NODE_ENV === "production";

app.use(
  cors({
    origin(origin, callback) {
      // No Origin header = same-origin navigation, curl, or a mobile webview — allowed.
      if (!origin) return callback(null, true);
      if (configuredOrigins.includes(origin)) return callback(null, true);
      if (!isProduction && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) {
        return callback(null, true);
      }
      // Refuse the CORS grant without throwing: the browser blocks the read, and
      // same-origin use of the app is unaffected.
      return callback(null, false);
    },
    credentials: false,
  })
);

// BUG-01 — the body limit must be at least as large as the biggest payload the routes
// are willing to accept. Student photos are compressed client-side to ~500px JPEG, so
// they land well under this; the limit is sized to cover that comfortably without
// inviting multi-megabyte uploads. Keep in step with MAX_PHOTO_CHARS in routes/students.js.
app.use(express.json({ limit: "2mb" }));
app.use(express.static(path.join(__dirname, "public")));

initDb();

app.use("/api/auth", require("./routes/auth"));
// Public, unauthenticated: a single aggregate number for the welcome page. See routes/public.js.
app.use("/api/public", require("./routes/public"));
app.use("/api/students", requireAuth, adminOnly, require("./routes/students"));
app.use("/api/teachers", requireAuth, adminOnly, require("./routes/teachers"));
app.use("/api/courses", requireAuth, adminOnly, require("./routes/courses"));
app.use("/api/classes", requireAuth, adminOnly, require("./routes/classes"));
app.use("/api/exams", requireAuth, adminOnly, require("./routes/exams"));
app.use("/api/schedule", requireAuth, adminOnly, require("./routes/schedule"));
app.use("/api/attendance", requireAuth, adminOnly, require("./routes/attendance"));
app.use("/api/payments", requireAuth, adminOnly, require("./routes/payments"));
app.use("/api/teacher-payments", requireAuth, adminOnly, require("./routes/teacherPayments"));
app.use("/api/expenses", requireAuth, adminOnly, require("./routes/expenses"));
app.use("/api/expense-categories", requireAuth, adminOnly, require("./routes/expenseCategories"));
app.use("/api/assets", requireAuth, adminOnly, require("./routes/assets"));
app.use("/api/accounts", requireAuth, adminOnly, require("./routes/accounts"));
app.use("/api/dashboard", requireAuth, adminOnly, require("./routes/dashboard"));
app.use("/api/admin/backup", requireAuth, requireRole("admin"), require("./routes/backup"));
app.use("/api/audit", requireAuth, requireRole("admin"), require("./routes/audit"));
// Same permission level as archiving itself (admin + staff), so whoever can archive
// can also undo it.
app.use("/api/archive", requireAuth, adminOnly, require("./routes/archive"));

// Online learning: curriculum management for admin/staff (all courses) and teachers
// (only the courses of their own classes — checked per request inside the router).
app.use("/api/curriculum", requireAuth, requireRole("admin", "staff", "teacher"), require("./routes/curriculum"));
app.use("/api/quizzes", requireAuth, requireRole("admin", "staff", "teacher"), require("./routes/quizzes"));
app.use("/api/discussions", requireAuth, requireRole("admin", "staff", "teacher"), require("./routes/discussions"));
app.use("/api/notifications", require("./routes/notifications"));
app.use("/api/live", requireAuth, requireRole("admin", "staff", "teacher"), require("./routes/live"));
// Study tools: students (/api/study), staff+teachers (/api/study-manage), small media.
app.use("/api/study", require("./routes/study"));
app.use("/api/study-manage", requireAuth, requireRole("admin", "staff", "teacher"), require("./routes/studyManage"));
app.use("/api/practice", require("./routes/practice"));
app.use("/api/practice-manage", requireAuth, requireRole("admin", "staff", "teacher"), require("./routes/practiceManage"));
app.use("/api/assignments", require("./routes/assignments"));
app.use("/api/assignments-manage", requireAuth, requireRole("admin", "staff", "teacher"), require("./routes/assignmentsManage"));
app.use("/api/media", require("./routes/media"));
// Content marketing: signed file links (no auth header) first, then the staff API.
app.use("/api/marketing/files", require("./routes/marketingFiles"));
app.use("/api/marketing", requireAuth, requireRole("admin", "staff"), require("./routes/marketing"));
// Students reach course content only through this router, which re-checks enrolment and
// the lesson release rules on every request.
app.use("/api/learn", require("./routes/learn"));

// Self-service portals: a teacher or student account only ever sees their own data —
// these routers enforce their own role check and never expose other people's records.
app.use("/api/me/teacher", require("./routes/meTeacher"));
app.use("/api/me/student", require("./routes/meStudent"));

// Anything that isn't an API call falls through to the single-page app
app.get(/^(?!\/api).*/, (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

// SEC-05 — Global error handler.
// Everything useful is logged server-side; the client only ever receives a safe,
// human-readable Arabic message. Stack traces, file paths and raw SQL errors never
// leave the server.
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  const ref = Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  console.error(`[error ${ref}] ${req.method} ${req.originalUrl}`);
  console.error(err && err.stack ? err.stack : err);

  if (res.headersSent) return;

  // Oversized request body (e.g. a photo above the limit) — tell the user plainly.
  if (err && (err.type === "entity.too.large" || err.status === 413)) {
    return res.status(413).json({
      error: "حجم البيانات المرسلة كبير جدًا. إذا كنت ترفع صورة، استخدم صورة أصغر.",
      ref,
    });
  }
  // Malformed JSON body.
  if (err && err.type === "entity.parse.failed") {
    return res.status(400).json({ error: "صيغة الطلب غير صحيحة.", ref });
  }
  // Database constraint violations map to a client mistake, not a server fault.
  if (err && typeof err.code === "string" && err.code.startsWith("SQLITE_CONSTRAINT")) {
    return res.status(400).json({
      error: "لا يمكن تنفيذ هذه العملية لأنها تخالف قيود البيانات (قد يكون السجل مرتبطًا بسجلات أخرى أو مكررًا).",
      ref,
    });
  }

  res.status(500).json({
    error: "حدث خطأ غير متوقع في الخادم. إذا تكرر الأمر أبلغ المسؤول بالرقم المرجعي.",
    ref,
  });
});

const PORT = process.env.PORT || 4000;
// In-app reminders shortly before live lessons (see utils/live.js).
require("./utils/live").startReminderLoop();
require("./utils/assignments").startReminderLoop();

app.listen(PORT, () => {
  console.log(`التوقيت المعتمد للنظام: ${describeTimeZone()}  (عدّله عبر APP_TIMEZONE)`);
  console.log(`Institute Management System running at http://localhost:${PORT}`);
});
