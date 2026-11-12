// GET /api/marketing/files/:type/:id?e=&s= — marketing assets, thumbnails and rendered
// videos for <img>/<video> tags (no Authorization header); the signed, expiring query
// string is the permission. Supports Range requests (video seeking) via sendFile.
const express = require("express");
const fs = require("fs");
const path = require("path");
const { db } = require("../db/db");
const files = require("../utils/mktFiles");
const ff = require("../utils/ffmpeg");

const router = express.Router();
const HEADERS = { "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox", "Cache-Control": "private, max-age=86400" };

router.get("/:type/:id", async (req, res) => {
  const { type } = req.params; const id = Number(req.params.id);
  if (!["asset", "thumb", "render"].includes(type) || !files.verify(type, id, req.query.e, req.query.s)) return res.status(403).json({ error: "رابط الملف غير صالح أو منتهي" });
  if (type === "render") {
    const r = db.prepare("SELECT * FROM mkt_renders WHERE id = ? AND status = 'done'").get(id);
    const p = r && files.renderPath(r.stored_name);
    if (!p || !fs.existsSync(p)) return res.status(404).end();
    const opts = { headers: { ...HEADERS, "Content-Type": "video/mp4" } };
    if (req.query.download === "1") opts.headers["Content-Disposition"] = `attachment; filename="hewler-reel-${id}.mp4"`;
    return res.sendFile(p, opts);
  }
  const a = db.prepare("SELECT * FROM mkt_assets WHERE id = ?").get(id);
  const p = a && files.assetPath(a);
  if (!p || !fs.existsSync(p)) return res.status(404).end();
  if (type === "asset") return res.sendFile(p, { headers: { ...HEADERS, "Content-Type": a.mime } });
  // thumbnail of a video: made on first request, kept next to the file
  if (a.kind !== "video") return res.sendFile(p, { headers: { ...HEADERS, "Content-Type": a.mime } });
  const thumb = p.replace(/\.[a-z0-9]+$/, ".thumb.jpg");
  if (!fs.existsSync(thumb)) {
    try { await ff.run(["-ss", String(Math.min(1, (a.duration_sec || 0) / 2)), "-i", p, "-frames:v", "1", "-vf", "scale=360:-2", thumb], { timeoutMs: 30000 }); }
    catch (e) { return res.status(404).end(); }
  }
  res.sendFile(path.resolve(thumb), { headers: { ...HEADERS, "Content-Type": "image/jpeg" } });
});

module.exports = router;
