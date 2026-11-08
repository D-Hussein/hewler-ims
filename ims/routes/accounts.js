const express = require("express");
const { db } = require("../db/db");
const { currentMonth } = require("../utils/clock");
const { isValidMonth } = require("../utils/validate");
const cats = require("../utils/expenseCategories");

const router = express.Router();

function sumTable(table, prefix) {
  if (prefix) {
    return db.prepare(`SELECT COALESCE(SUM(amount),0) as t FROM ${table} WHERE date LIKE ?`).get(prefix + "%").t;
  }
  return db.prepare(`SELECT COALESCE(SUM(amount),0) as t FROM ${table}`).get().t;
}

function buildPeriod(revenue, payroll, other) {
  const totalExpenses = payroll + other;
  return { revenue, payroll, otherExpenses: other, totalExpenses, profit: revenue - totalExpenses };
}

router.get("/summary", (req, res) => {
  const monthPrefix = currentMonth(); // TZ-01: institute-local month, not UTC

  const thisMonth = buildPeriod(
    sumTable("payments", monthPrefix),
    sumTable("teacher_payments", monthPrefix),
    sumTable("expenses", monthPrefix)
  );
  const allTime = buildPeriod(
    sumTable("payments", null),
    sumTable("teacher_payments", null),
    sumTable("expenses", null)
  );

  const expensesByCategory = db
    .prepare("SELECT category, COALESCE(SUM(amount),0) as total FROM expenses GROUP BY category ORDER BY total DESC")
    .all();

  const assets = db
    .prepare("SELECT COUNT(*) as count, COALESCE(SUM(purchase_cost),0) as cost, COALESCE(SUM(COALESCE(current_value, purchase_cost)),0) as value FROM assets WHERE status = 'active'")
    .get();

  res.json({ thisMonth, allTime, expensesByCategory, assets });
});

// Folder-style expense report for one item (or the top level when categoryId is empty):
//   children — its direct sub-items, each with the total of its WHOLE sub-tree;
//   direct   — expenses recorded on the item itself (not in a sub-item);
//   months   — month-by-month totals of the whole sub-tree (all time);
//   expenses — every expense in the sub-tree.
// period: month=YYYY-MM or year=YYYY narrows totals and the expense list (not `months`).
router.get("/expenses-report", (req, res) => {
  const { byId, roots } = cats.loadAll();
  const nodeId = req.query.categoryId ? Number(req.query.categoryId) : null;
  if (nodeId && !byId.has(nodeId)) return res.status(404).json({ error: "البند غير موجود" });
  let prefix = null;
  if (req.query.month) {
    if (!isValidMonth(req.query.month)) return res.status(400).json({ error: "صيغة الشهر غير صحيحة" });
    prefix = req.query.month;
  } else if (req.query.year) {
    if (!/^\d{4}$/.test(req.query.year)) return res.status(400).json({ error: "صيغة السنة غير صحيحة" });
    prefix = req.query.year;
  }
  const inPeriod = (e) => !prefix || e.date.startsWith(prefix);
  const all = db.prepare("SELECT id, category_id, category, amount, date, note FROM expenses ORDER BY date DESC, id DESC").all();
  const subtree = nodeId ? new Set(cats.subtreeIds(byId, nodeId)) : null;
  const inNode = (e) => (subtree ? subtree.has(e.category_id) : true);

  const totalOf = (ids) => {
    const set = new Set(ids);
    let total = 0; let count = 0;
    for (const e of all) if (set.has(e.category_id) && inPeriod(e)) { total += e.amount; count++; }
    return { total: Math.round(total * 100) / 100, count };
  };
  const childNodes = nodeId ? byId.get(nodeId).children : roots;
  const children = childNodes.map((c) => ({ id: c.id, name: c.name, subItems: c.children.length, ...totalOf(cats.subtreeIds(byId, c.id)) }))
    .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name, "ar"));
  const direct = nodeId ? totalOf([nodeId]) : { total: 0, count: 0 };
  // Expenses whose item no longer resolves (should not happen) stay visible at the top level.
  const orphan = nodeId ? null : all.filter((e) => !e.category_id || !byId.has(e.category_id));
  if (orphan && orphan.some(inPeriod)) {
    const o = orphan.filter(inPeriod);
    children.push({ id: null, name: "بدون بند", subItems: 0, total: Math.round(o.reduce((s, e) => s + e.amount, 0) * 100) / 100, count: o.length });
  }

  const monthMap = new Map();
  for (const e of all) if (inNode(e)) monthMap.set(e.date.slice(0, 7), (monthMap.get(e.date.slice(0, 7)) || 0) + e.amount);
  const months = [...monthMap.entries()].sort((a, b) => b[0].localeCompare(a[0])).map(([month, total]) => ({ month, total: Math.round(total * 100) / 100 }));

  const expenses = all.filter((e) => inNode(e) && inPeriod(e)).map((e) => ({
    ...e, categoryPath: e.category_id && byId.has(e.category_id) ? cats.pathLabel(byId, e.category_id) : e.category,
  }));
  const total = Math.round(expenses.reduce((s, e) => s + e.amount, 0) * 100) / 100;
  const breadcrumb = [];
  for (let cur = nodeId ? byId.get(nodeId) : null; cur; cur = cur.parent_id ? byId.get(cur.parent_id) : null) {
    breadcrumb.unshift({ id: cur.id, name: cur.name });
  }
  res.json({ node: nodeId ? { id: nodeId, name: byId.get(nodeId).name, parentId: byId.get(nodeId).parent_id } : null, breadcrumb, period: prefix, total, count: expenses.length, direct, children, months, expenses });
});

module.exports = router;
