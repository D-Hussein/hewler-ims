// Files of the marketing section: uploaded/AI assets and rendered videos, under
// DATA_DIR/marketing. Larger than study media (marketing photos and clips), so they get
// their own limits; images are checked by their bytes, video/audio by ffprobe.
// Served only through signed, expiring links (like utils/media.js).

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { Transform, pipeline } = require("stream");
const { dataDir } = require("../db/db");
const { sniff } = require("./media");
const ff = require("./ffmpeg");

const ROOT = path.join(dataDir, "marketing");
const DIRS = { assets: path.join(ROOT, "assets"), renders: path.join(ROOT, "renders"), jobs: path.join(ROOT, "jobs") };
const MB = 1024 * 1024;
const LIMITS = { image: 8 * MB, video: 150 * MB, audio: 15 * MB, layer: 4 * MB };
const MAX_MEDIA_SECONDS = 10 * 60;
const STORED = /^[a-f0-9]{32}\.[a-z0-9]+$/;

function httpError(status, message) { const e = new Error(message); e.status = status; return e; }
function ensureDirs() { for (const d of Object.values(DIRS)) fs.mkdirSync(d, { recursive: true }); }

// Streams a request body to a temp file in `dir`, enforcing `limit`. Returns { tmp, size, head }.
function receive(req, dir, limit, tooBig) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers["content-length"]);
    if (!Number.isFinite(declared) || declared <= 0) return reject(httpError(411, "الملف فارغ"));
    if (declared > limit) { req.resume(); return reject(httpError(413, tooBig)); }
    ensureDirs();
    const tmp = path.join(dir, crypto.randomBytes(16).toString("hex") + ".part");
    let size = 0; let head = Buffer.alloc(0);
    const meter = new Transform({
      transform(chunk, enc, cb) {
        size += chunk.length;
        if (size > limit) return cb(httpError(413, tooBig));
        if (head.length < 32) head = Buffer.concat([head, chunk.slice(0, 32 - head.length)]);
        cb(null, chunk);
      },
    });
    pipeline(req, meter, fs.createWriteStream(tmp, { flags: "wx", mode: 0o600 }), (err) => {
      if (err) { fs.rm(tmp, { force: true }, () => {}); return reject(err.status ? err : httpError(400, "انقطع رفع الملف، حاول مرة أخرى")); }
      resolve({ tmp, size, head });
    });
  });
}

const MB_LABEL = { image: "8", video: "150", audio: "15" };

// Stores an uploaded asset. Returns { kind, mime, size, storedName, width, height, duration }.
async function storeAsset(req, kind) {
  if (!LIMITS[kind] || kind === "layer") throw httpError(400, "نوع الملف غير مدعوم");
  const { tmp, size, head } = await receive(req, DIRS.assets, LIMITS[kind], `حجم الملف يتجاوز ${MB_LABEL[kind]} ميغابايت`);
  const fail = (status, msg) => { fs.rm(tmp, { force: true }, () => {}); throw httpError(status, msg); };
  if (kind === "image") {
    const t = sniff(head);
    if (!t || t.kind !== "image") fail(400, "الملف ليس صورة مدعومة (JPEG أو PNG أو WebP)");
    const meta = (await ff.isAvailable()) ? await ff.probe(tmp) : null;
    return finish(tmp, t.ext, { kind, mime: t.mime, size, width: meta && meta.width, height: meta && meta.height, duration: null });
  }
  if (!(await ff.isAvailable())) fail(503, "ffmpeg غير مثبت على الخادم — لا يمكن قبول ملفات الفيديو والصوت");
  const meta = await ff.probe(tmp);
  if (!meta) fail(400, kind === "video" ? "تعذّرت قراءة الفيديو — جرّب ملف MP4" : "تعذّرت قراءة الملف الصوتي — جرّب MP3");
  if (meta.duration > MAX_MEDIA_SECONDS) fail(400, "مدة الملف أطول من 10 دقائق");
  if (kind === "video") {
    if (!meta.hasVideo) fail(400, "الملف لا يحتوي على فيديو");
    const ext = /webm|matroska/.test(meta.format) ? ".webm" : ".mp4";
    return finish(tmp, ext, { kind, mime: ext === ".webm" ? "video/webm" : "video/mp4", size, width: meta.width, height: meta.height, duration: meta.duration });
  }
  if (!meta.hasAudio || meta.hasVideo) fail(400, "الملف ليس ملفًا صوتيًا");
  const t = sniff(head);
  const ext = t && t.kind === "audio" ? t.ext : ".m4a";
  return finish(tmp, ext, { kind, mime: t && t.kind === "audio" ? t.mime : "audio/mp4", size, width: null, height: null, duration: meta.duration });
}

function finish(tmp, ext, info) {
  const storedName = crypto.randomBytes(16).toString("hex") + ext;
  fs.renameSync(tmp, path.join(DIRS.assets, storedName));
  return { ...info, storedName };
}

// Writes a buffer (an AI image) as an asset.
function storeBuffer(buf) {
  const t = sniff(buf.slice(0, 32));
  if (!t || t.kind !== "image") throw httpError(502, "الصورة المولَّدة بصيغة غير مدعومة");
  ensureDirs();
  const storedName = crypto.randomBytes(16).toString("hex") + t.ext;
  fs.writeFileSync(path.join(DIRS.assets, storedName), buf, { mode: 0o600 });
  return { kind: "image", mime: t.mime, size: buf.length, storedName };
}

// A PNG layer for a reel render (rendered in the browser).
async function storeLayer(req, jobDir, name) {
  fs.mkdirSync(jobDir, { recursive: true });
  const { tmp, head } = await receive(req, jobDir, LIMITS.layer, "طبقة الصورة أكبر من 4 ميغابايت");
  const t = sniff(head);
  if (!t || t.mime !== "image/png") { fs.rm(tmp, { force: true }, () => {}); throw httpError(400, "الطبقة يجب أن تكون PNG"); }
  fs.renameSync(tmp, path.join(jobDir, name));
}

function assetPath(row) { return STORED.test(row.stored_name) ? path.join(DIRS.assets, row.stored_name) : null; }
function renderPath(name) { return name && STORED.test(name) ? path.join(DIRS.renders, name) : null; }

// ---------- signed links ----------
let key = null;
function signingKey() {
  if (!key) key = crypto.createHmac("sha256", require("../middleware/auth").SECRET).update("marketing-links").digest();
  return key;
}
const sign = (type, id, exp) => crypto.createHmac("sha256", signingKey()).update(`${type}.${id}.${exp}`).digest("base64url").slice(0, 32);
function urlFor(type, id) {
  if (!id) return null;
  const d = new Date(); d.setUTCHours(0, 0, 0, 0); d.setUTCDate(d.getUTCDate() + 2);
  const exp = Math.floor(d.getTime() / 1000);
  return `/api/marketing/files/${type}/${id}?e=${exp}&s=${sign(type, id, exp)}`;
}
function verify(type, id, exp, sig) {
  const e = Number(exp);
  if (!Number.isInteger(e) || e * 1000 < Date.now() || typeof sig !== "string") return false;
  const a = Buffer.from(sign(type, Number(id), e)); const b = Buffer.from(sig);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = { ROOT, DIRS, LIMITS, ensureDirs, storeAsset, storeBuffer, storeLayer, assetPath, renderPath, urlFor, verify, httpError };
