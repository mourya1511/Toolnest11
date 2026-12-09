const express = require("express");
const session = require("express-session");
const bcrypt = require("bcryptjs");
const Database = require("better-sqlite3");
const crypto = require("crypto");
const path = require("path");
const PDFDocument = require("pdfkit");
const { stringify } = require("csv-stringify");
const nodemailer = require("nodemailer");
const { daysInMonth, salaryForMonth, otEarnings, roundCurrency } = require("./calculations");

const app = express();
const port = process.env.PORT || 3000;
const db = new Database(process.env.DB_FILE || "toolnest.db");
db.pragma("foreign_keys = ON");
db.pragma("journal_mode = WAL");

db.exec(`
CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT,email TEXT UNIQUE NOT NULL,password_hash TEXT NOT NULL,created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS profiles (user_id INTEGER PRIMARY KEY,full_name TEXT,company_name TEXT,job_role TEXT,monthly_salary REAL NOT NULL DEFAULT 0,working_hours REAL NOT NULL DEFAULT 9,shift_start TEXT,shift_end TEXT,currency TEXT NOT NULL DEFAULT 'INR',timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',ot_multiplier REAL NOT NULL DEFAULT 1,paid_leave_allowance REAL NOT NULL DEFAULT 0,updated_at TEXT DEFAULT CURRENT_TIMESTAMP,FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS ot_sessions (id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER NOT NULL,status TEXT NOT NULL,started_at TEXT NOT NULL,paused_at TEXT,resumed_at TEXT,elapsed_seconds REAL NOT NULL DEFAULT 0,stopped_at TEXT,created_at TEXT DEFAULT CURRENT_TIMESTAMP,FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS ot_entries (id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER NOT NULL,date TEXT NOT NULL,start_time TEXT,end_time TEXT,duration_hours REAL NOT NULL,description TEXT,notes TEXT,source TEXT NOT NULL DEFAULT 'manual',created_at TEXT DEFAULT CURRENT_TIMESTAMP,FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS leave_categories (id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER NOT NULL,name TEXT NOT NULL,paid INTEGER NOT NULL DEFAULT 1,FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS leaves (id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER NOT NULL,start_date TEXT NOT NULL,end_date TEXT NOT NULL,category_id INTEGER,leave_type TEXT NOT NULL,paid INTEGER NOT NULL,day_type TEXT NOT NULL DEFAULT 'full',reason TEXT,notes TEXT,created_at TEXT DEFAULT CURRENT_TIMESTAMP,FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE,FOREIGN KEY(category_id) REFERENCES leave_categories(id) ON DELETE SET NULL);
CREATE INDEX IF NOT EXISTS idx_ot_entries_user_date ON ot_entries(user_id,date);
CREATE INDEX IF NOT EXISTS idx_leaves_user_dates ON leaves(user_id,start_date,end_date);
CREATE INDEX IF NOT EXISTS idx_ot_sessions_user_status ON ot_sessions(user_id,status);
`);

app.use(express.json({ limit: "1mb" }));
app.use((req, res, next) => {
  if (req.path.startsWith("/app") || req.path.startsWith("/api")) res.setHeader("X-Robots-Tag", "noindex, nofollow, noarchive");
  next();
});
app.use(session({
  name: "toolnest.sid",
  secret: process.env.SESSION_SECRET || crypto.randomBytes(32).toString("hex"),
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: "strict", secure: process.env.NODE_ENV === "production", maxAge: 30 * 24 * 60 * 60 * 1000 }
}));

function requireAuth(req, res, next) {
  if (!req.session.userId) return res.status(401).json({ error: "Please log in." });
  next();
}

function mailTransport() {
  if (!process.env.SMTP_HOST || !process.env.SMTP_USER || !process.env.SMTP_PASS) return null;
  return nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: String(process.env.SMTP_SECURE || "false").toLowerCase() === "true",
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
  });
}

async function sendAccountEmail(userId, subject, details) {
  if (!userId) return;
  const user = db.prepare("SELECT email FROM users WHERE id=?").get(userId);
  if (!user) return;
  const transport = mailTransport();
  if (!transport) {
    console.log(`Email not configured: ${subject} for ${user.email}`);
    return;
  }
  try {
    await transport.sendMail({
      from: process.env.SMTP_FROM || process.env.SMTP_USER,
      to: user.email,
      subject: `ToolNest: ${subject}`,
      text: `${details}\n\nTime: ${new Date().toISOString()}\n\nThis is an automated security notification.`
    });
  } catch (error) {
    console.error(`ToolNest email delivery failed for ${user.email}:`, error.message);
  }
}

