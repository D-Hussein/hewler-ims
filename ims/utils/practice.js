// Self-checking practice: question validation, what a student may see, and grading.
//
// Question types (data_json holds the answer key):
//   mcq       { options: [text], correct: [index] }   (several correct → multi-select)
//   truefalse { answer: true|false }
//   text      { answers: [accepted], caseSensitive: bool }   — lenient matching
//   number    { answer: n, tolerance: t }                    — accepts ٠-٩ digits, "," or "٫"
//   order     { items: [text in the correct order] }
//   match     { pairs: [[left, right]] }
//   cloze     {}  — the blanks are the {{answer|alt}} parts of the prompt
//
// A student never receives data_json: studentView() sends shuffled options/items with
// opaque indexes, and the key is revealed per question only after it is answered.

const { db } = require("../db/db");
const media = require("./media");
const access = require("./studyAccess");

const TYPES = ["mcq", "truefalse", "text", "number", "order", "match", "cloze"];
const TYPE_LABELS = { mcq: "اختيار من متعدد", truefalse: "صح أو خطأ", text: "إجابة قصيرة", number: "إجابة رقمية", order: "ترتيب", match: "توصيل", cloze: "إكمال الفراغات" };
const MAX_TEXT = 2000;
const MAX_ITEMS = 12;

