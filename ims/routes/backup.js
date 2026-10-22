const express = require("express");
const path = require("path");
const fs = require("fs");
const { db } = require("../db/db");
const { todayISO } = require("../utils/clock");

const router = express.Router();

router.get("/", (req, res) => {
  const dbPath = path.join(require("../db/db").dataDir, "institute.db");
  // The database runs in WAL mode, so very recent writes can sit in a separate
  // -wal file. Checkpoint first so the main .db file we're about to send is fully current.
  try { db.pragma("wal_checkpoint(TRUNCATE)"); } catch (e) { /* not fatal — file is still usable */ }

  if (!fs.existsSync(dbPath)) {
    return res.status(404).json({ error: "لم يتم العثور على ملف قاعدة البيانات" });
  }
  const stamp = todayISO();
  res.download(dbPath, `institute-backup-${stamp}.db`);
});

module.exports = router;
