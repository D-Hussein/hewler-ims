// Input validation for LMS content. Each parser returns { ok: true, value } or
// { ok: false, error } with an Arabic message ready for the client.

const CONTENT_STATUSES = ["draft", "published"];
const RELEASE_MODES = ["immediate", "manual", "scheduled", "after_previous"];

const LIMITS = {
  title: 200,
  description: 5000,
  tags: 300,
  maxDurationMinutes: 24 * 60,
};

function text(raw, { field, max, required }) {
  if (raw === undefined || raw === null || raw === "") {
    return required ? { ok: false, error: `${field} مطلوب` } : { ok: true, value: null };
  }
  if (typeof raw !== "string") return { ok: false, error: `${field} يجب أن يكون نصًا` };
  const v = raw.trim();
  if (required && !v) return { ok: false, error: `${field} مطلوب` };
  if (v.length > max) return { ok: false, error: `${field} أطول من الحد المسموح (${max} حرفًا)` };
  return { ok: true, value: v || null };
}

// A precise moment, sent by the browser as an ISO-8601 string. Stored normalised to UTC.
function instant(raw, field) {
  if (raw === undefined || raw === null || raw === "") return { ok: true, value: null };
  if (typeof raw !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(raw)) {
    return { ok: false, error: `${field} غير صالح` };
  }
  const t = Date.parse(raw);
  if (!Number.isFinite(t)) return { ok: false, error: `${field} غير صالح` };
  return { ok: true, value: new Date(t).toISOString() };
}

function oneOf(raw, allowed, field, fallback) {
  if (raw === undefined || raw === null || raw === "") return { ok: true, value: fallback };
  if (!allowed.includes(raw)) return { ok: false, error: `${field} غير صالح` };
  return { ok: true, value: raw };
}

function intInRange(raw, min, max, field) {
  if (raw === undefined || raw === null || raw === "") return { ok: true, value: null };
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) return { ok: false, error: `${field} يجب أن يكون رقمًا صحيحًا بين ${min} و${max}` };
  return { ok: true, value: n };
}

// Only plain web links: blocks javascript:, data:, file: and friends.
function webUrl(raw, field) {
  if (typeof raw !== "string" || !raw.trim()) return { ok: false, error: `${field} مطلوب` };
  let u;
  try { u = new URL(raw.trim()); } catch (e) { return { ok: false, error: `${field} غير صالح` }; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return { ok: false, error: `${field} يجب أن يبدأ بـ https://` };
  if (u.href.length > 2000) return { ok: false, error: `${field} طويل جدًا` };
  return { ok: true, value: u.href };
}

// Runs a { key: () => result } map; returns { ok, values } or the first error.
function collect(checks) {
  const values = {};
  for (const [key, fn] of Object.entries(checks)) {
    const r = fn();
    if (!r.ok) return { ok: false, error: r.error };
    values[key] = r.value;
  }
  return { ok: true, values };
}

function parseModule(b, current) {
  const has = (k) => b[k] !== undefined;
  const cur = current || {};
  return collect({
    title: () => (has("title") || !current ? text(b.title, { field: "عنوان الوحدة", max: LIMITS.title, required: true }) : { ok: true, value: cur.title }),
    description: () => (has("description") ? text(b.description, { field: "الوصف", max: LIMITS.description }) : { ok: true, value: cur.description || null }),
    status: () => (has("status") ? oneOf(b.status, CONTENT_STATUSES, "حالة النشر", "draft") : { ok: true, value: cur.status || "draft" }),
    releaseAt: () => (has("releaseAt") ? instant(b.releaseAt, "موعد فتح الوحدة") : { ok: true, value: cur.release_at || null }),
    prerequisiteQuizId: () => {
      if (!has("prerequisiteQuizId")) return { ok: true, value: cur.prerequisite_quiz_id || null };
      if (b.prerequisiteQuizId === null || b.prerequisiteQuizId === "") return { ok: true, value: null };
      const n = Number(b.prerequisiteQuizId);
      return Number.isInteger(n) && n > 0 ? { ok: true, value: n } : { ok: false, error: "الاختبار المطلوب غير صالح" };
    },
  });
}

function parseLesson(b, current) {
  const has = (k) => b[k] !== undefined;
  const cur = current || {};
  const r = collect({
    title: () => (has("title") || !current ? text(b.title, { field: "عنوان الدرس", max: LIMITS.title, required: true }) : { ok: true, value: cur.title }),
    description: () => (has("description") ? text(b.description, { field: "الوصف", max: LIMITS.description }) : { ok: true, value: cur.description || null }),
    durationMinutes: () => (has("durationMinutes") ? intInRange(b.durationMinutes, 0, LIMITS.maxDurationMinutes, "المدة التقديرية") : { ok: true, value: cur.duration_minutes ?? null }),
    tags: () => (has("tags") ? text(b.tags, { field: "الكلمات المفتاحية", max: LIMITS.tags }) : { ok: true, value: cur.tags || null }),
    status: () => (has("status") ? oneOf(b.status, CONTENT_STATUSES, "حالة النشر", "draft") : { ok: true, value: cur.status || "draft" }),
    releaseMode: () => (has("releaseMode") ? oneOf(b.releaseMode, RELEASE_MODES, "طريقة الإتاحة", "immediate") : { ok: true, value: cur.release_mode || "immediate" }),
    availableAt: () => (has("availableAt") ? instant(b.availableAt, "موعد الإتاحة") : { ok: true, value: cur.available_at || null }),
    manuallyUnlocked: () => ({ ok: true, value: has("manuallyUnlocked") ? (b.manuallyUnlocked ? 1 : 0) : cur.manually_unlocked || 0 }),
  });
  if (!r.ok) return r;
  if (r.values.releaseMode === "scheduled" && !r.values.availableAt) {
    return { ok: false, error: "حدد موعد الإتاحة عند اختيار الفتح في تاريخ محدد" };
  }
  return r;
}

module.exports = { CONTENT_STATUSES, RELEASE_MODES, LIMITS, text, instant, oneOf, intInRange, webUrl, parseModule, parseLesson };
