// In-app notifications for the logged-in user — any role. A user only ever reads or
// marks their own rows (user_id comes from the JWT).
const express = require("express");
const { db } = require("../db/db");
const requireAuth = require("../middleware/auth");
const { nowInstant } = require("../utils/clock");

const router = express.Router();
router.use(requireAuth);

router.get("/", (req, res) => {
  const items = db.prepare("SELECT id, type, title, body, link, created_at, read_at FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 50").all(req.user.id);
  const unread = db.prepare("SELECT COUNT(*) c FROM notifications WHERE user_id = ? AND read_at IS NULL").get(req.user.id).c;
  res.json({ unread, items });
});

router.post("/read-all", (req, res) => {
  db.prepare("UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL").run(nowInstant(), req.user.id);
  res.json({ ok: true });
});

router.post("/:id/read", (req, res) => {
  const info = db.prepare("UPDATE notifications SET read_at = COALESCE(read_at, ?) WHERE id = ? AND user_id = ?").run(nowInstant(), req.params.id, req.user.id);
  if (!info.changes) return res.status(404).json({ error: "الإشعار غير موجود" });
  res.json({ ok: true });
});

module.exports = router;