function csrf(req, res, next) {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
  if (!req.headers["x-csrf-token"] || req.headers["x-csrf-token"] !== req.session.csrfToken) {
    return res.status(403).json({ error: "Invalid CSRF token." });
  }
  next();
}

app.use(csrf);
app.use("/app", express.static(path.join(__dirname, "app")));

app.get("/api/csrf", (req, res) => {
  if (!req.session.csrfToken) req.session.csrfToken = crypto.randomBytes(24).toString("hex");
  res.json({ csrfToken: req.session.csrfToken });
});

app.post("/api/auth/register", (req, res) => {
  const email = String(req.body.email || "").trim().toLowerCase();
  const password = String(req.body.password || "");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 10) return res.status(400).json({ error: "Enter a valid email and a password of at least 10 characters." });
  if (db.prepare("SELECT id FROM users WHERE email=?").get(email)) return res.status(409).json({ error: "An account with this email already exists." });
  const hash = bcrypt.hashSync(password, 12);
  const result = db.prepare("INSERT INTO users(email,password_hash) VALUES (?,?)").run(email, hash);
  db.prepare("INSERT INTO profiles(user_id) VALUES (?)").run(result.lastInsertRowid);
  req.session.regenerate((err) => {
    if (err) return res.status(500).json({ error: "Could not create session." });
    req.session.userId = result.lastInsertRowid;
    req.session.csrfToken = crypto.randomBytes(24).toString("hex");
    void sendAccountEmail(result.lastInsertRowid, "Account created", "A new ToolNest account was created and is ready to use.");
    res.status(201).json({ user: { id: result.lastInsertRowid, email }, csrfToken: req.session.csrfToken });
  });
});

app.post("/api/auth/login", (req, res) => {
  const email = String(req.body.email || "").trim().toLowerCase();
  const password = String(req.body.password || "");
  const user = db.prepare("SELECT * FROM users WHERE email=?").get(email);
  if (!user || !bcrypt.compareSync(password, user.password_hash)) return res.status(401).json({ error: "Invalid email or password." });
  req.session.regenerate((err) => {
    if (err) return res.status(500).json({ error: "Could not create session." });
    req.session.userId = user.id;
    req.session.csrfToken = crypto.randomBytes(24).toString("hex");
    void sendAccountEmail(user.id, "Successful login", "A successful login was completed for your ToolNest account.");
    res.json({ user: { id: user.id, email: user.email }, csrfToken: req.session.csrfToken });
  });
});

app.post("/api/auth/logout", requireAuth, (req, res) => {
  const userId = req.session.userId;
  void sendAccountEmail(userId, "Successful logout", "The ToolNest account was logged out successfully.");
  req.session.destroy(() => res.json({ ok: true }));
});
app.get("/api/auth/me", (req, res) => {
  if (!req.session.userId) return res.status(401).json({ error: "Not authenticated." });
  const user = db.prepare("SELECT id,email,created_at FROM users WHERE id=?").get(req.session.userId);
  res.json({ user });
});

app.get("/api/profile", requireAuth, (req, res) => {
  res.json({ profile: db.prepare("SELECT * FROM profiles WHERE user_id=?").get(req.session.userId) });
});

