// Shared server-side input validators.
//
// These exist so that the API is safe when called directly, not just through the UI.
// The allowed attendance statuses are exactly the three the rest of the system already
// understands (the attendance board cycles present → late → absent, and the attendance
// percentage maths in routes/students.js scores present=1, late=0.5, anything else=0).

const ATTENDANCE_STATUSES = ["present", "late", "absent"];

// True only for a real calendar date written as YYYY-MM-DD. Rejects wrong shapes
// ("not-a-date"), impossible months ("2026-13-01") and days that don't exist in that
// month ("2026-02-31") — Date() would otherwise silently roll those over.
function isValidISODate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

function isValidMonth(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}$/.test(value)) return false;
  const m = Number(value.split("-")[1]);
  return m >= 1 && m <= 12;
}

function isValidAttendanceStatus(value) {
  return ATTENDANCE_STATUSES.includes(value);
}

// Parses a numeric score for an exam. Returns { ok, value, error }.
// `null` (an ungraded student) is explicitly allowed; anything non-numeric, negative,
// or above that exam's own total_marks is rejected. The maximum always comes from the
// exam row itself — the system lets each exam define its own total.
function parseExamScore(raw, totalMarks) {
  if (raw === "" || raw === null || raw === undefined) return { ok: true, value: null };
  if (typeof raw === "boolean" || Array.isArray(raw) || typeof raw === "object") {
    return { ok: false, error: "الدرجة يجب أن تكون رقمًا" };
  }
  const n = Number(raw);
  if (!Number.isFinite(n)) return { ok: false, error: "الدرجة يجب أن تكون رقمًا" };
  if (n < 0) return { ok: false, error: "الدرجة لا يمكن أن تكون سالبة" };
  const max = Number(totalMarks);
  if (Number.isFinite(max) && n > max) {
    return { ok: false, error: `الدرجة لا يمكن أن تتجاوز الدرجة الكلية (${max})` };
  }
  return { ok: true, value: n };
}

module.exports = {
  ATTENDANCE_STATUSES,
  isValidISODate,
  isValidMonth,
  isValidAttendanceStatus,
  parseExamScore,
};
