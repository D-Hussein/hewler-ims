// Bulk curriculum import (LMS phase 3).
//
// Accepts a CSV (one row per lesson) or a JSON document, validates ALL of it before
// touching the database, then applies it in ONE transaction — either everything is
// written or nothing is. Preview runs the exact same code inside a transaction that is
// always rolled back, so what the preview reports is precisely what the import will do.
//
// Idempotency: every module and lesson carries a key (given in the file, or derived from
// its title). Re-importing the same file matches existing rows by key and updates drafts
// instead of creating duplicates. Published lessons and archived items are never changed
// by an import — they are reported as "skipped".
//
// Safety: imported items are drafts unless the user explicitly asks to publish, and
// imported lessons default to the "manual" release mode (locked until a teacher opens
// them) unless the file names a release mode — so uploading a whole curriculum never
// exposes a lesson to students by accident.

const { db } = require("../db/db");
const { nowInstant } = require("./clock");
const { parseCsv } = require("./csv");
const v = require("./lmsValidate");
const video = require("./video");

const LIMITS = { maxChars: 1_000_000, maxModules: 100, maxLessons: 1000, maxLinksPerLesson: 10, maxKey: 80 };

const CSV_COLUMNS = [
  "module_key", "module_title", "module_description",
  "lesson_key", "lesson_title", "lesson_description",
  "duration_minutes", "release_mode", "available_at", "tags",
  "link_title", "link_url", "video_url",
];

function deriveKey(prefix, title) {
  return prefix + ":" + String(title || "").trim().toLowerCase().replace(/\s+/g, " ").slice(0, LIMITS.maxKey);
}
function parseKey(raw, where, errors) {
  if (raw === undefined || raw === null || String(raw).trim() === "") return null;
  const k = String(raw).trim();
  if (k.length > LIMITS.maxKey || !/^[\p{L}\p{N}_.:-]+$/u.test(k)) {
    errors.push(`${where}: المفتاح "${k.slice(0, 40)}" غير صالح (حروف وأرقام و _ . : - فقط، حتى ${LIMITS.maxKey} حرفًا)`);
    return null;
  }
  return k;
}

// CSV → the same intermediate shape the JSON format uses.
function fromCsv(text, errors) {
  let rows;
  try { rows = parseCsv(text, { maxRows: LIMITS.maxLessons + 1 }); } catch (e) { errors.push(e.message); return null; }
  if (rows.length < 2) { errors.push("الملف لا يحتوي على أي درس (يجب أن يبدأ بسطر العناوين)"); return null; }
  const header = rows[0].map((h) => h.trim().toLowerCase());
  const missing = ["module_title", "lesson_title"].filter((c) => !header.includes(c));
  if (missing.length) { errors.push("أعمدة مطلوبة غير موجودة: " + missing.join("، ")); return null; }
  const unknown = header.filter((h) => h && !CSV_COLUMNS.includes(h));
  if (unknown.length) { errors.push("أعمدة غير معروفة: " + unknown.join("، ")); return null; }
  const col = (r, name) => { const i = header.indexOf(name); return i === -1 ? "" : (r[i] || "").trim(); };

  const modules = [];
  const seen = new Map(); // module identity → index
  let last = null;
  rows.slice(1).forEach((r, i) => {
    const line = i + 2;
    const mTitle = col(r, "module_title");
    const mKey = col(r, "module_key");
    const ident = mKey ? "k:" + mKey : "t:" + mTitle.toLowerCase();
    if (!mTitle && !mKey) { errors.push(`السطر ${line}: عنوان الوحدة مطلوب`); return; }
    if (!seen.has(ident)) {
      seen.set(ident, modules.length);
      modules.push({ key: mKey, title: mTitle, description: col(r, "module_description"), lessons: [], line });
    } else if (last !== ident) {
      errors.push(`السطر ${line}: دروس الوحدة "${mTitle || mKey}" يجب أن تكون في أسطر متتالية`);
    }
    last = ident;
    const mod = modules[seen.get(ident)];
    const lesson = {
      key: col(r, "lesson_key"), title: col(r, "lesson_title"), description: col(r, "lesson_description"),
      durationMinutes: col(r, "duration_minutes"), releaseMode: col(r, "release_mode"),
      availableAt: col(r, "available_at"), tags: col(r, "tags"), videoUrl: col(r, "video_url"), links: [], line,
    };
    const lt = col(r, "link_title"); const lu = col(r, "link_url");
    if (lt || lu) lesson.links.push({ title: lt || lu, url: lu });
    mod.lessons.push(lesson);
  });
  return { modules };
}

function fromJson(text, errors) {
  let doc;
  try { doc = JSON.parse(text); } catch (e) { errors.push("ملف JSON غير صالح"); return null; }
  if (!doc || !Array.isArray(doc.modules)) { errors.push('ملف JSON يجب أن يحتوي على "modules" كقائمة'); return null; }
  return doc;
}