app.put("/api/profile", requireAuth, (req, res) => {
  const b = req.body;
  const monthlySalary = Number(b.monthly_salary);
  const workingHours = Number(b.working_hours);
  if (!Number.isFinite(monthlySalary) || monthlySalary < 0 || !Number.isFinite(workingHours) || workingHours <= 0) {
    return res.status(400).json({ error: "Salary and working hours must be valid positive values." });
  }
  const multiplier = Number(b.ot_multiplier ?? 1);
  if (!Number.isFinite(multiplier) || multiplier < 0) return res.status(400).json({ error: "OT multiplier must be zero or greater." });
  db.prepare(`UPDATE profiles SET full_name=?,company_name=?,job_role=?,monthly_salary=?,working_hours=?,shift_start=?,shift_end=?,currency=?,timezone=?,ot_multiplier=?,paid_leave_allowance=?,updated_at=CURRENT_TIMESTAMP WHERE user_id=?`)
    .run(String(b.full_name || "").slice(0,100), String(b.company_name || "").slice(0,150), String(b.job_role || "").slice(0,100), monthlySalary, workingHours, String(b.shift_start || ""), String(b.shift_end || ""), String(b.currency || "INR").slice(0,10), String(b.timezone || "Asia/Kolkata").slice(0,50), multiplier, Number(b.paid_leave_allowance || 0), req.session.userId);
  void sendAccountEmail(req.session.userId, "Profile and salary settings updated", `Updated settings: company ${String(b.company_name || "").slice(0,150) || "not set"}, monthly salary ${monthlySalary}, working hours ${workingHours}, OT multiplier ${multiplier}, paid leave allowance ${Number(b.paid_leave_allowance || 0)}, currency ${String(b.currency || "INR")}.`);
  res.json({ profile: db.prepare("SELECT * FROM profiles WHERE user_id=?").get(req.session.userId) });
});

app.post("/api/account/delete", requireAuth, (req, res) => {
  const password = String(req.body.password || "");
  const user = db.prepare("SELECT * FROM users WHERE id=?").get(req.session.userId);
  if (!bcrypt.compareSync(password, user.password_hash)) return res.status(401).json({ error: "Password confirmation required." });
  void sendAccountEmail(req.session.userId, "Account deletion completed", "Your ToolNest account and associated OT, leave, and profile records were permanently deleted.");
  db.prepare("DELETE FROM users WHERE id=?").run(req.session.userId);
  req.session.destroy(() => res.json({ ok: true }));
});

function activeSeconds(row, now = Date.now()) {
  let elapsed = Number(row.elapsed_seconds || 0);
  if (row.status === "running") elapsed += (now - new Date(row.started_at).getTime()) / 1000;
  return Math.max(0, elapsed);
}

app.post("/api/ot/start", requireAuth, (req, res) => {
  const existing = db.prepare("SELECT * FROM ot_sessions WHERE user_id=? AND status IN ('running','paused')").get(req.session.userId);
  if (existing) return res.status(409).json({ error: "A timer session is already active.", session: existing });
  const started = new Date().toISOString();
  const result = db.prepare("INSERT INTO ot_sessions(user_id,status,started_at) VALUES (?,?,?)").run(req.session.userId, "running", started);
  void sendAccountEmail(req.session.userId, "OT timer started", "A new overtime timer session was started.");
  res.status(201).json({ session: db.prepare("SELECT * FROM ot_sessions WHERE id=?").get(result.lastInsertRowid) });
});

app.post("/api/ot/pause", requireAuth, (req, res) => {
  const row = db.prepare("SELECT * FROM ot_sessions WHERE user_id=? AND status='running'").get(req.session.userId);
  if (!row) return res.status(404).json({ error: "No running OT session." });
  const elapsed = activeSeconds(row);
  db.prepare("UPDATE ot_sessions SET status='paused',elapsed_seconds=?,paused_at=?,resumed_at=NULL WHERE id=?").run(elapsed, new Date().toISOString(), row.id);
  void sendAccountEmail(req.session.userId, "OT timer paused", `The overtime timer was paused after ${roundCurrency(elapsed / 3600)} hours.`);
  res.json({ session: db.prepare("SELECT * FROM ot_sessions WHERE id=?").get(row.id) });
});

app.post("/api/ot/resume", requireAuth, (req, res) => {
  const row = db.prepare("SELECT * FROM ot_sessions WHERE user_id=? AND status='paused'").get(req.session.userId);
  if (!row) return res.status(404).json({ error: "No paused OT session." });
  db.prepare("UPDATE ot_sessions SET status='running',started_at=?,resumed_at=? WHERE id=?").run(new Date().toISOString(), new Date().toISOString(), row.id);
  void sendAccountEmail(req.session.userId, "OT timer resumed", "The paused overtime timer session was resumed.");
  res.json({ session: db.prepare("SELECT * FROM ot_sessions WHERE id=?").get(row.id) });
});

