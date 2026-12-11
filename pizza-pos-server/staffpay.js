// Step 247: staff attendance (clock in / out with the staff member's own PIN), advances, and the month's salary.
//   Clock in / out: on any logged-in shop screen (Attendance page), the staff member taps his name and types HIS PIN.
//   Manager: fixes forgotten clock-outs, sets each person's salary (per month, or per day worked), gives advances
//   (from the cash drawer = a Cash out "Salary", or from outside = an expense), and pays the month: due = salary - advances.
//   Money is counted once: an advance is already an expense; the month's payment is only what is left.
const db = require("./db");

db.exec(`
CREATE TABLE IF NOT EXISTS attendance (
  id INTEGER PRIMARY KEY AUTOINCREMENT, staff_id INTEGER NOT NULL, staff_name TEXT NOT NULL, date TEXT NOT NULL,
  in_at TEXT NOT NULL, out_at TEXT, note TEXT, edited_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_att_staff ON attendance(staff_id, date);
CREATE TABLE IF NOT EXISTS staff_pay (
  staff_id INTEGER PRIMARY KEY, type TEXT NOT NULL DEFAULT 'month', amount REAL NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS advances (
  id INTEGER PRIMARY KEY AUTOINCREMENT, staff_id INTEGER NOT NULL, staff_name TEXT NOT NULL, date TEXT NOT NULL, at TEXT NOT NULL,
  amount REAL NOT NULL, from_drawer INTEGER NOT NULL DEFAULT 0, method TEXT, note TEXT, given_by TEXT, move_id INTEGER, expense_id INTEGER
);
CREATE TABLE IF NOT EXISTS salary_payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT, staff_id INTEGER NOT NULL, staff_name TEXT NOT NULL, month TEXT NOT NULL, date TEXT NOT NULL, at TEXT NOT NULL,
  amount REAL NOT NULL, from_drawer INTEGER NOT NULL DEFAULT 0, method TEXT, note TEXT, paid_by TEXT, move_id INTEGER, expense_id INTEGER
);
`);
// Step 248: leave and days off
for (const [col, def] of [["off_days", "TEXT NOT NULL DEFAULT '[]'"], ["paid_leaves", "INTEGER NOT NULL DEFAULT 0"], ["deduct", "INTEGER NOT NULL DEFAULT 1"], ["extra_pay", "INTEGER NOT NULL DEFAULT 1"]]) {
  try { db.exec(`ALTER TABLE staff_pay ADD COLUMN ${col} ${def}`); } catch {}
}
db.exec(`
CREATE TABLE IF NOT EXISTS leaves (
  id INTEGER PRIMARY KEY AUTOINCREMENT, staff_id INTEGER NOT NULL, date TEXT NOT NULL, kind TEXT NOT NULL, note TEXT, by TEXT, at TEXT NOT NULL,
  UNIQUE (staff_id, date)
);
CREATE TABLE IF NOT EXISTS holidays (date TEXT PRIMARY KEY, name TEXT NOT NULL, by TEXT);
`);

const money = (n) => Math.round(Number(n) * 100) / 100;
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const pad2 = (n) => String(n).padStart(2, "0");
const parseOff = (s) => { try { const a = JSON.parse(s || "[]"); return Array.isArray(a) ? a.filter((x) => Number.isInteger(x) && x >= 0 && x <= 6) : []; } catch { return []; } };
const METHODS = { bank: "Bank", easypaisa: "Easypaisa/JazzCash", owner: "Owner's pocket", other: "Other" };
const minutesOf = (a, b) => Math.max(0, Math.round((Date.parse(b) - Date.parse(a)) / 6e4));
const LONG_SHIFT_MIN = 16 * 60;   // a shift still open after 16 hours: someone forgot to clock out

