// Content marketing (/api/marketing) — admin and staff only (mounted with requireRole).
//   M1: projects (a source + a brief → AI ideas), designs (post / carousel / story),
//       assets (uploaded or AI images, video clips, music), brand settings.
//   M2: reels rendered to MP4 by ffmpeg (utils/reel.js).
// Images of posts/carousels/stories are drawn in the browser from the design data, so
// the server stores only the data; reels need the server (ffmpeg).

const express = require("express");
const fs = require("fs");
const { db } = require("../db/db");
const { nowInstant } = require("../utils/clock");
const M = require("../utils/marketing");
const ai = require("../utils/ai");
const aiImage = require("../utils/aiImage");
const ff = require("../utils/ffmpeg");
const files = require("../utils/mktFiles");
const reel = require("../utils/reel");

const router = express.Router();
const NOT_FOUND = { error: "غير موجود" };
const fail = (res, e, next) => (e.status ? res.status(e.status).json({ error: e.message }) : next(e));

// ---------- status & brand ----------
router.get("/status", async (req, res) => {
  const pdf = await new Promise((r) => require("child_process").execFile(process.env.PDFTOTEXT_PATH || "pdftotext", ["-v"], { timeout: 5000 }, (e) => r(!e)));
  res.json({ ai: ai.describe(), image: aiImage.describe(), ffmpeg: await ff.isAvailable(), pdf, brand: M.getBrand() });
});
router.put("/brand", (req, res) => res.json(M.setBrand(req.body || {})));

router.get("/sources", (req, res) => res.json(M.listSources()));

// ---------- projects & ideas ----------
function projectView(p) {
  return { id: p.id, title: p.title, sourceType: p.source_type, sourceRef: p.source_ref, brief: JSON.parse(p.brief_json), ideas: JSON.parse(p.ideas_json), createdAt: p.created_at, archivedAt: p.archived_at };
}

router.get("/projects", (req, res) => {
  const rows = db.prepare(`SELECT p.*, (SELECT COUNT(*) FROM mkt_designs d WHERE d.project_id = p.id AND d.archived_at IS NULL) AS designs FROM mkt_projects p ${req.query.includeArchived === "1" ? "" : "WHERE p.archived_at IS NULL"} ORDER BY p.id DESC LIMIT 200`).all();
  res.json(rows.map((p) => ({ ...projectView(p), ideas: undefined, ideaCount: JSON.parse(p.ideas_json).length, designs: p.designs })));
});

async function generateIdeas(brief, source) {
  const raw = await ai.chatJSON(M.systemPrompt(M.getBrand()), M.ideasPrompt(brief, source), { temperature: 0.9 });
  const ideas = M.normIdeas(raw);
  if (!ideas.length) { const e = new Error("لم يقترح الذكاء الاصطناعي أفكارًا صالحة — حاول مرة أخرى"); e.status = 502; throw e; }
  return ideas;
}

router.post("/projects", async (req, res, next) => {
  try {
    const b = req.body || {};
    const brief = M.parseBrief(b);
    const src = await M.sourceText(b.sourceType, b.sourceRef, b.text);
    const ideas = b.generate === false ? [] : await generateIdeas(brief, src);
    const title = M.clean(b.title, 120) || src.title || "مشروع";
    const info = db.prepare("INSERT INTO mkt_projects (title, source_type, source_ref, source_text, brief_json, ideas_json, created_by) VALUES (?,?,?,?,?,?,?)")
      .run(title, b.sourceType, b.sourceType === "text" ? null : Number(b.sourceRef) || null, src.text, JSON.stringify(brief), JSON.stringify(ideas), req.user.id);
    res.json({ id: info.lastInsertRowid, ideas });
  } catch (e) { fail(res, e, next); }
});

function project(req, res) {
  const p = db.prepare("SELECT * FROM mkt_projects WHERE id = ?").get(req.params.id);
  if (!p) res.status(404).json(NOT_FOUND);
  return p;
}