const clean = (v, max = MAX_TEXT) => (v === undefined || v === null ? "" : String(v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").replace(/\r\n?/g, "\n").trim().slice(0, max));
const list = (v, max = 300) => (Array.isArray(v) ? v : String(v || "").split("\n")).map((x) => clean(x, max)).filter(Boolean);

// ---------- normalisation ----------
const DIGITS = { "٠": "0", "١": "1", "٢": "2", "٣": "3", "٤": "4", "٥": "5", "٦": "6", "٧": "7", "٨": "8", "٩": "9", "۰": "0", "۱": "1", "۲": "2", "۳": "3", "۴": "4", "۵": "5", "۶": "6", "۷": "7", "۸": "8", "۹": "9" };
function toLatinDigits(s) { return String(s).replace(/[٠-٩۰-۹]/g, (d) => DIGITS[d]); }

// Lenient comparison for short answers: case, spacing, surrounding punctuation, Arabic
// diacritics and tatweel, alef/hamza forms, ى/ي, ة/ه and digit shapes do not matter.
function normalizeText(s, caseSensitive) {
  let t = toLatinDigits(String(s || "")).normalize("NFKC");
  t = t.replace(/[ً-ٰٟـ]/g, "")
    .replace(/[أإآٱ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه").replace(/ؤ/g, "و").replace(/ئ/g, "ي")
    .replace(/[’‘`´]/g, "'").replace(/[“”«»]/g, '"')
    .replace(/\s+/g, " ").trim()
    .replace(/^[\s.,!?؟،؛:;"']+|[\s.,!?؟،؛:;"']+$/g, "");
  return caseSensitive ? t : t.toLowerCase();
}
function parseNumber(s) {
  let t = toLatinDigits(String(s === undefined || s === null ? "" : s)).trim().replace(/٫/g, ".").replace(/\s/g, "");
  if (/^-?\d+,\d+$/.test(t)) t = t.replace(",", ".");
  t = t.replace(/,/g, "");
  const frac = /^(-?\d+)\/(\d+)$/.exec(t);
  if (frac) return Number(frac[2]) ? Number(frac[1]) / Number(frac[2]) : NaN;
  return t === "" ? NaN : Number(t);
}
function clozeBlanks(prompt) {
  const out = []; const re = /\{\{([^{}]+)\}\}/g; let m;
  while ((m = re.exec(prompt))) out.push(m[1].split("|").map((x) => x.trim()).filter(Boolean));
  return out;
}

// ---------- validation (staff editor) ----------
function parseQuestion(b, courseId) {
  const type = b.type;
  if (!TYPES.includes(type)) return { error: "نوع السؤال غير صالح" };
  const prompt = clean(b.prompt);
  const explanation = clean(b.explanation) || null;
  let data;
  if (type === "mcq") {
    const options = list(b.options);
    const correct = [...new Set((Array.isArray(b.correct) ? b.correct : []).map(Number))].filter((i) => Number.isInteger(i) && i >= 0 && i < options.length);
    if (options.length < 2 || options.length > MAX_ITEMS) return { error: `الخيارات من 2 إلى ${MAX_ITEMS}` };
    if (new Set(options).size !== options.length) return { error: "الخيارات مكررة" };
    if (!correct.length) return { error: "حدد الإجابة الصحيحة" };
    data = { options, correct: correct.sort((a, z) => a - z) };
  } else if (type === "truefalse") {
    if (typeof b.answer !== "boolean") return { error: "حدد: صح أم خطأ" };
    data = { answer: b.answer };
  } else if (type === "text") {
    const answers = list(b.answers);
    if (!answers.length || answers.length > 20) return { error: "أدخل إجابة مقبولة واحدة على الأقل" };
    data = { answers, caseSensitive: !!b.caseSensitive };
  } else if (type === "number") {
    const answer = parseNumber(b.answer);
    const tolerance = b.tolerance === undefined || b.tolerance === "" || b.tolerance === null ? 0 : parseNumber(b.tolerance);
    if (!Number.isFinite(answer)) return { error: "الإجابة الرقمية غير صالحة" };
    if (!Number.isFinite(tolerance) || tolerance < 0) return { error: "هامش الخطأ غير صالح" };
    data = { answer, tolerance };
  } else if (type === "order") {
    const items = list(b.items);
    if (items.length < 2 || items.length > MAX_ITEMS) return { error: `عناصر الترتيب من 2 إلى ${MAX_ITEMS}` };
    if (new Set(items).size !== items.length) return { error: "عناصر الترتيب مكررة" };
    data = { items };
  } else if (type === "match") {
    const pairs = (Array.isArray(b.pairs) ? b.pairs : []).map((p) => [clean(p && p[0], 300), clean(p && p[1], 300)]).filter((p) => p[0] || p[1]);
    if (pairs.some((p) => !p[0] || !p[1])) return { error: "كل زوج يحتاج طرفين" };
    if (pairs.length < 2 || pairs.length > MAX_ITEMS) return { error: `أزواج التوصيل من 2 إلى ${MAX_ITEMS}` };
    if (new Set(pairs.map((p) => p[0])).size !== pairs.length || new Set(pairs.map((p) => p[1])).size !== pairs.length) return { error: "أطراف التوصيل مكررة" };
    data = { pairs };
  } else if (type === "cloze") {
    const blanks = clozeBlanks(prompt);
    if (!blanks.length || blanks.length > MAX_ITEMS) return { error: "ضع فراغًا واحدًا على الأقل مثل {{الجواب}}" };
    data = { caseSensitive: !!b.caseSensitive };
  }
  if (!prompt && type !== "cloze") return { error: "نص السؤال مطلوب" };
  const out = { type, prompt, explanation, data_json: JSON.stringify(data), image_id: null, audio_id: null };
  for (const [f, col, kind] of [["imageId", "image_id", "image"], ["audioId", "audio_id", "audio"]]) {
    const id = b[f] ? Number(b[f]) : null;
    if (id) {
      const m = db.prepare("SELECT * FROM media_files WHERE id = ?").get(id);
      if (!m || m.kind !== kind || m.course_id !== courseId) return { error: "ملف وسائط غير صالح لهذا السؤال" };
    }
    out[col] = id;
  }
  return out;
}

// ---------- what the editor and the student see ----------
function editorView(q) {
  return {
    id: q.id, setId: q.set_id, type: q.type, prompt: q.prompt, explanation: q.explanation, position: q.position,
    data: JSON.parse(q.data_json), imageId: q.image_id, audioId: q.audio_id, image: media.urlFor(q.image_id), audio: media.urlFor(q.audio_id), archivedAt: q.archived_at,
  };
}

// Deterministic shuffle per (attempt, question) so a resumed attempt looks the same.
function seededOrder(n, seed) {
  const idx = [...Array(n).keys()];
  let x = ((Math.abs(Math.floor(seed)) * 7919) % 2147483646) + 1; // Park–Miller, exact in doubles
  for (let i = n - 1; i > 0; i--) {
    x = (x * 48271) % 2147483647;
    const j = x % (i + 1);
    [idx[i], idx[j]] = [idx[j], idx[i]];
  }
  // never present an ordering question already in the right order
  if (n > 1 && idx.every((v, i) => v === i)) idx.push(idx.shift());
  return idx;
}

function studentView(q, seed) {
  const d = JSON.parse(q.data_json);
  const v = { id: q.id, type: q.type, prompt: q.type === "cloze" ? q.prompt.replace(/\{\{[^{}]+\}\}/g, "{{}}") : q.prompt, image: media.urlFor(q.image_id), audio: media.urlFor(q.audio_id) };
  if (q.type === "mcq") { v.multi = d.correct.length > 1; v.options = seededOrder(d.options.length, seed + q.id).map((i) => ({ id: i, text: d.options[i] })); }
  if (q.type === "order") v.items = seededOrder(d.items.length, seed + q.id).map((i) => ({ id: i, text: d.items[i] }));
  if (q.type === "match") {
    v.left = d.pairs.map((p, i) => ({ id: i, text: p[0] }));
    v.right = seededOrder(d.pairs.length, seed + q.id).map((i) => ({ id: i, text: d.pairs[i][1] }));
  }
  if (q.type === "cloze") v.blanks = clozeBlanks(q.prompt).length;
  return v;
}

// The correct answer, shown after the question has been answered.
function solutionView(q) {
  const d = JSON.parse(q.data_json);
  const s = { explanation: q.explanation };
  if (q.type === "mcq") { s.correct = d.correct; s.text = d.correct.map((i) => d.options[i]).join(" ، "); }
  if (q.type === "truefalse") { s.answer = d.answer; s.text = d.answer ? "صح" : "خطأ"; }
  if (q.type === "text") s.text = d.answers[0];
  if (q.type === "number") s.text = String(d.answer) + (d.tolerance ? ` (± ${d.tolerance})` : "");
  if (q.type === "order") { s.order = d.items.map((_, i) => i); s.text = d.items.map((x, i) => `${i + 1}. ${x}`).join("  "); }
  if (q.type === "match") { s.pairs = d.pairs.map((_, i) => [i, i]); s.text = d.pairs.map((p) => `${p[0]} = ${p[1]}`).join(" ، "); }
  if (q.type === "cloze") { const b = clozeBlanks(q.prompt); s.blanks = b.map((x) => x[0]); s.text = s.blanks.join(" ، "); }
  return s;
}

// ---------- grading ----------
function grade(q, r) {
  const d = JSON.parse(q.data_json);
  try {
    if (q.type === "mcq") {
      const got = [...new Set((Array.isArray(r) ? r : [r]).map(Number))].sort((a, z) => a - z);
      return got.length === d.correct.length && got.every((v, i) => v === d.correct[i]);
    }
    if (q.type === "truefalse") return r === d.answer;
    if (q.type === "text") { const n = normalizeText(r, d.caseSensitive); return !!n && d.answers.some((a) => normalizeText(a, d.caseSensitive) === n); }
    if (q.type === "number") { const n = parseNumber(r); return Number.isFinite(n) && Math.abs(n - d.answer) <= d.tolerance + 1e-9; }
    if (q.type === "order") return Array.isArray(r) && r.length === d.items.length && r.every((v, i) => Number(v) === i);
    if (q.type === "match") {
      // r: [[leftId, rightId]] — correct when every left is paired with its own right
      if (!Array.isArray(r) || r.length !== d.pairs.length) return false;
      const seen = new Set();
      for (const p of r) { if (!Array.isArray(p) || Number(p[0]) !== Number(p[1]) || seen.has(Number(p[0]))) return false; seen.add(Number(p[0])); }
      return seen.size === d.pairs.length;
    }
    if (q.type === "cloze") {
      const blanks = clozeBlanks(q.prompt);
      return Array.isArray(r) && r.length === blanks.length && blanks.every((alts, i) => alts.some((a) => normalizeText(a, d.caseSensitive) === normalizeText(r[i], d.caseSensitive)));
    }
  } catch (e) { return false; }
  return false;
}

// ---------- access ----------
function setForStudent(studentId, setId) {
  const s = db.prepare("SELECT * FROM practice_sets WHERE id = ?").get(setId);
  if (!s || s.archived_at || s.status !== "published") return null;
  return access.studentCourseIds(studentId).includes(s.course_id) ? s : null;
}
function setForManager(user, setId) {
  const s = db.prepare("SELECT * FROM practice_sets WHERE id = ?").get(setId);
  if (!s || !access.canManageCourse(user, s.course_id)) return null;
  return s;
}
function activeQuestions(setId) {
  return db.prepare("SELECT * FROM practice_questions WHERE set_id = ? AND archived_at IS NULL ORDER BY position, id").all(setId);
}

module.exports = {
  TYPES, TYPE_LABELS, normalizeText, parseNumber, clozeBlanks, parseQuestion, editorView, studentView, solutionView, grade,
  setForStudent, setForManager, activeQuestions, seededOrder,
};