app.post("/api/ot/stop", requireAuth, (req, res) => {
  const row = db.prepare("SELECT * FROM ot_sessions WHERE user_id=? AND status IN ('running','paused')").get(req.session.userId);
  if (!row) return res.status(404).json({ error: "No active OT session." });
  const elapsed = activeSeconds(row);
  if (elapsed < 60) return res.status(400).json({ error: "Record at least one minute before stopping." });
  const stopped = new Date().toISOString();
  db.prepare("UPDATE ot_sessions SET status='stopped',elapsed_seconds=?,stopped_at=? WHERE id=?").run(elapsed, stopped, row.id);
  const date = stopped.slice(0,10);
  const duration = elapsed / 3600;
  db.prepare("INSERT INTO ot_entries(user_id,date,duration_hours,description,source) VALUES (?,?,?,?,?)").run(req.session.userId, date, duration, "Timer session", "timer");
  void sendAccountEmail(req.session.userId, "OT timer saved", `The overtime timer was stopped and ${roundCurrency(duration)} hours were saved for ${date}.`);
  res.json({ session: db.prepare("SELECT * FROM ot_sessions WHERE id=?").get(row.id), duration_hours: duration });
});

app.get("/api/ot/active", requireAuth, (req, res) => {
  const row = db.prepare("SELECT * FROM ot_sessions WHERE user_id=? AND status IN ('running','paused')").get(req.session.userId);
  res.json({ session: row ? { ...row, elapsed_seconds: activeSeconds(row) } : null });
});

app.get("/api/ot/entries", requireAuth, (req, res) => {
  res.json({ entries: db.prepare("SELECT * FROM ot_entries WHERE user_id=? ORDER BY date DESC,id DESC").all(req.session.userId) });
});

app.post("/api/ot/entries", requireAuth, (req, res) => {
  const b = req.body;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(b.date || "") ? b.date : "";
  let duration = Number(b.duration_hours);
  if (b.start_time && b.end_time) {
    const [sh, sm] = b.start_time.split(":").map(Number);
    const [eh, em] = b.end_time.split(":").map(Number);
    duration = (eh * 60 + em - sh * 60 - sm) / 60;
  }
  if (!date || !Number.isFinite(duration) || duration <= 0 || duration > 24) return res.status(400).json({ error: "Enter a valid date and positive OT duration." });
  const duplicate = db.prepare("SELECT id FROM ot_entries WHERE user_id=? AND date=? AND source='manual' AND start_time=? AND end_time=?").get(req.session.userId, date, b.start_time || null, b.end_time || null);
  if (duplicate) return res.status(409).json({ error: "This OT entry may already have been added." });
  const result = db.prepare("INSERT INTO ot_entries(user_id,date,start_time,end_time,duration_hours,description,notes,source) VALUES (?,?,?,?,?,?,?,?)")
    .run(req.session.userId, date, b.start_time || null, b.end_time || null, duration, String(b.description || "").slice(0,150), String(b.notes || "").slice(0,1000), "manual");
  void sendAccountEmail(req.session.userId, "Manual OT entry added", `An overtime entry of ${roundCurrency(duration)} hours was added for ${date}${b.description ? `: ${String(b.description).slice(0,150)}` : "."}`);
  res.status(201).json({ entry: db.prepare("SELECT * FROM ot_entries WHERE id=?").get(result.lastInsertRowid) });
});

app.put("/api/ot/entries/:id", requireAuth, (req, res) => {
  const entry = db.prepare("SELECT * FROM ot_entries WHERE id=? AND user_id=?").get(req.params.id, req.session.userId);
  if (!entry) return res.status(404).json({ error: "OT entry not found." });
  const b = req.body;
  const duration = Number(b.duration_hours);
  if (!duration || duration <= 0 || duration > 24) return res.status(400).json({ error: "Duration must be greater than zero and no more than 24 hours." });
  db.prepare("UPDATE ot_entries SET date=?,duration_hours=?,description=?,notes=? WHERE id=?").run(b.date, duration, String(b.description || "").slice(0,150), String(b.notes || "").slice(0,1000), entry.id);
  void sendAccountEmail(req.session.userId, "OT entry updated", `An overtime entry was updated to ${roundCurrency(duration)} hours for ${String(b.date || entry.date)}.`);
  res.json({ entry: db.prepare("SELECT * FROM ot_entries WHERE id=?").get(entry.id) });
});