module.exports = function mount(app, { auth, R, today, nowIso }) {
  const { HttpError } = auth;
  const wrap = (fn) => (req, res) => {
    try { fn(req, res); }
    catch (e) { res.status(e.status || 500).json({ error: e.status ? e.message : "Server error" }); if (!e.status) console.error(e); }
  };
  const staffRow = (id) => db.prepare("SELECT id, name, role, active FROM staff WHERE id = ?").get(Number(id));
  const openShift = (id) => db.prepare("SELECT * FROM attendance WHERE staff_id = ? AND out_at IS NULL ORDER BY id DESC LIMIT 1").get(id);
  const validMonth = (m) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(m || ""));
  const validDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || "")) && !isNaN(Date.parse(d + "T00:00:00"));

  // money out: from the drawer (today must be open and not closed) or from outside the drawer (expense)
  function payOut(amount, reason, fromDrawer, method, staff) {
    if (fromDrawer) {
      const row = db.prepare("SELECT closed FROM cash_days WHERE date = ?").get(today());
      if (!row) throw new HttpError(400, "The cash drawer is not open today. Open the day, or pay from outside the drawer.");
      if (row.closed) throw new HttpError(400, "Today's cash drawer is closed. Pay from outside the drawer.");
      return { move_id: Number(db.prepare("INSERT INTO cash_moves (date, at, kind, amount, reason, staff, category) VALUES (?, ?, 'out', ?, ?, ?, 'Salary')").run(today(), nowIso(), amount, reason.slice(0, 80), staff).lastInsertRowid), expense_id: null };
    }
    if (!Object.prototype.hasOwnProperty.call(METHODS, method)) throw new HttpError(400, "Choose how it was paid (Bank, Easypaisa, Owner's pocket, Other)");
    return { move_id: null, expense_id: Number(db.prepare("INSERT INTO expenses (date, at, amount, category, reason, method, staff) VALUES (?, ?, ?, 'Salary', ?, ?, ?)").run(today(), nowIso(), amount, reason.slice(0, 80), method, staff).lastInsertRowid) };
  }
  function undoPayOut(r) {
    if (r.move_id) {
      const d = db.prepare("SELECT date FROM cash_moves WHERE id = ?").get(r.move_id);
      const day = d && db.prepare("SELECT closed FROM cash_days WHERE date = ?").get(d.date);
      if (day && day.closed) throw new HttpError(400, "That day's cash drawer is closed, so this can not be undone. Reopen the day first.");
      db.prepare("DELETE FROM cash_moves WHERE id = ?").run(r.move_id);
    }
    if (r.expense_id) db.prepare("DELETE FROM expenses WHERE id = ?").run(r.expense_id);
  }

  // ---------- clock in / out (any shop screen except riders: they clock in on the shop screen too) ----------
  app.get("/api/attendance/today", R("waiter", "cashier", "kitchen"), wrap((req, res) => {
    const day = today();
    const staff = db.prepare("SELECT id, name, role FROM staff WHERE active = 1 ORDER BY name").all();
    res.json({ date: day, staff: staff.map((s) => {
      const open = openShift(s.id);
      const done = db.prepare("SELECT in_at, out_at FROM attendance WHERE staff_id = ? AND date = ? AND out_at IS NOT NULL").all(s.id, day);
      return { id: s.id, name: s.name, role: s.role, in_since: open ? open.in_at : null, todayMinutes: done.reduce((a, r) => a + minutesOf(r.in_at, r.out_at), 0) + (open && open.date === day ? minutesOf(open.in_at, nowIso()) : 0) };
    }) });
  }));
  app.post("/api/attendance/punch", R("waiter", "cashier", "kitchen"), wrap((req, res) => {
    const b = req.body || {};
    const who = auth.checkStaffPin(b.staff_id, b.pin, req.clientIp || req.ip || (req.socket && req.socket.remoteAddress));
    const open = openShift(who.id), at = nowIso();
    if (open) {
      db.prepare("UPDATE attendance SET out_at = ? WHERE id = ?").run(at, open.id);
      const m = minutesOf(open.in_at, at);
      auth.audit(who, "attendance.out", `${Math.floor(m / 60)}h ${m % 60}m`);
      return res.json({ action: "out", name: who.name, at, minutes: m, long: m > LONG_SHIFT_MIN });
    }
    db.prepare("INSERT INTO attendance (staff_id, staff_name, date, in_at) VALUES (?, ?, ?, ?)").run(who.id, who.name, today(), at);
    auth.audit(who, "attendance.in", "");
    res.status(201).json({ action: "in", name: who.name, at });
  }));

  // ---------- manager: the month's attendance, and fixing it ----------
  app.get("/api/attendance", R("manager"), wrap((req, res) => {
    const month = String(req.query.month || today().slice(0, 7));
    if (!validMonth(month)) throw new HttpError(400, "month must be YYYY-MM");
    const rows = db.prepare("SELECT * FROM attendance WHERE date LIKE ? ORDER BY date DESC, in_at DESC").all(month + "-%");
    const now = nowIso();
    res.json({ month, rows: rows.map((r) => ({ ...r, minutes: minutesOf(r.in_at, r.out_at || now), open: !r.out_at, long: !r.out_at && minutesOf(r.in_at, now) > LONG_SHIFT_MIN })) });
  }));
  // body: { staff_id, date, in: "HH:MM", out: "HH:MM" | "" , note }. Times are on that date (an out earlier than in = the next morning).
  function shiftFrom(b) {
    const st = staffRow(b.staff_id);
    if (!st) throw new HttpError(400, "Choose a staff member");
    if (!validDate(b.date)) throw new HttpError(400, "Date must be YYYY-MM-DD");
    if (b.date > today()) throw new HttpError(400, "Not a day in the future");
    const hm = (s) => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(s || ""));
    if (!hm(b.in)) throw new HttpError(400, "Time in must be like 10:30");
    if (b.out && !hm(b.out)) throw new HttpError(400, "Time out must be like 22:45 (or empty)");
    const inAt = new Date(`${b.date}T${b.in}:00`);
    let outAt = b.out ? new Date(`${b.date}T${b.out}:00`) : null;
    if (outAt && outAt <= inAt) outAt = new Date(outAt.getTime() + 864e5);
    if (outAt && outAt - inAt > 20 * 36e5) throw new HttpError(400, "A shift can not be longer than 20 hours");
    return { st, in_at: inAt.toISOString(), out_at: outAt ? outAt.toISOString() : null, note: String(b.note || "").trim().slice(0, 80) || null };
  }
  app.post("/api/attendance", R("manager"), wrap((req, res) => {
    const s = shiftFrom(req.body || {});
    if (!s.out_at && openShift(s.st.id)) throw new HttpError(400, `${s.st.name} is already clocked in. Give a time out.`);
    const id = Number(db.prepare("INSERT INTO attendance (staff_id, staff_name, date, in_at, out_at, note, edited_by) VALUES (?, ?, ?, ?, ?, ?, ?)").run(s.st.id, s.st.name, req.body.date, s.in_at, s.out_at, s.note, req.user.name).lastInsertRowid);
    auth.audit(req.user, "attendance.add", `${s.st.name} ${req.body.date} ${req.body.in}-${req.body.out || "?"}`);
    res.status(201).json({ id });
  }));
  app.put("/api/attendance/:id", R("manager"), wrap((req, res) => {
    const cur = db.prepare("SELECT * FROM attendance WHERE id = ?").get(Number(req.params.id));
    if (!cur) throw new HttpError(404, "Not found");
    const s = shiftFrom({ ...req.body, staff_id: cur.staff_id });
    db.prepare("UPDATE attendance SET date = ?, in_at = ?, out_at = ?, note = ?, edited_by = ? WHERE id = ?").run(req.body.date, s.in_at, s.out_at, s.note, req.user.name, cur.id);
    auth.audit(req.user, "attendance.edit", `${cur.staff_name} ${req.body.date} ${req.body.in}-${req.body.out || "?"}`);
    res.json({ ok: true });
  }));
  app.delete("/api/attendance/:id", R("manager"), wrap((req, res) => {
    const cur = db.prepare("SELECT * FROM attendance WHERE id = ?").get(Number(req.params.id));
    if (!cur) throw new HttpError(404, "Not found");
    db.prepare("DELETE FROM attendance WHERE id = ?").run(cur.id);
    auth.audit(req.user, "attendance.remove", `${cur.staff_name} ${cur.date}`);
    res.json({ ok: true });
  }));

  // ---------- salary, advances, the month ----------
  app.put("/api/staff/:id/salary", R("manager"), wrap((req, res) => {
    const st = staffRow(req.params.id);
    if (!st) throw new HttpError(404, "Staff not found");
    const b = req.body || {}, cur = db.prepare("SELECT * FROM staff_pay WHERE staff_id = ?").get(st.id) || {};
    const type = b.type === undefined ? cur.type || "month" : b.type === "day" ? "day" : "month";
    const amount = b.amount === undefined ? cur.amount || 0 : Number(b.amount);
    if (!(amount >= 0 && amount <= 10000000)) throw new HttpError(400, "Salary must be 0 or more");
    // Step 248: weekly days off (0 = Sunday ... 6 = Saturday), paid leaves a month, cut pay for absent days, pay for working a day off
    let off = b.off_days === undefined ? parseOff(cur.off_days) : b.off_days;
    if (!Array.isArray(off) || off.some((x) => !Number.isInteger(x) || x < 0 || x > 6) || new Set(off).size !== off.length || off.length > 3) throw new HttpError(400, "Days off: up to 3 weekdays");
    const leaves = b.paid_leaves === undefined ? cur.paid_leaves || 0 : Number(b.paid_leaves);
    if (!Number.isInteger(leaves) || leaves < 0 || leaves > 10) throw new HttpError(400, "Paid leaves a month: 0 to 10");
    const deduct = b.deduct === undefined ? (cur.deduct === undefined ? 1 : cur.deduct) : b.deduct ? 1 : 0;
    const extra = b.extra_pay === undefined ? (cur.extra_pay === undefined ? 1 : cur.extra_pay) : b.extra_pay ? 1 : 0;
    db.prepare(`INSERT INTO staff_pay (staff_id, type, amount, off_days, paid_leaves, deduct, extra_pay) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(staff_id) DO UPDATE SET type = excluded.type, amount = excluded.amount, off_days = excluded.off_days, paid_leaves = excluded.paid_leaves, deduct = excluded.deduct, extra_pay = excluded.extra_pay`)
      .run(st.id, type, money(amount), JSON.stringify([...off].sort()), leaves, deduct, extra);
    auth.audit(req.user, "salary.set", `${st.name}: Rs ${money(amount)} per ${type}; off ${off.map((d) => DAYS[d]).join("/") || "none"}; paid leaves ${leaves}/month; cut absent ${deduct ? "yes" : "no"}; extra days ${extra ? "paid" : "not paid"}`);
    res.json({ ok: true });
  }));
  app.post("/api/advances", R("manager"), wrap((req, res) => {
    const b = req.body || {}, st = staffRow(b.staff_id), amount = money(Number(b.amount));
    if (!st) throw new HttpError(400, "Choose a staff member");
    if (!(amount > 0)) throw new HttpError(400, "Amount must be more than 0");
    const note = String(b.note || "").trim().slice(0, 60);
    const id = db.transaction(() => {
      const p = payOut(amount, `Advance: ${st.name}${note ? " (" + note + ")" : ""}`, !!b.from_drawer, b.method, req.user.name);
      return Number(db.prepare("INSERT INTO advances (staff_id, staff_name, date, at, amount, from_drawer, method, note, given_by, move_id, expense_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(st.id, st.name, today(), nowIso(), amount, b.from_drawer ? 1 : 0, b.from_drawer ? "cash" : b.method, note || null, req.user.name, p.move_id, p.expense_id).lastInsertRowid);
    })();
    auth.audit(req.user, "salary.advance", `${st.name}: Rs ${amount}${b.from_drawer ? " from the drawer" : ""}`);
    res.status(201).json({ id });
  }));
  app.delete("/api/advances/:id", R("manager"), wrap((req, res) => {
    const a = db.prepare("SELECT * FROM advances WHERE id = ?").get(Number(req.params.id));
    if (!a) throw new HttpError(404, "Not found");
    if (db.prepare("SELECT 1 FROM salary_payments WHERE staff_id = ? AND month = ?").get(a.staff_id, a.date.slice(0, 7))) throw new HttpError(400, "That month's salary is already paid with this advance taken off. Undo the salary payment first.");
    db.transaction(() => { undoPayOut(a); db.prepare("DELETE FROM advances WHERE id = ?").run(a.id); })();
    auth.audit(req.user, "salary.advance.undo", `${a.staff_name}: Rs ${a.amount}`);
    res.json({ ok: true });
  }));

  // ---------- Step 248: leave (paid / unpaid) per day, shop holidays ----------
  // body: { staff_id, date, kind: "paid" | "unpaid" | "" (empty = remove the leave), note }
  app.put("/api/leaves", R("manager"), wrap((req, res) => {
    const b = req.body || {}, st = staffRow(b.staff_id);
    if (!st) throw new HttpError(400, "Choose a staff member");
    if (!validDate(b.date)) throw new HttpError(400, "Date must be YYYY-MM-DD");
    const kind = String(b.kind || "");
    if (kind && !["paid", "unpaid"].includes(kind)) throw new HttpError(400, "Leave is paid or unpaid");
    if (db.prepare("SELECT 1 FROM salary_payments WHERE staff_id = ? AND month = ?").get(st.id, b.date.slice(0, 7))) throw new HttpError(400, "That month's salary is already paid. Undo the payment first.");
    if (!kind) db.prepare("DELETE FROM leaves WHERE staff_id = ? AND date = ?").run(st.id, b.date);
    else db.prepare("INSERT INTO leaves (staff_id, date, kind, note, by, at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(staff_id, date) DO UPDATE SET kind = excluded.kind, note = excluded.note, by = excluded.by, at = excluded.at")
      .run(st.id, b.date, kind, String(b.note || "").trim().slice(0, 60) || null, req.user.name, nowIso());
    auth.audit(req.user, "leave." + (kind || "remove"), `${st.name} ${b.date}`);
    res.json({ ok: true });
  }));
  app.get("/api/holidays", R("manager"), wrap((req, res) => res.json(db.prepare("SELECT date, name FROM holidays ORDER BY date DESC LIMIT 200").all())));
  app.post("/api/holidays", R("manager"), wrap((req, res) => {
    const b = req.body || {}, name = String(b.name || "").trim().slice(0, 40);
    if (!validDate(b.date)) throw new HttpError(400, "Date must be YYYY-MM-DD");
    if (!name) throw new HttpError(400, "Write the holiday's name (e.g. Eid)");
    db.prepare("INSERT INTO holidays (date, name, by) VALUES (?, ?, ?) ON CONFLICT(date) DO UPDATE SET name = excluded.name, by = excluded.by").run(b.date, name, req.user.name);
    auth.audit(req.user, "holiday.add", `${b.date} ${name}`);
    res.status(201).json({ ok: true });
  }));
  app.delete("/api/holidays/:date", R("manager"), wrap((req, res) => {
    db.prepare("DELETE FROM holidays WHERE date = ?").run(String(req.params.date));
    auth.audit(req.user, "holiday.remove", String(req.params.date));
    res.json({ ok: true });
  }));

  // The month for one person, day by day:
  //   P present · X worked on a day off / holiday (extra) · O weekly day off · H shop holiday · L paid leave · U unpaid leave
  //   A absent (a working day with no shift and no leave) · - before the person joined · F a day still to come
  // Monthly salary: one day = salary / days in the month. Cut = (A + U + paid leaves above the allowance) days. Extra = X days.
  // Daily wage: rate x (P + X). Only days up to today count in the running month.
  function monthOf(s, month, todayStr) {
    const [y, m] = month.split("-").map(Number), dim = new Date(y, m, 0).getDate();
    const off = parseOff(s.off_days), allowance = s.paid_leaves || 0;
    const worked = new Set(db.prepare("SELECT DISTINCT date FROM attendance WHERE staff_id = ? AND date LIKE ?").all(s.id, month + "-%").map((r) => r.date));
    const leave = new Map(db.prepare("SELECT date, kind, note FROM leaves WHERE staff_id = ? AND date LIKE ?").all(s.id, month + "-%").map((r) => [r.date, r]));
    const hol = new Map(db.prepare("SELECT date, name FROM holidays WHERE date LIKE ?").all(month + "-%").map((r) => [r.date, r.name]));
    const joined = String(s.created_at || "").slice(0, 10);
    const days = [];
    let paidLeft = allowance;
    const c = { P: 0, X: 0, O: 0, H: 0, L: 0, U: 0, A: 0, overLeave: 0, workDays: 0, counted: 0 };
    for (let d = 1; d <= dim; d++) {
      const date = `${month}-${pad2(d)}`, wd = new Date(y, m - 1, d).getDay();
      let st;
      if (date > todayStr) st = "F";
      else if (joined && date < joined && !worked.has(date)) st = "-";
      else if (worked.has(date)) st = off.includes(wd) || hol.has(date) ? "X" : "P";
      else if (hol.has(date)) st = "H";
      else if (off.includes(wd)) st = "O";
      else if (leave.has(date)) {
        if (leave.get(date).kind === "paid") { if (paidLeft > 0) { st = "L"; paidLeft--; } else { st = "U"; c.overLeave++; } } else st = "U";
      } else st = "A";
      if (st !== "F" && st !== "-") c.counted++;
      if (st in c) c[st]++;
      if (["P", "L", "U", "A"].includes(st)) c.workDays++;
      days.push({ date, wd: DAYS[wd], st, holiday: hol.get(date) || null, leave: leave.get(date) || null });
    }
    return { dim, days, c, allowance, off };
  }
  function payroll(month) {
    const [y, m] = month.split("-").map(Number), daysInMonth = new Date(y, m, 0).getDate(), todayStr = today();
    const staff = db.prepare("SELECT s.id, s.name, s.role, s.active, s.created_at, p.type, p.amount, p.off_days, p.paid_leaves, p.deduct, p.extra_pay FROM staff s LEFT JOIN staff_pay p ON p.staff_id = s.id ORDER BY s.active DESC, s.name").all();
    const now = nowIso();
    return { month, daysInMonth, running: month === todayStr.slice(0, 7), staff: staff.map((s) => {
      const shifts = db.prepare("SELECT date, in_at, out_at FROM attendance WHERE staff_id = ? AND date LIKE ?").all(s.id, month + "-%");
      const days = new Set(shifts.map((x) => x.date)).size, minutes = shifts.reduce((a, x) => a + minutesOf(x.in_at, x.out_at || now), 0);
      const adv = db.prepare("SELECT id, date, amount, from_drawer, note, given_by FROM advances WHERE staff_id = ? AND date LIKE ? ORDER BY id").all(s.id, month + "-%");
      const paid = db.prepare("SELECT id, date, amount, from_drawer, method, note, paid_by FROM salary_payments WHERE staff_id = ? AND month = ? ORDER BY id").all(s.id, month);
      const rate = s.amount || 0, type = s.type || "month";
      const cal = monthOf(s, month, todayStr), c = cal.c;
      const perDay = type === "day" ? rate : money(rate / daysInMonth);
      const deductOn = s.deduct === null || s.deduct === undefined ? true : !!s.deduct, extraOn = s.extra_pay === null || s.extra_pay === undefined ? true : !!s.extra_pay;
      const cutDays = c.A + c.U, cut = type === "month" && deductOn ? money(cutDays * perDay) : 0, extra = type === "month" && extraOn ? money(c.X * perDay) : 0;
      // a month that has not ended: the salary is shown in full, the cut only for days already gone
      const base = type === "day" ? money(rate * (c.P + c.X)) : money(rate - cut + extra);
      const advances = money(adv.reduce((a, x) => a + x.amount, 0)), paidTotal = money(paid.reduce((a, x) => a + x.amount, 0));
      return { id: s.id, name: s.name, role: s.role, active: !!s.active, type, rate, presentDays: days, hours: Math.round(minutes / 6) / 10,
        openShifts: shifts.filter((x) => !x.out_at).length,
        offDays: cal.off.map((d) => DAYS[d]), paidLeaves: cal.allowance, deduct: deductOn, extraPay: extraOn,
        count: { present: c.P, extra: c.X, off: c.O, holiday: c.H, paidLeave: c.L, unpaidLeave: c.U, overLeave: c.overLeave, absent: c.A, workDays: c.workDays },
        perDay, cut, extra, calendar: cal.days,
        base, advances, advanceRows: adv, paid: paidTotal, paidRows: paid, due: money(Math.max(0, base - advances - paidTotal)) };
    }).filter((s) => s.active || s.presentDays || s.advances || s.paid) };
  }
  module.exports.payroll = payroll;   // Step 255: the Profit & Loss report shows salary still due for a month
  app.get("/api/payroll", R("manager"), wrap((req, res) => {
    const month = String(req.query.month || today().slice(0, 7));
    if (!validMonth(month)) throw new HttpError(400, "month must be YYYY-MM");
    res.json(payroll(month));
  }));
  // body: { staff_id, month, amount, from_drawer, method, note }. Amount may differ from "due" (a bonus, a cut for absent days): the note says why.
  app.post("/api/payroll/pay", R("manager"), wrap((req, res) => {
    const b = req.body || {}, st = staffRow(b.staff_id), month = String(b.month || "");
    if (!st) throw new HttpError(400, "Choose a staff member");
    if (!validMonth(month) || month > today().slice(0, 7)) throw new HttpError(400, "Month must be this month or earlier (YYYY-MM)");
    const amount = money(Number(b.amount));
    if (!(amount > 0)) throw new HttpError(400, "Amount must be more than 0");
    const note = String(b.note || "").trim().slice(0, 60);
    const row = payroll(month).staff.find((x) => x.id === st.id);
    if (row && row.paid > 0 && !b.again) throw Object.assign(new HttpError(409, `${st.name}'s salary for ${month} was already paid (Rs ${row.paid}). Pay again?`), {});
    if (row && amount !== row.due && !note) throw new HttpError(400, `The amount is not the due Rs ${row.due}. Write why (bonus, absent days...).`);
    const id = db.transaction(() => {
      const p = payOut(amount, `Salary ${month}: ${st.name}${note ? " (" + note + ")" : ""}`, !!b.from_drawer, b.method, req.user.name);
      return Number(db.prepare("INSERT INTO salary_payments (staff_id, staff_name, month, date, at, amount, from_drawer, method, note, paid_by, move_id, expense_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(st.id, st.name, month, today(), nowIso(), amount, b.from_drawer ? 1 : 0, b.from_drawer ? "cash" : b.method, note || null, req.user.name, p.move_id, p.expense_id).lastInsertRowid);
    })();
    auth.audit(req.user, "salary.pay", `${st.name} ${month}: Rs ${amount}${b.from_drawer ? " from the drawer" : ""}${note ? " (" + note + ")" : ""}`);
    res.status(201).json({ id });
  }));
  app.delete("/api/payroll/pay/:id", R("manager"), wrap((req, res) => {
    const p = db.prepare("SELECT * FROM salary_payments WHERE id = ?").get(Number(req.params.id));
    if (!p) throw new HttpError(404, "Not found");
    db.transaction(() => { undoPayOut(p); db.prepare("DELETE FROM salary_payments WHERE id = ?").run(p.id); })();
    auth.audit(req.user, "salary.pay.undo", `${p.staff_name} ${p.month}: Rs ${p.amount}`);
    res.json({ ok: true });
  }));

  return { payroll };
};
module.exports.LONG_SHIFT_MIN = LONG_SHIFT_MIN;
