// Content marketing: where source content comes from, the prompts sent to the AI, and
// validation of designs (posts, carousels, stories, reels).
//
// Division of labour: the AI writes ideas and words; the design templates
// (public/js/mkt-render.js) draw every image, so Arabic text is always typeset correctly
// and every output carries the institute's identity.

const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");
const { db, dataDir } = require("../db/db");

const KINDS = ["post", "carousel", "story", "reel"];
const KIND_LABELS = { post: "منشور", carousel: "كاروسيل", story: "ستوري", reel: "ريلز" };
const TEMPLATES = ["navy", "cream", "gold", "photo"];
const GOALS = {
  enroll: "جذب طلاب جدد للتسجيل في الكورس",
  tip: "تقديم معلومة تعليمية مفيدة تبني الثقة بالمعهد",
  engage: "زيادة التفاعل (أسئلة، تحديات، اختبر نفسك)",
  showcase: "عرض جودة التعليم في المعهد ونتائج الطلاب",
  announce: "إعلان (كورس جديد، موعد، عرض)",
};
const TONES = { friendly: "ودّية وبسيطة", professional: "احترافية وواثقة", energetic: "حماسية وشبابية" };
const MAX_SOURCE_CHARS = 12000;

const clean = (v, max) => (v === undefined || v === null ? "" : String(v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").replace(/\r\n?/g, "\n").trim().slice(0, max));

// ---------- sources ----------
function listSources() {
  const lessons = db.prepare(
    `SELECT l.id, l.title, m.title AS module_title, c.id AS course_id, c.name AS course_name FROM lessons l
     JOIN course_modules m ON m.id = l.module_id JOIN courses c ON c.id = m.course_id
     WHERE l.archived_at IS NULL AND m.archived_at IS NULL AND c.archived_at IS NULL ORDER BY c.name, m.position, l.position`
  ).all();
  const decks = db.prepare(
    `SELECT d.id, d.title, c.name AS course_name FROM study_decks d JOIN courses c ON c.id = d.course_id
     WHERE d.owner_student_id IS NULL AND d.archived_at IS NULL ORDER BY c.name, d.title`
  ).all();
  const practice = db.prepare(
    `SELECT s.id, s.title, c.name AS course_name FROM practice_sets s JOIN courses c ON c.id = s.course_id WHERE s.archived_at IS NULL ORDER BY c.name, s.title`
  ).all();
  const files = db.prepare(
    `SELECT a.id, a.title, a.original_name, l.title AS lesson_title, c.name AS course_name FROM lesson_attachments a
     JOIN lessons l ON l.id = a.lesson_id JOIN course_modules m ON m.id = l.module_id JOIN courses c ON c.id = m.course_id
     WHERE a.kind = 'file' AND a.archived_at IS NULL AND (a.mime = 'application/pdf' OR lower(a.original_name) LIKE '%.pdf') ORDER BY c.name, l.title`
  ).all();
  const courses = db.prepare("SELECT id, name, description FROM courses WHERE archived_at IS NULL ORDER BY name").all();
  return { lessons, decks, practice, files, courses };
}

function pdfText(file) {
  return new Promise((resolve) => {
    execFile(process.env.PDFTOTEXT_PATH || "pdftotext", ["-l", "40", "-enc", "UTF-8", file, "-"], { timeout: 30000, maxBuffer: 8 * 1024 * 1024 }, (e, out) => resolve(e ? null : String(out)));
  });
}

function httpError(status, message) { const e = new Error(message); e.status = status; return e; }

// The text the AI works from, built from something already in the system.
async function sourceText(type, id, text) {
  if (type === "text") {
    const t = clean(text, MAX_SOURCE_CHARS);
    if (t.length < 10) throw httpError(400, "اكتب النص الذي ستُبنى عليه الأفكار (10 أحرف على الأقل)");
    return { title: t.split("\n")[0].slice(0, 80), text: t };
  }
  id = Number(id);
  if (type === "course") {
    const c = db.prepare("SELECT * FROM courses WHERE id = ? AND archived_at IS NULL").get(id);
    if (!c) throw httpError(404, "الكورس غير موجود");
    const lessons = db.prepare(
      `SELECT l.title, m.title AS mt FROM lessons l JOIN course_modules m ON m.id = l.module_id WHERE m.course_id = ? AND l.archived_at IS NULL AND m.archived_at IS NULL ORDER BY m.position, l.position`
    ).all(id);
    const t = [`الكورس: ${c.name}`, c.description ? `الوصف: ${c.description}` : "", c.duration ? `المدة: ${c.duration}` : "",
      lessons.length ? "المنهاج:\n" + lessons.map((l) => `- ${l.mt}: ${l.title}`).join("\n") : ""].filter(Boolean).join("\n");
    return { title: c.name, text: t.slice(0, MAX_SOURCE_CHARS) };
  }
  if (type === "lesson") {
    const l = db.prepare(
      `SELECT l.*, m.title AS module_title, c.name AS course_name FROM lessons l JOIN course_modules m ON m.id = l.module_id JOIN courses c ON c.id = m.course_id WHERE l.id = ?`
    ).get(id);
    if (!l) throw httpError(404, "الدرس غير موجود");
    let t = `الكورس: ${l.course_name}\nالوحدة: ${l.module_title}\nالدرس: ${l.title}\n${l.description || ""}`;
    const pdfs = db.prepare("SELECT * FROM lesson_attachments WHERE lesson_id = ? AND kind = 'file' AND archived_at IS NULL AND (mime = 'application/pdf' OR lower(original_name) LIKE '%.pdf') LIMIT 3").all(id);
    for (const a of pdfs) {
      if (t.length > MAX_SOURCE_CHARS) break;
      const p = attachmentPath(a);
      const body = p ? await pdfText(p) : null;
      if (body) t += `\n\nمن الملف «${a.title}»:\n${body}`;
    }
    return { title: l.title, text: clean(t, MAX_SOURCE_CHARS) };
  }
  if (type === "deck") {
    const d = db.prepare("SELECT d.*, c.name AS course_name FROM study_decks d JOIN courses c ON c.id = d.course_id WHERE d.id = ? AND d.owner_student_id IS NULL").get(id);
    if (!d) throw httpError(404, "الحزمة غير موجودة");
    const cards = db.prepare("SELECT front, back FROM study_cards WHERE deck_id = ? AND archived_at IS NULL ORDER BY position LIMIT 60").all(id);
    return { title: d.title, text: clean(`الكورس: ${d.course_name}\nحزمة كروت: ${d.title}\n` + cards.map((c) => `- ${c.front} ← ${c.back || ""}`).join("\n"), MAX_SOURCE_CHARS) };
  }
  if (type === "practice") {
    const s = db.prepare("SELECT s.*, c.name AS course_name FROM practice_sets s JOIN courses c ON c.id = s.course_id WHERE s.id = ?").get(id);
    if (!s) throw httpError(404, "التدريب غير موجود");
    const P = require("./practice");
    const qs = db.prepare("SELECT * FROM practice_questions WHERE set_id = ? AND archived_at IS NULL ORDER BY position LIMIT 40").all(id);
    return { title: s.title, text: clean(`الكورس: ${s.course_name}\nتدريب: ${s.title}\n` + qs.map((q) => `- سؤال: ${q.prompt.replace(/\{\{([^}|]+)[^}]*\}\}/g, "$1")} | الجواب: ${P.solutionView(q).text || ""}`).join("\n"), MAX_SOURCE_CHARS) };
  }
  if (type === "file") {
    const a = db.prepare("SELECT a.*, l.title AS lesson_title FROM lesson_attachments a JOIN lessons l ON l.id = a.lesson_id WHERE a.id = ? AND a.kind = 'file'").get(id);
    if (!a) throw httpError(404, "الملف غير موجود");
    const p = attachmentPath(a);
    const body = p ? await pdfText(p) : null;
    if (!body || body.trim().length < 20) throw httpError(400, "تعذّر استخراج نص من هذا الملف (قد يكون صورًا ممسوحة ضوئيًا)");
    return { title: a.title, text: clean(`الدرس: ${a.lesson_title}\nالملف: ${a.title}\n${body}`, MAX_SOURCE_CHARS) };
  }
  throw httpError(400, "نوع المصدر غير صالح");
}

function attachmentPath(a) {
  if (!a.stored_name || !/^[a-f0-9]{32}\.[a-z0-9]+$/.test(a.stored_name)) return null;
  const p = path.join(dataDir, "attachments", a.stored_name);
  return fs.existsSync(p) ? p : null;
}

// ---------- brief + brand ----------
function parseBrief(b) {
  const goal = GOALS[b.goal] ? b.goal : "tip";
  const tone = TONES[b.tone] ? b.tone : "friendly";
  const count = Math.max(3, Math.min(10, Number(b.count) || 6));
  return { goal, tone, count, audience: clean(b.audience, 200), extra: clean(b.extra, 600) };
}

function getBrand() {
  const rows = db.prepare("SELECT key, value FROM mkt_settings WHERE key LIKE 'brand_%'").all();
  const m = Object.fromEntries(rows.map((r) => [r.key.slice(6), r.value]));
  return { name: m.name || "معهد هولير", handle: m.handle || "", phone: m.phone || "", site: m.site || "", location: m.location || "الحسكة" };
}
function setBrand(b) {
  const up = db.prepare("INSERT INTO mkt_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value");
  const vals = { name: clean(b.name, 60) || "معهد هولير", handle: clean(b.handle, 60), phone: clean(b.phone, 40), site: clean(b.site, 80), location: clean(b.location, 60) };
  db.transaction(() => Object.entries(vals).forEach(([k, v]) => up.run("brand_" + k, v)))();
  return getBrand();
}

// ---------- prompts ----------
function systemPrompt(brand) {
  return `أنت خبير تسويق بالمحتوى على إنستغرام لـ«${brand.name}»، معهد تدريب في ${brand.location || "الحسكة"} (سوريا) يدرّس: العلوم والتكنولوجيا والبرمجة والفنون واللغات.
اكتب بالعربية الفصحى المبسّطة القريبة من الناس، بجمل قصيرة واضحة تناسب الشاشة. لا تخترع أرقامًا أو نتائج أو أسعارًا أو مواعيد غير موجودة في المحتوى المعطى. لا تذكر أسماء طلاب.
أجب دائمًا بكائن JSON صالح فقط، بدون أي نص قبله أو بعده.`;
}

function ideasPrompt(brief, source) {
  return `الهدف: ${GOALS[brief.goal]}
النبرة: ${TONES[brief.tone]}
${brief.audience ? `الجمهور: ${brief.audience}\n` : ""}${brief.extra ? `تعليمات إضافية: ${brief.extra}\n` : ""}
المحتوى المصدر:
"""
${source.text}
"""

اقترح ${brief.count} أفكار منشورات متنوعة مبنية على هذا المحتوى (معلومة سريعة، خطأ شائع، سؤال تفاعلي، اختبر نفسك، قبل/بعد، خطوات، تعريف بالكورس…)، ونوّع الصيغة بين post و carousel و story و reel.
الشكل المطلوب:
{"ideas":[{"title":"عنوان قصير للفكرة","format":"post|carousel|story|reel","angle":"الزاوية في جملة","hook":"جملة افتتاحية تشد الانتباه (أقل من 10 كلمات)","points":["نقطة قصيرة","…"],"caption":"نص المنشور على إنستغرام (3-6 أسطر مع دعوة لاتخاذ إجراء)","hashtags":["#وسم","…"],"imagePrompt":"English description of a background illustration for this idea, no text"}]}`;
}

const SHAPES = {
  post: '{"slides":[{"heading":"عنوان قوي (حتى 8 كلمات)","body":"نص قصير (حتى 30 كلمة)","cta":"دعوة قصيرة لاتخاذ إجراء"}]}  ← شريحة واحدة',
  story: '{"slides":[{"heading":"عنوان (حتى 7 كلمات)","body":"نص قصير جدًا (حتى 20 كلمة)","cta":"دعوة قصيرة"}]}  ← شريحة واحدة',
  carousel: '{"slides":[{"heading":"…","body":"…"}]}  ← من 5 إلى 8 شرائح: الأولى غلاف بعنوان يشد الانتباه، ثم شريحة لكل فكرة (عنوان حتى 7 كلمات ونص حتى 30 كلمة)، والأخيرة دعوة لاتخاذ إجراء مع "cta"',
  reel: '{"slides":[{"heading":"…","body":"…","duration":3}]}  ← من 5 إلى 8 مشاهد لفيديو عمودي قصير: كل مشهد نص يظهر على الشاشة (عنوان حتى 6 كلمات ونص حتى 15 كلمة)، والمدة بالثواني بين 2 و6، المجموع أقل من 40 ثانية؛ المشهد الأول خطّاف قوي والأخير دعوة لاتخاذ إجراء',
};

function designPrompt(kind, idea, brief, source) {
  return `الهدف: ${GOALS[brief.goal]} — النبرة: ${TONES[brief.tone]}
الفكرة: ${idea.title}
الزاوية: ${idea.angle || ""}
الخطّاف: ${idea.hook || ""}
النقاط: ${(idea.points || []).join(" | ")}

المحتوى المصدر (للدقة فقط):
"""
${source.slice(0, 6000)}
"""

اكتب محتوى تصميم ${KIND_LABELS[kind]} بهذا الشكل:
${SHAPES[kind]}
وأضف إلى نفس الكائن: "caption" (نص المنشور 3-6 أسطر مع دعوة لاتخاذ إجراء)، و"hashtags" (من 5 إلى 12 وسمًا عربيًا وإنجليزيًا مناسبًا)، و"imagePrompt" (English, background illustration, no text).`;
}

// ---------- normalisation ----------
function normIdeas(raw) {
  const list = Array.isArray(raw && raw.ideas) ? raw.ideas : [];
  return list.slice(0, 10).map((i) => ({
    title: clean(i.title, 120) || clean(i.hook, 120),
    format: KINDS.includes(i.format) ? i.format : "post",
    angle: clean(i.angle, 300), hook: clean(i.hook, 160),
    points: (Array.isArray(i.points) ? i.points : []).map((p) => clean(p, 200)).filter(Boolean).slice(0, 8),
    caption: clean(i.caption, 2200), hashtags: normTags(i.hashtags), imagePrompt: clean(i.imagePrompt, 500),
  })).filter((i) => i.title); // an idea without a title or a hook is empty
}
function normTags(t) {
  const list = Array.isArray(t) ? t : String(t || "").split(/[\s,،]+/);
  return [...new Set(list.map((x) => clean(x, 60).replace(/\s+/g, "_")).filter(Boolean).map((x) => (x.startsWith("#") ? x : "#" + x)))].slice(0, 30);
}

const SLIDE_LIMITS = { post: [1, 1], story: [1, 1], carousel: [2, 10], reel: [1, 12] };
function normSlide(s, kind) {
  const out = { heading: clean(s && s.heading, 160), body: clean(s && s.body, 600), cta: clean(s && s.cta, 80) };
  const bg = s && s.bg;
  out.bg = bg && bg.type === "asset" && Number(bg.assetId) ? { type: "asset", assetId: Number(bg.assetId), start: Math.max(0, Number(bg.start) || 0) } : { type: "template" };
  if (kind === "reel") {
    out.duration = Math.min(10, Math.max(1.5, Number(s && s.duration) || 3));
    out.motion = ["zoom-in", "zoom-out", "none"].includes(s && s.motion) ? s.motion : "zoom-in";
    out.textAnim = ["fade", "slide", "none"].includes(s && s.textAnim) ? s.textAnim : "slide";
  }
  return out;
}

// data: { slides, music?, showLogo, transition } → normalised, or { error }.
function normData(kind, d) {
  d = d || {};
  const [min, max] = SLIDE_LIMITS[kind];
  let slides = (Array.isArray(d.slides) ? d.slides : []).slice(0, max).map((s) => normSlide(s, kind));
  if (!slides.length) slides = [normSlide({}, kind)];
  if (slides.length < min) return { error: `الكاروسيل يحتاج ${min} شرائح على الأقل` };
  const out = { slides, showLogo: d.showLogo !== false, align: d.align === "center" ? "center" : "start" };
  if (kind === "reel") {
    const total = slides.reduce((a, s) => a + s.duration, 0);
    if (total > 90) return { error: "مدة الريلز أطول من 90 ثانية" };
    out.transition = d.transition === "none" ? "none" : "fade";
    out.music = d.music && Number(d.music.assetId) ? { assetId: Number(d.music.assetId), volume: Math.min(1, Math.max(0.05, Number(d.music.volume) || 0.6)) } : null;
  }
  return out;
}

// A design built from an idea without calling the AI again (also the offline fallback).
function designFromIdea(kind, idea) {
  const pts = idea.points && idea.points.length ? idea.points : [idea.angle || idea.title];
  if (kind === "post" || kind === "story") return { slides: [{ heading: idea.hook || idea.title, body: pts.slice(0, 3).join("\n"), cta: "تابعنا للمزيد" }] };
  const slides = [{ heading: idea.hook || idea.title, body: kind === "carousel" ? "اسحب لتعرف ←" : "", duration: 3 }];
  pts.forEach((p) => slides.push({ heading: "", body: p, duration: 3.5 }));
  slides.push({ heading: "سجّل الآن", body: "", cta: "رابط التسجيل في البايو", duration: 3 });
  return { slides };
}

module.exports = {
  KINDS, KIND_LABELS, TEMPLATES, GOALS, TONES, listSources, sourceText, parseBrief, getBrand, setBrand,
  systemPrompt, ideasPrompt, designPrompt, normIdeas, normTags, normData, designFromIdea, clean,
};
