const express = require("express");
const { db } = require("../db/db");

const router = express.Router();

// Read-only. There is intentionally no endpoint that edits or deletes audit rows —
// an audit trail that can be rewritten from the application is not an audit trail.
router.get("/", (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 100, 500);
  const { action, entity } = req.query;
  const where = [];
  const params = [];
  if (action) { where.push("action = ?"); params.push(action); }
  if (entity) { where.push("entity = ?"); params.push(entity); }
  const sql =
    `SELECT id, at, username, role, action, entity, entity_id, summary FROM audit_log` +
    (where.length ? ` WHERE ${where.join(" AND ")}` : "") +
    ` ORDER BY id DESC LIMIT ?`;
  res.json(db.prepare(sql).all(...params, limit));
});

// Full detail (including the before/after snapshot) for one entry.
router.get("/:id", (req, res) => {
  const row = db.prepare("SELECT * FROM audit_log WHERE id = ?").get(req.params.id);
  if (!row) return res.status(404).json({ error: "السجل غير موجود" });
  res.json(row);
});

module.exports = router;
