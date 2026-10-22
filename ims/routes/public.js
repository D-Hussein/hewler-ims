const express = require("express");
const { db } = require("../db/db");

// Public, unauthenticated data for the welcome page.
//
// This router exposes exactly ONE number: how many students are registered (active and
// inactive; archived students are excluded because archiving is how a record is removed
// from the institute's working lists). No names, no ids, no financial or personal data,
// and nothing that varies by who is asking. It is intentionally the only route mounted
// without requireAuth apart from login/scan.
//
// The value is cached briefly so a public page cannot be used to hammer the database.

const router = express.Router();

const TTL_MS = 60 * 1000;
let cache = { at: 0, body: null };

router.get("/stats", (req, res) => {
  const now = Date.now();
  if (!cache.body || now - cache.at > TTL_MS) {
    const totalStudents = db
      .prepare("SELECT COUNT(*) AS c FROM students WHERE archived_at IS NULL")
      .get().c;
    cache = { at: now, body: { totalStudents } };
  }
  res.set("Cache-Control", "public, max-age=60");
  res.json(cache.body);
});

module.exports = router;
