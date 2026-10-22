// Shared helpers for turning enrollment dates into monthly billing periods.
//
// Billing rule: payment is always in advance for the month. The month a
// student enrolls in is prorated based on which "week" of that month they
// registered in (the month is split into 4 weeks: days 1-7, 8-14, 15-21,
// 22-end). Every month after that first one is billed in full, since it's
// paid upfront at the start of the month.
//
//   Week 1 (days 1-7)   -> 100% of the month's fee
//   Week 2 (days 8-14)  -> 75%
//   Week 3 (days 15-21) -> 50%
//   Week 4 (days 22+)   -> 25%

// TZ-01: the calendar day comes from the application's timezone, not UTC.
const { todayISO } = require("./clock");

function toDate(dateStr) {
  // We only care about the calendar date, never the time of day — normalize any
  // datetime string (e.g. SQLite's "YYYY-MM-DD HH:MM:SS" enrollment timestamps)
  // down to just its date part first. Otherwise a student enrolled today at, say,
  // 2pm compares as "after" today-at-midnight and their whole schedule vanishes.
  const datePart = String(dateStr).slice(0, 10);
  return new Date(datePart + "T00:00:00");
}

function round2(n) {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

// Returns an array of 'YYYY-MM' strings from startDate's month through endDate's month, inclusive.
function monthsList(startDateStr, endDateStr) {
  if (!startDateStr || !endDateStr) return [];
  const start = toDate(startDateStr);
  const end = toDate(endDateStr);
  if (isNaN(start) || isNaN(end) || start > end) return [];
  const months = [];
  let y = start.getFullYear();
  let m = start.getMonth();
  const endY = end.getFullYear();
  const endM = end.getMonth();
  while (y < endY || (y === endY && m <= endM)) {
    months.push(`${y}-${String(m + 1).padStart(2, "0")}`);
    m++;
    if (m > 11) { m = 0; y++; }
  }
  return months;
}

function monthsElapsedInclusive(startDateStr, endDateStr) {
  return monthsList(startDateStr, endDateStr).length;
}

// 1-4, based on the day-of-month the date falls on.
function weekOfMonth(dateStr) {
  const d = toDate(dateStr);
  return Math.min(4, Math.ceil(d.getDate() / 7));
}

// The fraction of a month's fee owed for the enrollment month itself: joining later
// in the month means less of it is left to bill for.
function firstMonthProrationFactor(dateStr) {
  const week = weekOfMonth(dateStr);
  return (5 - week) / 4; // week1->1, week2->0.75, week3->0.5, week4->0.25
}

// The fraction of a month's fee owed for the withdrawal month: this is the mirror of
// the enrollment rule — the later in the month someone withdraws, the more of that
// month they were actually present for, so the more they owe.
function withdrawalProrationFactor(dateStr) {
  const week = weekOfMonth(dateStr);
  return week / 4; // week1->0.25, week2->0.5, week3->0.75, week4->1
}

// Returns [{ month: 'YYYY-MM', amountDue }, ...] from enrollDate's month through
// endDate's month inclusive. The enrollment month is prorated by how late in the
// month they joined; every month after that is billed in full (paid in advance) —
// unless a withdrawal date is given, in which case the month they withdrew in is
// *also* prorated, by how late in the month they left (the mirror rule above, so
// withdrawing early costs less and withdrawing late costs close to the full month).
// If enrollment and withdrawal both fall in the same month, the two fractions are
// combined so only the actual span they were enrolled for is billed.
function monthlyBillingSchedule(enrollDateStr, endDateStr, fee, withdrawalDateStr) {
  const months = monthsList(enrollDateStr, endDateStr);
  if (months.length === 0) return [];
  const enrollFactor = firstMonthProrationFactor(enrollDateStr);
  const withdrawalMonth = withdrawalDateStr ? String(withdrawalDateStr).slice(0, 7) : null;
  const withdrawalFactor = withdrawalDateStr ? withdrawalProrationFactor(withdrawalDateStr) : null;

  return months.map((m, idx) => {
    const isEnrollMonth = idx === 0;
    const isWithdrawalMonth = withdrawalMonth === m;
    let factor = 1;
    if (isEnrollMonth && isWithdrawalMonth) factor = Math.max(0, withdrawalFactor + enrollFactor - 1);
    else if (isEnrollMonth) factor = enrollFactor;
    else if (isWithdrawalMonth) factor = withdrawalFactor;
    return { month: m, amountDue: round2(Number(fee || 0) * factor) };
  });
}

function monthlyBillingTotal(enrollDateStr, endDateStr, fee, withdrawalDateStr) {
  return monthlyBillingSchedule(enrollDateStr, endDateStr, fee, withdrawalDateStr).reduce((s, m) => s + m.amountDue, 0);
}

// Picks the earliest of several optional cutoff dates (e.g. class closure, student
// withdrawal), falling back to "today" — used to stop billing accrual at whichever
// event happened first.
function earliestCutoff(...dates) {
  const valid = dates.filter(Boolean).sort();
  return valid.length ? valid[0] : todayISO();
}

// Applies a student's personal discount to a single fee amount (one month's tuition,
// or a one-time course fee). 'percent' is clamped to 0-100; 'fixed' never goes below 0.
function applyDiscount(amount, discountType, discountValue) {
  const amt = Number(amount || 0);
  const val = Number(discountValue || 0);
  if (discountType === "percent" && val > 0) {
    return round2(Math.max(0, amt * (1 - Math.min(100, val) / 100)));
  }
  if (discountType === "fixed" && val > 0) {
    return round2(Math.max(0, amt - val));
  }
  return round2(amt);
}

// Resolves whether a student's discount actually applies to a given billing month,
// returning the effective { type, value } to hand to applyDiscount (type 'none' means
// no discount for this particular month). A discount can be:
//   - 'always'  — applies to every month (and to one-time course fees) — the original,
//                 permanent behavior.
//   - 'range'   — only applies to months from discount_start_month through
//                 discount_end_month inclusive (a single covered month is just a range
//                 where both are equal). One-time course fees have no month to check
//                 against, so a 'range'-scoped discount never applies to them.
function discountForMonth(student, month) {
  const none = { type: "none", value: 0 };
  if (!student || !student.discount_type || student.discount_type === "none") return none;
  if (student.discount_scope !== "range") return { type: student.discount_type, value: student.discount_value };
  if (!month) return none; // one-time fee, no month to compare a range against
  if (student.discount_start_month && month < student.discount_start_month) return none;
  if (student.discount_end_month && month > student.discount_end_month) return none;
  return { type: student.discount_type, value: student.discount_value };
}

const MONTH_NAMES_AR = ["يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو", "يوليو", "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر"];
function monthLabel(m) {
  if (!m) return "";
  const [y, mo] = m.split("-");
  return `${MONTH_NAMES_AR[Number(mo) - 1]} ${y}`;
}

module.exports = {
  todayISO,
  round2,
  monthsList,
  monthsElapsedInclusive,
  weekOfMonth,
  firstMonthProrationFactor,
  withdrawalProrationFactor,
  monthlyBillingSchedule,
  monthlyBillingTotal,
  earliestCutoff,
  applyDiscount,
  discountForMonth,
  monthLabel,
};
