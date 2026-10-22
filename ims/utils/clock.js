// TZ-01 — the application's calendar clock.
//
// The problem this solves: "today" used to be derived from `new Date().toISOString()`,
// which is UTC. On a server running in UTC (the normal case for a VPS) that is fine,
// but the institute does not operate in UTC — so the calendar day was rolling over at
// the wrong local moment. Anything keyed to "today" (the billing cutoff, the teacher's
// today-only attendance lock, the default payment date, this month's revenue) could
// therefore land on the wrong day for a few hours every night.
//
// Everything that means "what day is it for the institute" now goes through here.
//
// Two distinct concepts are kept apart on purpose:
//   * a CALENDAR DAY / MONTH  → depends on where the institute is → uses APP_TIMEZONE.
//   * an INSTANT in time (created_at, archived_at) → timezone-independent → stays a
//     full UTC ISO timestamp, which is the correct way to record a moment.

const DEFAULT_TIMEZONE = "Asia/Baghdad";

function resolveTimeZone() {
  const configured = (process.env.APP_TIMEZONE || "").trim();
  const candidate = configured || DEFAULT_TIMEZONE;
  try {
    // Throws RangeError if the runtime doesn't know this zone.
    new Intl.DateTimeFormat("en-CA", { timeZone: candidate }).format(new Date());
    return candidate;
  } catch (e) {
    console.warn(
      `[تحذير] APP_TIMEZONE="${candidate}" غير معروف — سيتم استخدام توقيت الخادم المحلي بدلًا منه.`
    );
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  }
}

const TIME_ZONE = resolveTimeZone();

// en-CA formats as YYYY-MM-DD, which is exactly the shape stored everywhere.
const dayFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

// The current calendar date in the institute's timezone, as YYYY-MM-DD.
function todayISO(at) {
  return dayFormatter.format(at instanceof Date ? at : new Date());
}

// The current calendar month in the institute's timezone, as YYYY-MM.
function currentMonth(at) {
  return todayISO(at).slice(0, 7);
}

// A precise moment, for audit trails and archive stamps. Deliberately UTC.
function nowInstant() {
  return new Date().toISOString();
}

function describeTimeZone() {
  const offset = new Intl.DateTimeFormat("en-US", {
    timeZone: TIME_ZONE,
    timeZoneName: "shortOffset",
  })
    .formatToParts(new Date())
    .find((p) => p.type === "timeZoneName");
  return `${TIME_ZONE}${offset ? " (" + offset.value + ")" : ""}`;
}

module.exports = { TIME_ZONE, todayISO, currentMonth, nowInstant, describeTimeZone, DEFAULT_TIMEZONE };
