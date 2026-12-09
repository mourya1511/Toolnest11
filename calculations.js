function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function salaryForMonth(monthlySalary, year, month, workingHours) {
  const calendarDays = daysInMonth(year, month);
  const dailySalary = Number(monthlySalary) / calendarDays;
  const hourlySalary = dailySalary / Number(workingHours);
  return { calendarDays, dailySalary, hourlySalary };
}

function otEarnings(hourlySalary, otHours, multiplier = 1) {
  return hourlySalary * Number(otHours) * Number(multiplier);
}

function roundCurrency(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

module.exports = { daysInMonth, salaryForMonth, otEarnings, roundCurrency };
