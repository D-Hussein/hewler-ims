// Maintenance command for attendance records that fall outside a student's
// enrollment window in that class (before they joined, or after they withdrew).
//
// This deliberately replaces what used to be an automatic startup deletion. Deleting
// data is never done silently or implicitly here:
//
//   npm run check:attendance    → REPORT ONLY, changes nothing (default)
//   npm run fix:attendance      → actually deletes, after printing what and taking a backup
//
// Note on the SQL: attendance_records has no surrogate `id` column (its primary key is
// the composite session_id + student_id), so rows are matched with a correlated EXISTS
// against the outer table. A NULL enrolled_at makes the date comparison NULL rather
// than true, so those rows are deliberately left alone.

const path = require("path");
const fs = require("fs");
const { db } = require("../db/db");

const APPLY = process.argv.includes("--apply");

const SELECT_OFFENDING = `
  SELECT ar.session_id, ar.student_id, ar.status,
         ats.date AS session_date, ats.class_id,
         cl.name AS class_name,
         s.name  AS student_name,
         cs.enrolled_at, cs.withdrawn_at,
         CASE
           WHEN cs.student_id IS NULL THEN 'الطالب غير مسجل في هذا الفصل'
           WHEN ats.date < substr(cs.enrolled_at, 1, 10) THEN 'قبل تاريخ التسجيل'
           ELSE 'بعد تاريخ الانسحاب'
         END AS reason
  FROM attendance_records ar
  JOIN attendance_sessions ats ON ats.id = ar.session_id
  LEFT JOIN classes  cl ON cl.id = ats.class_id
  LEFT JOIN students s  ON s.id  = ar.student_id
  LEFT JOIN class_students cs
    ON cs.class_id = ats.class_id AND cs.student_id = ar.student_id
  WHERE cs.student_id IS NULL
     OR ats.date < substr(cs.enrolled_at, 1, 10)
     OR (cs.withdrawn_at IS NOT NULL AND ats.date > substr(cs.withdrawn_at, 1, 10))
  ORDER BY ats.date, cl.name
`;

const DELETE_OFFENDING = `
  DELETE FROM attendance_records
  WHERE EXISTS (
    SELECT 1
    FROM attendance_sessions ats
    LEFT JOIN class_students cs
      ON cs.class_id = ats.class_id
     AND cs.student_id = attendance_records.student_id
    WHERE ats.id = attendance_records.session_id
      AND (
        cs.student_id IS NULL
        OR ats.date < substr(cs.enrolled_at, 1, 10)
        OR (cs.withdrawn_at IS NOT NULL AND ats.date > substr(cs.withdrawn_at, 1, 10))
      )
  )
`;

function backupDatabase() {
  const { dataDir } = require("../db/db");
  const src = path.join(dataDir, "institute.db");
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const dest = path.join(dataDir, `institute-before-cleanup-${stamp}.db`);
  try { db.pragma("wal_checkpoint(TRUNCATE)"); } catch (e) { /* non-fatal */ }
  fs.copyFileSync(src, dest);
  return dest;
}

const rows = db.prepare(SELECT_OFFENDING).all();

console.log("");
console.log("فحص سجلات الحضور خارج فترة تسجيل الطالب");
console.log("=".repeat(60));

if (rows.length === 0) {
  console.log("لا توجد سجلات خارج فترة التسجيل. لا حاجة لأي إجراء.");
  console.log("");
  process.exit(0);
}

console.log(`عدد السجلات المطابقة: ${rows.length}`);
console.log("");
rows.forEach((r) => {
  console.log(
    `  • ${r.student_name || "طالب #" + r.student_id} — ${r.class_name || "فصل #" + r.class_id}` +
      ` — جلسة ${r.session_date} — (${r.reason})` +
      ` [التسجيل: ${r.enrolled_at ? String(r.enrolled_at).slice(0, 10) : "—"}` +
      `${r.withdrawn_at ? ", الانسحاب: " + String(r.withdrawn_at).slice(0, 10) : ""}]`
  );
});
console.log("");

if (!APPLY) {
  console.log("=".repeat(60));
  console.log("هذا تقرير فقط — لم يُحذف أي شيء.");
  console.log("");
  console.log("راجع القائمة أعلاه أولًا. قد يكون سبب ظهور سجل هنا أن تاريخ التسجيل");
  console.log("عُدِّل بعد أخذ الحضور، وفي هذه الحالة السجل صحيح والتاريخ هو ما يحتاج تصحيحًا.");
  console.log("");
  console.log("للحذف فعليًا (مع أخذ نسخة احتياطية تلقائيًا):  npm run fix:attendance");
  console.log("=".repeat(60));
  console.log("");
  process.exit(0);
}

const backupPath = backupDatabase();
console.log(`تم أخذ نسخة احتياطية: ${path.basename(backupPath)}`);
const removed = db.prepare(DELETE_OFFENDING).run().changes;
console.log(`تم حذف ${removed} سجلًا.`);
console.log("");