app.delete("/api/ot/entries/:id", requireAuth, (req, res) => {
  const result = db.prepare("DELETE FROM ot_entries WHERE id=? AND user_id=?").run(req.params.id, req.session.userId);
  if (!result.changes) return res.status(404).json({ error: "OT entry not found." });
  void sendAccountEmail(req.session.userId, "OT entry deleted", "An overtime entry was deleted from the account.");
  res.json({ ok: true });
});

app.get("/api/leaves/categories", requireAuth, (req, res) => {
  let categories = db.prepare("SELECT * FROM leave_categories WHERE user_id=? ORDER BY name").all(req.session.userId);
  if (!categories.length) {
    const insert = db.prepare("INSERT INTO leave_categories(user_id,name,paid) VALUES (?,?,?)");
    [["Casual Leave",1],["Sick Leave",1],["Personal Leave",1],["Unpaid Leave",0],["Other",1]].forEach(x => insert.run(req.session.userId, x[0], x[1]));
    categories = db.prepare("SELECT * FROM leave_categories WHERE user_id=? ORDER BY name").all(req.session.userId);
  }
  res.json({ categories });
});

app.post("/api/leaves/categories", requireAuth, (req, res) => {
  if (!String(req.body.name || "").trim()) return res.status(400).json({ error: "Category name required." });
  const name = String(req.body.name).trim().slice(0,60);
  const result = db.prepare("INSERT INTO leave_categories(user_id,name,paid) VALUES (?,?,?)").run(req.session.userId, name, req.body.paid ? 1 : 0);
  void sendAccountEmail(req.session.userId, "Leave category added", `A leave category named "${name}" was added.`);
  res.status(201).json({ category: db.prepare("SELECT * FROM leave_categories WHERE id=?").get(result.lastInsertRowid) });
});

app.get("/api/leaves", requireAuth, (req, res) => {
  res.json({ leaves: db.prepare("SELECT l.*,c.name AS category_name FROM leaves l LEFT JOIN leave_categories c ON c.id=l.category_id WHERE l.user_id=? ORDER BY l.start_date DESC").all(req.session.userId) });
});

app.post("/api/leaves", requireAuth, (req, res) => {
  const b = req.body;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(b.start_date || "") || !/^\d{4}-\d{2}-\d{2}$/.test(b.end_date || "") || b.end_date < b.start_date) return res.status(400).json({ error: "Enter a valid leave date range." });
  const paid = b.paid ? 1 : 0;
  const dayType = b.day_type === "half" ? "half" : "full";
  const result = db.prepare("INSERT INTO leaves(user_id,start_date,end_date,category_id,leave_type,paid,day_type,reason,notes) VALUES (?,?,?,?,?,?,?,?,?)")
    .run(req.session.userId, b.start_date, b.end_date, b.category_id || null, String(b.leave_type || "Other").slice(0,60), paid, dayType, String(b.reason || "").slice(0,150), String(b.notes || "").slice(0,1000));
  void sendAccountEmail(req.session.userId, "Leave added", `Leave was added from ${b.start_date} to ${b.end_date}, ${paid ? "paid" : "unpaid"}, ${dayType === "half" ? "half day" : "full day"}.`);
  res.status(201).json({ leave: db.prepare("SELECT * FROM leaves WHERE id=?").get(result.lastInsertRowid) });
});

app.put("/api/leaves/:id", requireAuth, (req, res) => {
  const leave = db.prepare("SELECT * FROM leaves WHERE id=? AND user_id=?").get(req.params.id, req.session.userId);
  if (!leave) return res.status(404).json({ error: "Leave not found." });
  const b = req.body;
  db.prepare("UPDATE leaves SET start_date=?,end_date=?,category_id=?,leave_type=?,paid=?,day_type=?,reason=?,notes=? WHERE id=?")
    .run(b.start_date, b.end_date, b.category_id || null, String(b.leave_type || "Other"), b.paid ? 1 : 0, b.day_type === "half" ? "half" : "full", String(b.reason || ""), String(b.notes || ""), leave.id);
  void sendAccountEmail(req.session.userId, "Leave updated", `A leave record was updated for ${String(b.start_date)} to ${String(b.end_date)}, ${b.paid ? "paid" : "unpaid"}.`);
  res.json({ leave: db.prepare("SELECT * FROM leaves WHERE id=?").get(leave.id) });
});

