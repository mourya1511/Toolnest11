const test = require("node:test");
const assert = require("node:assert/strict");
const { daysInMonth, salaryForMonth, otEarnings, roundCurrency } = require("../calculations");

test("31-day salary and OT calculation", () => {
  const result = salaryForMonth(30000, 2026, 1, 9);
  assert.equal(result.calendarDays, 31);
  assert.ok(Math.abs(result.dailySalary - 967.7419354838709) < 1e-8);
  assert.ok(Math.abs(result.hourlySalary - 107.5268817204301) < 1e-8);
  assert.equal(roundCurrency(otEarnings(result.hourlySalary, 2, 1)), 215.05);
});

test("30, 28, and 29 calendar days", () => {
  assert.equal(daysInMonth(2026, 4), 30);
  assert.equal(daysInMonth(2026, 2), 28);
  assert.equal(daysInMonth(2028, 2), 29);
});

test("unpaid leave and paid leave deductions", () => {
  const result = salaryForMonth(30000, 2026, 1, 9);
  assert.equal(roundCurrency(result.dailySalary * 2), 1935.48);
  assert.equal(roundCurrency(result.dailySalary * 0), 0);
  assert.equal(roundCurrency(result.dailySalary * 0.5), 483.87);
});