// Validates and normalises the intermediate document. Pushes every problem found (not
// just the first) so the user can fix the whole file in one go.
function normalise(doc, errors) {
  const out = [];
  if (doc.modules.length === 0) errors.push("لا توجد وحدات في الملف");
  if (doc.modules.length > LIMITS.maxModules) { errors.push(`عدد الوحدات يتجاوز ${LIMITS.maxModules}`); return out; }
  const total = doc.modules.reduce((s, m) => s + (Array.isArray(m && m.lessons) ? m.lessons.length : 0), 0);
  if (total > LIMITS.maxLessons) { errors.push(`عدد الدروس يتجاوز ${LIMITS.maxLessons}`); return out; }
  const moduleKeys = new Set();
  doc.modules.forEach((m, mi) => {
    const where = m && m.line ? `السطر ${m.line}` : `الوحدة ${mi + 1}`;
    if (!m || typeof m !== "object") { errors.push(`${where}: بيانات غير صالحة`); return; }
    const title = v.text(m.title, { field: "عنوان الوحدة", max: v.LIMITS.title, required: true });
    const desc = v.text(m.description || null, { field: "وصف الوحدة", max: v.LIMITS.description });
    [title, desc].forEach((r) => { if (!r.ok) errors.push(`${where}: ${r.error}`); });
    const key = parseKey(m.key, where, errors) || (title.ok ? deriveKey("t", title.value) : null);
    if (key && moduleKeys.has(key)) errors.push(`${where}: الوحدة مكررة في الملف (${key})`);
    if (key) moduleKeys.add(key);
    const lessons = [];
    const lessonKeys = new Set();
    (Array.isArray(m.lessons) ? m.lessons : []).forEach((l, li) => {
      const lw = l && l.line ? `السطر ${l.line}` : `${where}، الدرس ${li + 1}`;
      if (!l || typeof l !== "object") { errors.push(`${lw}: بيانات غير صالحة`); return; }
      // A file has no browser timezone to fall back on: dates must say which zone they mean.
      if (l.availableAt && !/(Z|[+-]\d{2}:\d{2})$/.test(String(l.availableAt).trim())) {
        errors.push(`${lw}: موعد الإتاحة يجب أن يتضمن المنطقة الزمنية، مثل 2027-01-15T18:00:00+03:00`);
        return;
      }
      const p = v.parseLesson({
        title: l.title, description: l.description || null,
        durationMinutes: l.durationMinutes === "" ? null : l.durationMinutes,
        tags: l.tags || null, releaseMode: l.releaseMode || "manual", availableAt: l.availableAt || null,
      }, null);
      if (!p.ok) { errors.push(`${lw}: ${p.error}`); return; }
      const lk = parseKey(l.key, lw, errors) || deriveKey("t", p.values.title);
      if (lessonKeys.has(lk)) errors.push(`${lw}: الدرس مكرر داخل الوحدة نفسها (${lk})`);
      lessonKeys.add(lk);
      const links = [];
      const rawLinks = Array.isArray(l.links) ? l.links : [];
      if (rawLinks.length > LIMITS.maxLinksPerLesson) errors.push(`${lw}: عدد الروابط يتجاوز ${LIMITS.maxLinksPerLesson}`);
      rawLinks.slice(0, LIMITS.maxLinksPerLesson).forEach((ln) => {
        const t = v.text(ln && ln.title, { field: "عنوان الرابط", max: v.LIMITS.title, required: true });
        const u = v.webUrl(ln && ln.url, "الرابط");
        if (!t.ok) errors.push(`${lw}: ${t.error}`);
        if (!u.ok) errors.push(`${lw}: ${u.error}`);
        if (t.ok && u.ok) links.push({ title: t.value, url: u.value });
      });
      // Only link providers can be imported (an upload needs the browser). The provider is
      // recognised from the link itself.
      let vid = null;
      if (l.videoUrl) {
        for (const id of ["youtube", "vimeo"]) {
          const r = video.get(id).parseReference(l.videoUrl);
          if (r.ok) { vid = { provider: id, externalId: r.externalId }; break; }
        }
        if (!vid) errors.push(`${lw}: رابط الفيديو غير مدعوم (YouTube أو Vimeo فقط)`);
      }
      lessons.push({ key: lk, ...p.values, links, video: vid });
    });
    if (title.ok && desc.ok) out.push({ key, title: title.value, description: desc.value, lessons });
  });
  return out;
}

function parse(format, content) {
  const errors = [];
  if (typeof content !== "string" || !content.trim()) return { errors: ["الملف فارغ"] };
  if (content.length > LIMITS.maxChars) return { errors: ["حجم الملف يتجاوز 1 ميغابايت"] };
  const doc = format === "json" ? fromJson(content, errors) : format === "csv" ? fromCsv(content, errors) : (errors.push("صيغة الملف يجب أن تكون csv أو json"), null);
  if (!doc) return { errors };
  const modules = normalise(doc, errors);
  return errors.length ? { errors: errors.slice(0, 100) } : { modules };
}

const ROLLBACK = Symbol("rollback");