app.delete("/api/leaves/:id", requireAuth, (req, res) => {
  const result = db.prepare("DELETE FROM leaves WHERE id=? AND user_id=?").run(req.params.id, req.session.userId);
  if (!result.changes) return res.status(404).json({ error: "Leave not found." });
  void sendAccountEmail(req.session.userId, "Leave deleted", "A leave record was deleted from the account.");
  res.json({ ok: true });
});

function leaveDaysInMonth(leaves, year, month) {
  const prefix = `${year}-${String(month).padStart(2,"0")}-`;
  let paid = 0, unpaid = 0;
  for (const leave of leaves) {
    const start = new Date(`${leave.start_date}T00:00:00Z`);
    const end = new Date(`${leave.end_date}T00:00:00Z`);
    const from = new Date(Date.UTC(year, month - 1, 1));
    const to = new Date(Date.UTC(year, month, 0));
    const overlapStart = start > from ? start : from;
    const overlapEnd = end < to ? end : to;
    if (overlapStart <= overlapEnd) {
      const count = Math.round((overlapEnd - overlapStart) / 86400000) + 1;
      const days = leave.day_type === "half" ? count * 0.5 : count;
      if (leave.paid) paid += days; else unpaid += days;
    }
  }
  return { paid, unpaid };
}

app.get("/api/summary", requireAuth, (req, res) => {
  const year = Number(req.query.year), month = Number(req.query.month);
  if (!year || month < 1 || month > 12) return res.status(400).json({ error: "Year and month are required." });
  const profile = db.prepare("SELECT * FROM profiles WHERE user_id=?").get(req.session.userId);
  const prefix = `${year}-${String(month).padStart(2,"0")}`;
  const otEntries = db.prepare("SELECT * FROM ot_entries WHERE user_id=? AND substr(date,1,7)=?").all(req.session.userId, prefix);
  const leaveRows = db.prepare("SELECT * FROM leaves WHERE user_id=? AND start_date<=? AND end_date>=?").all(req.session.userId, `${year}-${String(month).padStart(2,"0")}-${daysInMonth(year,month)}`, `${prefix}-01`);
  const amounts = salaryForMonth(profile.monthly_salary, year, month, profile.working_hours);
  const otHours = otEntries.reduce((sum, e) => sum + Number(e.duration_hours), 0);
  const otEarningsValue = otEarnings(amounts.hourlySalary, otHours, profile.ot_multiplier);
  const leaveDays = leaveDaysInMonth(leaveRows, year, month);
  const unpaidDeduction = amounts.dailySalary * leaveDays.unpaid;
  res.json({
    month: { year, month },
    calendar_days: amounts.calendarDays,
    monthly_salary: profile.monthly_salary,
    daily_salary: roundCurrency(amounts.dailySalary),
    hourly_salary: roundCurrency(amounts.hourlySalary),
    ot_hours: roundCurrency(otHours),
    ot_earnings: roundCurrency(otEarningsValue),
    paid_leave_days: leaveDays.paid,
    unpaid_leave_days: leaveDays.unpaid,
    unpaid_leave_deduction: roundCurrency(unpaidDeduction),
    estimated_total_salary: roundCurrency(profile.monthly_salary + otEarningsValue - unpaidDeduction),
    remaining_paid_leave: Math.max(0, Number(profile.paid_leave_allowance) - leaveDays.paid),
    currency: profile.currency,
    ot_entries: otEntries,
    leaves: leaveRows
  });
});

app.get("/api/export/csv", requireAuth, (req, res) => {
  const year = Number(req.query.year), month = Number(req.query.month);
  const otEntries = db.prepare("SELECT date,duration_hours,description,notes,source FROM ot_entries WHERE user_id=? AND substr(date,1,7)=?")
    .all(req.session.userId, `${year}-${String(month).padStart(2,"0")}`);
  const leaves = db.prepare("SELECT start_date,end_date,leave_type,paid,day_type,reason,notes FROM leaves WHERE user_id=? AND start_date<=? AND end_date>=?")
    .all(req.session.userId, `${year}-${String(month).padStart(2,"0")}-31`, `${year}-${String(month).padStart(2,"0")}-01`);
  res.setHeader("Content-Type","text/csv");
  res.setHeader("Content-Disposition","attachment; filename=\"toolnest-report.csv\"");
  const rows = [
    ["section","date","end_date","hours_or_days","status","description","notes","source"],
    ...otEntries.map(e => ["OT",e.date,"",e.duration_hours,"",e.description||"",e.notes||"",e.source]),
    ...leaves.map(l => ["Leave",l.start_date,l.end_date,"",l.paid?"Paid":"Unpaid",l.leave_type,l.reason||"",l.day_type])
  ];
  stringify(rows).pipe(res);
});