router.get("/projects/:id", (req, res) => {
  const p = project(req, res); if (!p) return;
  const designs = db.prepare("SELECT * FROM mkt_designs WHERE project_id = ? AND archived_at IS NULL ORDER BY id DESC").all(p.id);
  res.json({ ...projectView(p), sourceText: p.source_text, designs: designs.map(designSummary) });
});

// More ideas from the same source (appended).
router.post("/projects/:id/ideas", async (req, res, next) => {
  const p = project(req, res); if (!p) return;
  try {
    const brief = { ...JSON.parse(p.brief_json), ...M.parseBrief({ ...JSON.parse(p.brief_json), ...(req.body || {}) }) };
    const ideas = JSON.parse(p.ideas_json).concat(await generateIdeas(brief, { text: p.source_text })).slice(-40);
    db.prepare("UPDATE mkt_projects SET ideas_json = ?, brief_json = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(ideas), JSON.stringify(brief), nowInstant(), p.id);
    res.json({ ideas });
  } catch (e) { fail(res, e, next); }
});

router.post("/projects/:id/archive", (req, res) => {
  const p = project(req, res); if (!p) return;
  db.prepare("UPDATE mkt_projects SET archived_at = ? WHERE id = ?").run(nowInstant(), p.id);
  res.json({ ok: true });
});

// ---------- designs ----------
function designSummary(d) {
  const data = JSON.parse(d.data_json);
  return { id: d.id, projectId: d.project_id, kind: d.kind, title: d.title, template: d.template, slides: data.slides.length, firstHeading: data.slides[0] && (data.slides[0].heading || data.slides[0].body), updatedAt: d.updated_at || d.created_at, archivedAt: d.archived_at };
}
function assetView(a) {
  return { id: a.id, kind: a.kind, mime: a.mime, sizeBytes: a.size_bytes, name: a.original_name, width: a.width, height: a.height, duration: a.duration_sec, source: a.source, prompt: a.prompt,
    url: files.urlFor("asset", a.id), thumb: a.kind === "audio" ? null : files.urlFor("thumb", a.id), createdAt: a.created_at, archivedAt: a.archived_at };
}
function designView(d) {
  const data = JSON.parse(d.data_json);
  const ids = new Set();
  data.slides.forEach((s) => { if (s.bg && s.bg.assetId) ids.add(s.bg.assetId); });
  if (data.music) ids.add(data.music.assetId);
  const assets = ids.size ? db.prepare(`SELECT * FROM mkt_assets WHERE id IN (${[...ids].map(() => "?").join(",")})`).all(...ids).map(assetView) : [];
  return { id: d.id, projectId: d.project_id, kind: d.kind, title: d.title, template: d.template, data, caption: d.caption || "", hashtags: d.hashtags ? JSON.parse(d.hashtags) : [], assets, createdAt: d.created_at, updatedAt: d.updated_at };
}

router.get("/designs", (req, res) => {
  const rows = db.prepare(`SELECT * FROM mkt_designs ${req.query.includeArchived === "1" ? "" : "WHERE archived_at IS NULL"} ORDER BY COALESCE(updated_at, created_at) DESC LIMIT 300`).all();
  res.json(rows.map(designSummary));
});

// From an idea of a project (AI writes the slides, or the idea is laid out as-is), or blank.
router.post("/designs", async (req, res, next) => {
  try {
    const b = req.body || {};
    const kind = b.kind;
    if (!M.KINDS.includes(kind)) return res.status(400).json({ error: "نوع التصميم غير صالح" });
    let p = null; let idea = null;
    if (b.projectId) {
      p = db.prepare("SELECT * FROM mkt_projects WHERE id = ?").get(b.projectId);
      if (!p) return res.status(404).json(NOT_FOUND);
      idea = JSON.parse(p.ideas_json)[Number(b.ideaIndex)];
      if (b.ideaIndex !== undefined && !idea) return res.status(404).json({ error: "الفكرة غير موجودة" });
    }
    let raw; let caption = ""; let hashtags = [];
    if (idea && b.useAI !== false && ai.isConfigured()) {
      const out = await ai.chatJSON(M.systemPrompt(M.getBrand()), M.designPrompt(kind, idea, JSON.parse(p.brief_json), p.source_text), { temperature: 0.7 });
      raw = { slides: out.slides };
      caption = M.clean(out.caption, 2200) || idea.caption; hashtags = M.normTags(out.hashtags && out.hashtags.length ? out.hashtags : idea.hashtags);
      if (!Array.isArray(out.slides) || !out.slides.length) raw = M.designFromIdea(kind, idea);
    } else if (idea) {
      raw = M.designFromIdea(kind, idea); caption = idea.caption; hashtags = idea.hashtags;
    } else {
      raw = { slides: kind === "carousel" ? [{ heading: "عنوان الغلاف", body: "اسحب لتعرف ←" }, { heading: "الفكرة الأولى", body: "اكتب النص هنا" }, { heading: "سجّل الآن", cta: "رابط التسجيل في البايو" }]
        : kind === "reel" ? [{ heading: "خطّاف يشد الانتباه", duration: 3 }, { body: "فكرة قصيرة", duration: 4 }, { heading: "سجّل الآن", cta: "رابط التسجيل في البايو", duration: 3 }]
        : [{ heading: "عنوان قوي", body: "نص قصير", cta: "تابعنا للمزيد" }] };
    }
    if (kind === "carousel" && raw.slides.length < 2) raw.slides.push({ heading: "سجّل الآن", cta: "رابط التسجيل في البايو" });
    const data = M.normData(kind, raw);
    if (data.error) return res.status(400).json({ error: data.error });
    const template = M.TEMPLATES.includes(b.template) ? b.template : "navy";
    const title = M.clean(b.title, 120) || (idea && idea.title) || `${M.KIND_LABELS[kind]} جديد`;
    const info = db.prepare("INSERT INTO mkt_designs (project_id, kind, title, template, data_json, caption, hashtags, created_by) VALUES (?,?,?,?,?,?,?,?)")
      .run(p ? p.id : null, kind, title, template, JSON.stringify(data), caption || "", JSON.stringify(hashtags || []), req.user.id);
    res.json({ id: info.lastInsertRowid, imagePrompt: idea ? idea.imagePrompt : null });
  } catch (e) { fail(res, e, next); }
});

function design(req, res) {
  const d = db.prepare("SELECT * FROM mkt_designs WHERE id = ?").get(req.params.id);
  if (!d) res.status(404).json(NOT_FOUND);
  return d;
}
router.get("/designs/:id", (req, res) => { const d = design(req, res); if (d) res.json(designView(d)); });

router.put("/designs/:id", (req, res) => {
  const d = design(req, res); if (!d) return;
  const b = req.body || {};
  const data = b.data === undefined ? JSON.parse(d.data_json) : M.normData(d.kind, b.data);
  if (data.error) return res.status(400).json({ error: data.error });
  for (const s of data.slides) {
    if (s.bg.type === "asset") {
      const a = db.prepare("SELECT kind FROM mkt_assets WHERE id = ? AND archived_at IS NULL").get(s.bg.assetId);
      if (!a || (a.kind !== "image" && !(a.kind === "video" && d.kind === "reel"))) return res.status(400).json({ error: "خلفية غير صالحة لهذا التصميم" });
    }
  }
  if (data.music && !db.prepare("SELECT 1 FROM mkt_assets WHERE id = ? AND kind = 'audio' AND archived_at IS NULL").get(data.music.assetId)) return res.status(400).json({ error: "ملف الموسيقى غير صالح" });
  const template = b.template === undefined ? d.template : (M.TEMPLATES.includes(b.template) ? b.template : null);
  if (!template) return res.status(400).json({ error: "القالب غير صالح" });
  const title = b.title === undefined ? d.title : (M.clean(b.title, 120) || d.title);
  const caption = b.caption === undefined ? d.caption : M.clean(b.caption, 2200);
  const hashtags = b.hashtags === undefined ? d.hashtags : JSON.stringify(M.normTags(b.hashtags));
  db.prepare("UPDATE mkt_designs SET title=?, template=?, data_json=?, caption=?, hashtags=?, updated_at=? WHERE id=?")
    .run(title, template, JSON.stringify(data), caption, hashtags, nowInstant(), d.id);
  res.json(designView(db.prepare("SELECT * FROM mkt_designs WHERE id = ?").get(d.id)));
});

router.post("/designs/:id/duplicate", (req, res) => {
  const d = design(req, res); if (!d) return;
  const info = db.prepare("INSERT INTO mkt_designs (project_id, kind, title, template, data_json, caption, hashtags, created_by) VALUES (?,?,?,?,?,?,?,?)")
    .run(d.project_id, d.kind, `${d.title} (نسخة)`.slice(0, 120), d.template, d.data_json, d.caption, d.hashtags, req.user.id);
  res.json({ id: info.lastInsertRowid });
});
router.post("/designs/:id/archive", (req, res) => {
  const d = design(req, res); if (!d) return;
  db.prepare("UPDATE mkt_designs SET archived_at = ? WHERE id = ?").run(nowInstant(), d.id);
  res.json({ ok: true });
});

// ---------- assets ----------
router.get("/assets", (req, res) => {
  const kind = ["image", "video", "audio"].includes(req.query.kind) ? req.query.kind : null;
  const rows = db.prepare(`SELECT * FROM mkt_assets WHERE archived_at IS NULL ${kind ? "AND kind = ?" : ""} ORDER BY id DESC LIMIT 300`).all(...(kind ? [kind] : []));
  res.json(rows.map(assetView));
});

router.put("/assets", async (req, res, next) => {
  const kind = req.query.kind;
  if (!["image", "video", "audio"].includes(kind)) { req.resume(); return res.status(400).json({ error: "نوع الملف غير مدعوم" }); }
  try {
    const f = await files.storeAsset(req, kind);
    const name = M.clean(req.query.name, 150) || null;
    const info = db.prepare("INSERT INTO mkt_assets (kind, mime, size_bytes, stored_name, original_name, width, height, duration_sec, source, created_by) VALUES (?,?,?,?,?,?,?,?, 'upload', ?)")
      .run(f.kind, f.mime, f.size, f.storedName, name, f.width || null, f.height || null, f.duration || null, req.user.id);
    res.json(assetView(db.prepare("SELECT * FROM mkt_assets WHERE id = ?").get(info.lastInsertRowid)));
  } catch (e) { fail(res, e, next); }
});

router.post("/assets/ai-image", async (req, res, next) => {
  const prompt = M.clean((req.body || {}).prompt, 1000);
  if (prompt.length < 3) return res.status(400).json({ error: "اكتب وصف الصورة" });
  try {
    const buf = await aiImage.generate(prompt);
    const f = files.storeBuffer(buf);
    const meta = (await ff.isAvailable()) ? await ff.probe(require("path").join(files.DIRS.assets, f.storedName)) : null;
    const info = db.prepare("INSERT INTO mkt_assets (kind, mime, size_bytes, stored_name, original_name, width, height, source, prompt, created_by) VALUES ('image',?,?,?,?,?,?, 'ai', ?, ?)")
      .run(f.mime, f.size, f.storedName, "صورة مولّدة", meta && meta.width, meta && meta.height, prompt, req.user.id);
    res.json(assetView(db.prepare("SELECT * FROM mkt_assets WHERE id = ?").get(info.lastInsertRowid)));
  } catch (e) { fail(res, e, next); }
});

// Archived assets stay on disk: designs and earlier videos may still use them.
router.post("/assets/:id/archive", (req, res) => {
  const a = db.prepare("SELECT id FROM mkt_assets WHERE id = ?").get(req.params.id);
  if (!a) return res.status(404).json(NOT_FOUND);
  db.prepare("UPDATE mkt_assets SET archived_at = ? WHERE id = ?").run(nowInstant(), a.id);
  res.json({ ok: true });
});

// ---------- reels (M2) ----------
function renderView(r) {
  return { id: r.id, designId: r.design_id, status: r.status, error: r.status === "failed" ? "تعذّر إنشاء الفيديو" : null, durationSec: r.duration_sec, sizeBytes: r.size_bytes,
    url: r.status === "done" ? files.urlFor("render", r.id) : null, createdAt: r.created_at, finishedAt: r.finished_at };
}

router.get("/designs/:id/renders", (req, res) => {
  const d = design(req, res); if (!d) return;
  res.json(db.prepare("SELECT * FROM mkt_renders WHERE design_id = ? ORDER BY id DESC LIMIT 20").all(d.id).map(renderView));
});

// 1) create the job (spec frozen from the design) → the browser uploads the layers it lists
router.post("/designs/:id/renders", async (req, res) => {
  const d = design(req, res); if (!d) return;
  if (d.kind !== "reel") return res.status(400).json({ error: "الفيديو متاح لتصاميم الريلز فقط" });
  if (!(await ff.isAvailable())) return res.status(503).json({ error: "ffmpeg غير مثبت على الخادم" });
  const pending = db.prepare("SELECT COUNT(*) n FROM mkt_renders WHERE status IN ('queued','running')").get().n;
  if (pending >= 5) return res.status(429).json({ error: "يوجد عدد من الفيديوهات قيد الإنشاء — انتظر انتهاءها" });
  const spec = reel.specFromDesign(d);
  const info = db.prepare("INSERT INTO mkt_renders (design_id, status, spec_json, created_by) VALUES (?, 'pending', ?, ?)").run(d.id, JSON.stringify(spec), req.user.id);
  res.json({ id: info.lastInsertRowid, layers: reel.requiredLayers(spec), durationSec: reel.totalDuration(spec) });
});

function render(req, res) {
  const r = db.prepare("SELECT * FROM mkt_renders WHERE id = ?").get(req.params.id);
  if (!r) res.status(404).json(NOT_FOUND);
  return r;
}

// 2) PUT one PNG layer: /renders/:id/layers/:scene/:layer (layer = bg | text)
router.put("/renders/:id/layers/:scene/:layer", async (req, res, next) => {
  const r = render(req, res); if (!r) { req.resume(); return; }
  if (r.status !== "pending") { req.resume(); return res.status(400).json({ error: "بدأ إنشاء هذا الفيديو" }); }
  const spec = JSON.parse(r.spec_json);
  const scene = Number(req.params.scene); const layer = req.params.layer;
  if (!reel.requiredLayers(spec).some((l) => l.scene === scene && l.layer === layer)) { req.resume(); return res.status(400).json({ error: "طبقة غير متوقعة" }); }
  try { await files.storeLayer(req, reel.jobDir(r.id), reel.layerName(scene, layer)); res.json({ ok: true }); }
  catch (e) { fail(res, e, next); }
});

// 3) start: every layer must be there
router.post("/renders/:id/start", (req, res) => {
  const r = render(req, res); if (!r) return;
  if (r.status !== "pending") return res.json(renderView(r));
  const missing = reel.missingLayers(r.id, JSON.parse(r.spec_json));
  if (missing.length) return res.status(400).json({ error: "لم تُرفع كل طبقات المشاهد", missing });
  db.prepare("UPDATE mkt_renders SET status = 'queued' WHERE id = ?").run(r.id);
  reel.kick();
  res.json(renderView(db.prepare("SELECT * FROM mkt_renders WHERE id = ?").get(r.id)));
});

router.get("/renders/:id", (req, res) => { const r = render(req, res); if (r) res.json(renderView(r)); });

// Resume jobs that were queued or running when the server stopped.
reel.kick();

module.exports = router;
