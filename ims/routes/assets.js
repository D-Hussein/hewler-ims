// Fixed assets register (أصول المعهد): devices, furniture, equipment… admin/staff only.
// Assets are recorded at their purchase cost and, optionally, a current (estimated)
// value. They are NOT expenses: registering an asset never changes the profit figures —
// if it was paid from the institute's cash, record that payment as an expense as well.
const express = require("express");
const { db } = require("../db/db");
const audit = require("../utils/audit");
const { nowInstant } = require("../utils/clock");
const { isValidISODate } = require("../utils/validate");

const router = express.Router();
const STATUSES = ["active", "disposed"];

function text(raw, max) {
  if (raw === undefined || raw === null) return null;
  const v = String(raw).replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  return v ? v.slice(0, max) : null;
}

function parseAsset(b) {
  const name = text(b.name, 120);
  if (!name) return { error: "اسم الأصل مطلوب" };
  const quantity = b.quantity === undefined || b.quantity === "" ? 1 : Number(b.quantity);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 100000) return { error: "الكمية يجب أن تكون رقمًا صحيحًا موجبًا" };
  const cost = Number(b.purchaseCost);
  if (!Number.isFinite(cost) || cost < 0) return { error: "قيمة الشراء مطلوبة (رقم موجب أو صفر)" };
  let currentValue = null;
  if (b.currentValue !== undefined && b.currentValue !== null && b.currentValue !== "") {
    currentValue = Number(b.currentValue);
    if (!Number.isFinite(currentValue) || currentValue < 0) return { error: "القيمة الحالية يجب أن تكون رقمًا موجبًا أو صفرًا" };
  }
  const purchaseDate = b.purchaseDate || null;
  if (purchaseDate && !isValidISODate(purchaseDate)) return { error: "تاريخ الشراء غير صالح" };
  const status = b.status || "active";
  if (!STATUSES.includes(status)) return { error: "حالة الأصل غير صالحة" };
  const disposedAt = status === "disposed" ? b.disposedAt || null : null;
  if (disposedAt && !isValidISODate(disposedAt)) return { error: "تاريخ الاستبعاد غير صالح" };
  return {
    name, category: text(b.category, 60), quantity, purchaseDate, purchaseCost: cost, currentValue,
    location: text(b.location, 120), status, disposedAt, note: text(b.note, 500),
  };
}

router.get("/", (req, res) => {
  const rows = db.prepare("SELECT * FROM assets ORDER BY status = 'disposed', COALESCE(purchase_date, created_at) DESC, id DESC").all();
  const active = rows.filter((a) => a.status === "active");
  const sum = (list, f) => Math.round(list.reduce((s, a) => s + f(a), 0) * 100) / 100;
  const byCategory = {};
  for (const a of active) {
    const k = a.category || "بدون تصنيف";
    byCategory[k] = byCategory[k] || { category: k, count: 0, value: 0 };
    byCategory[k].count += a.quantity;
    byCategory[k].value += a.current_value ?? a.purchase_cost;
  }
  res.json({
    assets: rows,
    totals: {
      activeItems: active.length,
      activeUnits: active.reduce((s, a) => s + a.quantity, 0),
      purchaseCost: sum(active, (a) => a.purchase_cost),
      currentValue: sum(active, (a) => a.current_value ?? a.purchase_cost),
      disposedItems: rows.length - active.length,
    },
    byCategory: Object.values(byCategory).map((c) => ({ ...c, value: Math.round(c.value * 100) / 100 })).sort((a, b) => b.value - a.value),
  });
});

router.post("/", (req, res) => {
  const a = parseAsset(req.body || {});
  if (a.error) return res.status(400).json({ error: a.error });
  const info = db
    .prepare(
      `INSERT INTO assets (name, category, quantity, purchase_date, purchase_cost, current_value, location, status, disposed_at, note)
       VALUES (?,?,?,?,?,?,?,?,?,?)`
    )
    .run(a.name, a.category, a.quantity, a.purchaseDate, a.purchaseCost, a.currentValue, a.location, a.status, a.disposedAt, a.note);
  audit.record(req, { action: audit.ACTIONS.ASSET_CREATE, entity: "asset", entityId: info.lastInsertRowid, summary: `إضافة أصل: ${a.name} (${a.purchaseCost})`, after: a });
  res.json({ id: info.lastInsertRowid });
});

router.put("/:id", (req, res) => {
  const existing = db.prepare("SELECT * FROM assets WHERE id = ?").get(req.params.id);
  if (!existing) return res.status(404).json({ error: "الأصل غير موجود" });
  const a = parseAsset(req.body || {});
  if (a.error) return res.status(400).json({ error: a.error });
  db.prepare(
    `UPDATE assets SET name=?, category=?, quantity=?, purchase_date=?, purchase_cost=?, current_value=?, location=?, status=?, disposed_at=?, note=?, updated_at=? WHERE id=?`
  ).run(a.name, a.category, a.quantity, a.purchaseDate, a.purchaseCost, a.currentValue, a.location, a.status, a.disposedAt, a.note, nowInstant(), existing.id);
  audit.record(req, { action: audit.ACTIONS.ASSET_EDIT, entity: "asset", entityId: existing.id, summary: `تعديل أصل: ${existing.name}`, before: existing, after: a });
  res.json({ ok: true });
});

// For entries made by mistake. A sold, broken or donated asset should be marked
// "disposed" instead, which keeps it in the register's history.
router.delete("/:id", (req, res) => {
  const existing = db.prepare("SELECT * FROM assets WHERE id = ?").get(req.params.id);
  if (!existing) return res.status(404).json({ error: "الأصل غير موجود" });
  db.prepare("DELETE FROM assets WHERE id = ?").run(existing.id);
  audit.record(req, { action: audit.ACTIONS.ASSET_DELETE, entity: "asset", entityId: existing.id, summary: `حذف أصل: ${existing.name}`, before: existing });
  res.json({ ok: true });
});

module.exports = router;
