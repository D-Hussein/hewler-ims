// Lesson attachment storage (PDFs and other teaching files).
//
// Files are streamed straight from the request to disk — never buffered whole in memory —
// under DATA_DIR/attachments with a random name, so a user-supplied filename never
// becomes part of a filesystem path. The type is checked twice: by extension (whitelist)
// and by the file's leading "magic" bytes, so a renamed executable is refused.
//
// Videos are NOT stored here: they go to an external video provider (see utils/video).
// Note: the in-app database backup does not include this folder — back it up too.

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { Transform, pipeline } = require("stream");
const { dataDir } = require("../db/db");

const ATTACHMENT_DIR = path.join(dataDir, "attachments");

function maxBytes() {
  const mb = Number(process.env.ATTACHMENT_MAX_MB);
  return (Number.isFinite(mb) && mb > 0 ? mb : 20) * 1024 * 1024;
}

const TYPES = {
  ".pdf": { mime: "application/pdf", magic: (h) => h.slice(0, 5).toString("latin1") === "%PDF-" },
  ".png": { mime: "image/png", magic: (h) => h.slice(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])) },
  ".jpg": { mime: "image/jpeg", magic: (h) => h.slice(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) },
  ".jpeg": { mime: "image/jpeg", magic: (h) => h.slice(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) },
  ".docx": { mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", magic: isZip },
  ".pptx": { mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation", magic: isZip },
  ".xlsx": { mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", magic: isZip },
  ".zip": { mime: "application/zip", magic: isZip },
  ".txt": { mime: "text/plain; charset=utf-8", magic: (h) => !h.includes(0) },
};
function isZip(h) {
  return h.slice(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
}

// Keeps a display name safe: no path separators, control characters or leading dots,
// bounded length. The stored file never uses this name.
function sanitizeFilename(raw) {
  let name = String(raw || "").normalize("NFC");
  name = name.split(/[\\/]/).pop();
  name = name.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, "").replace(/^\.+/, "").trim();
  if (name.length > 150) {
    const ext = path.extname(name).slice(0, 10);
    name = name.slice(0, 150 - ext.length) + ext;
  }
  return name;
}

function typeFor(filename) {
  const ext = path.extname(filename).toLowerCase();
  return TYPES[ext] ? { ext, ...TYPES[ext] } : null;
}

// Streams `req` to a new file. Resolves { storedName, size, sha256 } or rejects with an
// Error carrying .status (400/411/413) and an Arabic .message. Never leaves partial files.
function storeUpload(req, type) {
  return new Promise((resolve, reject) => {
    const limit = maxBytes();
    const declared = Number(req.headers["content-length"]);
    if (!Number.isFinite(declared) || declared <= 0) {
      return reject(httpError(411, "حجم الملف غير معروف أو الملف فارغ"));
    }
    if (declared > limit) {
      return reject(httpError(413, `حجم الملف يتجاوز الحد المسموح (${Math.round(limit / 1048576)} ميغابايت)`));
    }
    fs.mkdirSync(ATTACHMENT_DIR, { recursive: true });
    const storedName = crypto.randomBytes(16).toString("hex") + type.ext;
    const finalPath = path.join(ATTACHMENT_DIR, storedName);
    const tmpPath = finalPath + ".part";
    const hash = crypto.createHash("sha256");
    let size = 0;
    let head = Buffer.alloc(0);

    const meter = new Transform({
      transform(chunk, enc, cb) {
        size += chunk.length;
        if (size > limit) return cb(httpError(413, "حجم الملف يتجاوز الحد المسموح"));
        if (head.length < 16) head = Buffer.concat([head, chunk.slice(0, 16 - head.length)]);
        hash.update(chunk);
        cb(null, chunk);
      },
    });

    pipeline(req, meter, fs.createWriteStream(tmpPath, { flags: "wx", mode: 0o600 }), (err) => {
      if (err) {
        fs.rm(tmpPath, { force: true }, () => {});
        return reject(err.status ? err : httpError(400, "انقطع رفع الملف قبل اكتماله، حاول مرة أخرى"));
      }
      if (!type.magic(head)) {
        fs.rm(tmpPath, { force: true }, () => {});
        return reject(httpError(400, "محتوى الملف لا يطابق امتداده"));
      }
      fs.renameSync(tmpPath, finalPath);
      resolve({ storedName, size, sha256: hash.digest("hex") });
    });
  });
}

function removeStored(storedName) {
  if (!/^[a-f0-9]{32}\.[a-z]+$/.test(storedName || "")) return;
  fs.rm(path.join(ATTACHMENT_DIR, storedName), { force: true }, () => {});
}

// Streams a stored attachment to the client as a download (never rendered inline, so an
// uploaded file can never run as a page on this origin).
function sendAttachment(res, row) {
  if (!/^[a-f0-9]{32}\.[a-z]+$/.test(row.stored_name || "")) {
    return res.status(404).json({ error: "الملف غير موجود" });
  }
  const file = path.join(ATTACHMENT_DIR, row.stored_name);
  if (!fs.existsSync(file)) return res.status(404).json({ error: "الملف غير موجود على الخادم" });
  const name = row.original_name || "attachment" + path.extname(row.stored_name);
  res.setHeader("Content-Type", row.mime || "application/octet-stream");
  res.setHeader("Content-Disposition", `attachment; filename="download${path.extname(name)}"; filename*=UTF-8''${encodeURIComponent(name)}`);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "private, no-store");
  fs.createReadStream(file).pipe(res);
}

function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

module.exports = { ATTACHMENT_DIR, TYPES, maxBytes, sanitizeFilename, typeFor, storeUpload, removeStored, sendAttachment };