app.get("/api/export/pdf", requireAuth, (req, res) => {
  const year = Number(req.query.year), month = Number(req.query.month);
  const profile = db.prepare("SELECT * FROM profiles WHERE user_id=?").get(req.session.userId);
  const summaryUrl = `http://127.0.0.1:${port}/api/summary?year=${year}&month=${month}`;
  const otEntries = db.prepare("SELECT * FROM ot_entries WHERE user_id=? AND substr(date,1,7)=?").all(req.session.userId, `${year}-${String(month).padStart(2,"0")}`);
  const leaves = db.prepare("SELECT * FROM leaves WHERE user_id=? AND start_date<=? AND end_date>=?").all(req.session.userId, `${year}-${String(month).padStart(2,"0")}-${daysInMonth(year,month)}`, `${year}-${String(month).padStart(2,"0")}-01`);
  const amounts = salaryForMonth(profile.monthly_salary, year, month, profile.working_hours);
  const otHours = otEntries.reduce((s,e)=>s+Number(e.duration_hours),0);
  const otValue = otEarnings(amounts.hourlySalary, otHours, profile.ot_multiplier);
  const leaveDays = leaveDaysInMonth(leaves, year, month);
  const unpaidDeduction = amounts.dailySalary * leaveDays.unpaid;
  res.setHeader("Content-Type","application/pdf");
  res.setHeader("Content-Disposition","attachment; filename=\"toolnest-monthly-report.pdf\"");
  const doc = new PDFDocument({ margin: 50 });
  doc.pipe(res);
  doc.fontSize(20).text("ToolNest OT & Leave Manager");
  doc.moveDown().fontSize(12).text(`Company: ${profile.company_name || "-"}`);
  doc.text(`Report period: ${year}-${String(month).padStart(2,"0")}`);
  doc.moveDown().text(`Monthly base salary: ${profile.currency} ${roundCurrency(profile.monthly_salary).toFixed(2)}`);
  doc.text(`Calendar days: ${amounts.calendarDays}`);
  doc.text(`Daily salary: ${roundCurrency(amounts.dailySalary).toFixed(2)}`);
  doc.text(`Hourly salary: ${roundCurrency(amounts.hourlySalary).toFixed(2)}`);
  doc.text(`OT hours: ${roundCurrency(otHours).toFixed(2)}; OT earnings: ${roundCurrency(otValue).toFixed(2)}`);
  doc.text(`Paid leaves: ${leaveDays.paid}; Unpaid leaves: ${leaveDays.unpaid}`);
  doc.text(`Estimated unpaid deduction: ${roundCurrency(unpaidDeduction).toFixed(2)}`);
  doc.text(`Estimated total salary: ${roundCurrency(profile.monthly_salary + otValue - unpaidDeduction).toFixed(2)}`);
  doc.moveDown().fontSize(14).text("OT Entries");
  otEntries.forEach(e => doc.fontSize(10).text(`${e.date} - ${roundCurrency(e.duration_hours).toFixed(2)} hours - ${e.description || ""}`));
  doc.moveDown().fontSize(14).text("Leave Entries");
  leaves.forEach(l => doc.fontSize(10).text(`${l.start_date} to ${l.end_date} - ${l.leave_type} - ${l.paid ? "Paid" : "Unpaid"} - ${l.day_type}`));
  doc.moveDown().fontSize(8).text("Estimate only. Not an official payslip or verified payroll calculation.");
  doc.end();
});

app.get("/app", (req, res) => res.sendFile(path.join(__dirname,"app","index.html")));
app.use(express.static(__dirname, { index: "index.html", extensions: ["html"] }));

app.listen(port, () => console.log(`ToolNest running at http://localhost:${port}`));
