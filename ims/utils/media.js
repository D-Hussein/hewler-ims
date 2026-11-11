// Small media for study material: images (≤ 300 KB) and audio clips (≤ 1 MB).
//
// Images are compressed in the browser before upload (max 1280 px), so the cap is easy
// to stay under; audio is recorded or picked on the device. Files are streamed to
// DATA_DIR/media under a random name, checked by size and by their leading bytes, and
// never served inline as HTML.
//
// Serving: <img>/<audio> tags cannot send the Authorization header, so media is served
// through SIGNED, EXPIRING links handed out only inside API responses the user was
// already allowed to receive (a deck, a card, a question). A link stays valid until the
// end of the next UTC day, which keeps URLs stable for a day (cacheable offline) while a
// leaked link stops working on its own.

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { Transform, pipeline } = require("stream");
const { db, dataDir } = require("../db/db");

const MEDIA_DIR = path.join(dataDir, "media");
const LIMITS = { image: 300 * 1024, audio: 1024 * 1024 };
const STUDENT_QUOTA = 50 * 1024 * 1024;

const startsWith = (h, bytes, at = 0) => h.length >= at + bytes.length && bytes.every((b, i) => h[at + i] === b);
const ascii = (h, s, at = 0) => h.slice(at, at + s.length).toString("latin1") === s;

// Detect the real type from the first bytes. Returns { kind, mime, ext } or null.
function sniff(h) {
  if (startsWith(h, [0xff, 0xd8, 0xff])) return { kind: "image", mime: "image/jpeg", ext: ".jpg" };
  if (startsWith(h, [0x89, 0x50, 0x4e, 0x47])) return { kind: "image", mime: "image/png", ext: ".png" };
  if (ascii(h, "RIFF") && ascii(h, "WEBP", 8)) return { kind: "image", mime: "image/webp", ext: ".webp" };
  if (startsWith(h, [0x1a, 0x45, 0xdf, 0xa3])) return { kind: "audio", mime: "audio/webm", ext: ".webm" };
  if (ascii(h, "OggS")) return { kind: "audio", mime: "audio/ogg", ext: ".ogg" };
  if (ascii(h, "ftyp", 4)) return { kind: "audio", mime: "audio/mp4", ext: ".m4a" };
  if (ascii(h, "ID3") || (h[0] === 0xff && (h[1] & 0xe0) === 0xe0)) return { kind: "audio", mime: "audio/mpeg", ext: ".mp3" };
  if (ascii(h, "RIFF") && ascii(h, "WAVE", 8)) return { kind: "audio", mime: "audio/wav", ext: ".wav" };
  return null;
}

function httpError(status, message) { const e = new Error(message); e.status = status; return e; }

// Streams the request body to a temp file, then validates type and size.
function store(req, expectedKind) {
  return new Promise((resolve, reject) => {
    const limit = LIMITS[expectedKind];
    if (!limit) return reject(httpError(400, "نوع الملف غير مدعوم"));
    const declared = Number(req.headers["content-length"]);
    if (!Number.isFinite(declared) || declared <= 0) return reject(httpError(411, "الملف فارغ"));
    if (declared > limit) return reject(httpError(413, expectedKind === "image" ? "حجم الصورة يتجاوز 300 كيلوبايت" : "حجم الملف الصوتي يتجاوز 1 ميغابايت"));
    fs.mkdirSync(MEDIA_DIR, { recursive: true });
    const tmp = path.join(MEDIA_DIR, crypto.randomBytes(16).toString("hex") + ".part");
    const hash = crypto.createHash("sha256");
    let size = 0; let head = Buffer.alloc(0);
    const meter = new Transform({
      transform(chunk, enc, cb) {
        size += chunk.length;
        if (size > limit) return cb(httpError(413, "حجم الملف يتجاوز الحد المسموح"));
        if (head.length < 16) head = Buffer.concat([head, chunk.slice(0, 16 - head.length)]);
        hash.update(chunk); cb(null, chunk);
      },
    });
    pipeline(req, meter, fs.createWriteStream(tmp, { flags: "wx", mode: 0o600 }), (err) => {
      if (err) { fs.rm(tmp, { force: true }, () => {}); return reject(err.status ? err : httpError(400, "انقطع رفع الملف، حاول مرة أخرى")); }
      const type = sniff(head);
      if (!type || type.kind !== expectedKind) { fs.rm(tmp, { force: true }, () => {}); return reject(httpError(400, expectedKind === "image" ? "الملف ليس صورة مدعومة (JPEG أو PNG أو WebP)" : "الملف ليس تسجيلًا صوتيًا مدعومًا")); }
      const storedName = crypto.randomBytes(16).toString("hex") + type.ext;
      fs.renameSync(tmp, path.join(MEDIA_DIR, storedName));
      resolve({ ...type, size, sha256: hash.digest("hex"), storedName });
    });
  });
}

function usedByUser(userId) {
  return db.prepare("SELECT COALESCE(SUM(size_bytes),0) t FROM media_files WHERE owner_user_id = ? AND course_id IS NULL").get(userId).t;
}

// ---------- signed links ----------
let signingKey = null;
function key() {
  // Derived from the JWT secret (already resolved by middleware/auth) — a separate key, so
  // a media signature can never be mistaken for anything else.
  if (!signingKey) signingKey = crypto.createHmac("sha256", require("../middleware/auth").SECRET).update("media-links").digest();
  return signingKey;
}
function sign(id, exp) { return crypto.createHmac("sha256", key()).update(`${id}.${exp}`).digest("base64url").slice(0, 32); }

// Valid until the end of the next UTC day.
function urlFor(id) {
  if (!id) return null;
  const d = new Date(); d.setUTCHours(0, 0, 0, 0); d.setUTCDate(d.getUTCDate() + 2);
  const exp = Math.floor(d.getTime() / 1000);
  return `/api/media/${id}?e=${exp}&s=${sign(id, exp)}`;
}
function verify(id, exp, sig) {
  const e = Number(exp);
  if (!Number.isInteger(e) || e * 1000 < Date.now() || typeof sig !== "string") return false;
  const expect = Buffer.from(sign(Number(id), e));
  const got = Buffer.from(sig);
  return expect.length === got.length && crypto.timingSafeEqual(expect, got);
}

function send(res, row) {
  if (!/^[a-f0-9]{32}\.[a-z0-9]+$/.test(row.stored_name)) return res.status(404).end();
  const file = path.join(MEDIA_DIR, row.stored_name);
  if (!fs.existsSync(file)) return res.status(404).end();
  res.setHeader("Content-Type", row.mime);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
  res.setHeader("Cache-Control", "private, max-age=86400");
  fs.createReadStream(file).pipe(res);
}

module.exports = { MEDIA_DIR, LIMITS, STUDENT_QUOTA, sniff, store, usedByUser, urlFor, verify, send };