// Applies (or, with dryRun, simulates) the import. Returns the report.
function run(courseId, modules, { publish, userId, dryRun }) {
  const status = publish ? "published" : "draft";
  const report = {
    modules: { created: 0, updated: 0, skipped: 0 },
    lessons: { created: 0, updated: 0, skipped: 0 },
    links: { created: 0, skipped: 0 },
    videos: { linked: 0, unchanged: 0 },
    items: [],
  };
  const now = nowInstant();
  const q = {
    findModule: db.prepare("SELECT * FROM course_modules WHERE course_id = ? AND import_key = ?"),
    nextModulePos: db.prepare("SELECT COALESCE(MAX(position), 0) + 1 as n FROM course_modules WHERE course_id = ?"),
    insertModule: db.prepare("INSERT INTO course_modules (course_id, title, description, position, status, import_key) VALUES (?,?,?,?,?,?)"),
    updateModule: db.prepare("UPDATE course_modules SET title = ?, description = ?, updated_at = ? WHERE id = ?"),
    findLesson: db.prepare("SELECT * FROM lessons WHERE module_id = ? AND import_key = ?"),
    nextLessonPos: db.prepare("SELECT COALESCE(MAX(position), 0) + 1 as n FROM lessons WHERE module_id = ?"),
    insertLesson: db.prepare(
      `INSERT INTO lessons (module_id, title, description, position, duration_minutes, status, release_mode,
                            manually_unlocked, available_at, tags, import_key, created_by)
       VALUES (?,?,?,?,?,?,?,0,?,?,?,?)`
    ),
    updateLesson: db.prepare(
      `UPDATE lessons SET title=?, description=?, duration_minutes=?, release_mode=?, available_at=?, tags=?, updated_at=? WHERE id=?`
    ),
    findLink: db.prepare("SELECT id FROM lesson_attachments WHERE lesson_id = ? AND kind = 'link' AND url = ? AND archived_at IS NULL"),
    insertLink: db.prepare("INSERT INTO lesson_attachments (lesson_id, kind, title, url, created_by) VALUES (?, 'link', ?, ?, ?)"),
    currentVideo: db.prepare("SELECT a.* FROM lessons l JOIN video_assets a ON a.id = l.video_asset_id WHERE l.id = ?"),
    insertVideo: db.prepare("INSERT INTO video_assets (course_id, provider, external_id, status, title, created_by) VALUES (?,?,?, 'ready', ?, ?)"),
    setVideo: db.prepare("UPDATE lessons SET video_asset_id = ? WHERE id = ?"),
  };

  const apply = db.transaction(() => {
    for (const m of modules) {
      let mod = q.findModule.get(courseId, m.key);
      if (mod && mod.archived_at) {
        report.modules.skipped++;
        report.items.push({ type: "module", key: m.key, title: m.title, action: "skipped", reason: "الوحدة مؤرشفة" });
        continue;
      }
      if (mod) {
        q.updateModule.run(m.title, m.description, now, mod.id);
        report.modules.updated++;
        report.items.push({ type: "module", key: m.key, title: m.title, action: "updated" });
      } else {
        const info = q.insertModule.run(courseId, m.title, m.description, q.nextModulePos.get(courseId).n, status, m.key);
        mod = { id: info.lastInsertRowid };
        report.modules.created++;
        report.items.push({ type: "module", key: m.key, title: m.title, action: "created" });
      }
      for (const l of m.lessons) {
        let les = q.findLesson.get(mod.id, l.key);
        if (les && (les.archived_at || les.status === "published")) {
          report.lessons.skipped++;
          report.items.push({ type: "lesson", key: l.key, title: l.title, action: "skipped", reason: les.archived_at ? "الدرس مؤرشف" : "الدرس منشور ولا يُعدَّل بالاستيراد" });
          continue;
        }
        if (les) {
          q.updateLesson.run(l.title, l.description, l.durationMinutes, l.releaseMode, l.availableAt, l.tags, now, les.id);
          report.lessons.updated++;
          report.items.push({ type: "lesson", key: l.key, title: l.title, action: "updated" });
        } else {
          const info = q.insertLesson.run(mod.id, l.title, l.description, q.nextLessonPos.get(mod.id).n, l.durationMinutes, status,
            l.releaseMode, l.availableAt, l.tags, l.key, userId);
          les = { id: info.lastInsertRowid };
          report.lessons.created++;
          report.items.push({ type: "lesson", key: l.key, title: l.title, action: "created" });
        }
        if (l.video) {
          const cur = q.currentVideo.get(les.id);
          if (cur && cur.provider === l.video.provider && cur.external_id === l.video.externalId) report.videos.unchanged++;
          else {
            const vi = q.insertVideo.run(courseId, l.video.provider, l.video.externalId, l.title, userId);
            q.setVideo.run(vi.lastInsertRowid, les.id);
            report.videos.linked++;
          }
        }
        for (const ln of l.links) {
          if (q.findLink.get(les.id, ln.url)) { report.links.skipped++; continue; }
          q.insertLink.run(les.id, ln.title, ln.url, userId);
          report.links.created++;
        }
      }
    }
    if (dryRun) throw ROLLBACK;
  });

  try { apply(); } catch (e) { if (e !== ROLLBACK) throw e; }
  return report;
}

module.exports = { LIMITS, CSV_COLUMNS, parse, run };
