const express = require("express");
const { db } = require("../db/db");
const { currentMonth } = require("../utils/clock");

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

  res.json({ thisMonth, allTime, expensesByCategory });
});

module.exports = router;
