// Table reservations (Step 24): a booking has a name, phone, number of people, date, time, optionally a table and a note.
// A booking holds its table for STAY_MIN minutes; two bookings of one table may not overlap. A booking never blocks a walk-in:
// the tables screen only shows a "Booked 19:30" mark, and the staff decide.
const db = require("./db");

const STAY_MIN = 90, MAX_WEEKS = 12;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/, TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const STATUSES = ["booked", "seated", "cancelled", "no_show"];
function addDays(date, n) {        // YYYY-MM-DD + n days, by calendar (safe across month ends and clock changes)
  const [y, m, d] = date.split("-").map(Number), dt = new Date(y, m - 1, d + n);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
}
const minutesOf = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

module.exports = function mount(app, { auth, R, broadcast, today, nowIso }) {
  const { HttpError } = auth;
  const wrap = (fn) => (req, res) => {
    try { fn(req, res); }
    catch (e) { res.status(e.status || 500).json({ error: e.status ? e.message : "Server error" }); if (!e.status) console.error(e); }
  };
  const key = (s) => String(s ?? "").trim().toLowerCase();
  const tablesConfigured = () => db.prepare("SELECT COUNT(*) c FROM tables WHERE active = 1").get().c > 0;
  const tableRow = (name) => db.prepare("SELECT * FROM tables WHERE active = 1 AND name = ?").get(String(name ?? "").trim());

  function validDate(v) {
    if (!DATE_RE.test(String(v || ""))) throw new HttpError(400, "Choose the date of the booking");
    const [y, m, d] = v.split("-").map(Number), dt = new Date(y, m - 1, d);
    if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) throw new HttpError(400, "That date does not exist");
    return v;
  }
  const validTime = (v) => { if (!TIME_RE.test(String(v || ""))) throw new HttpError(400, "Choose the time of the booking (like 19:30)"); return v; };
  const asId = (v) => { const n = Number(v); if (!Number.isInteger(n) || n < 1) throw new HttpError(400, "Bad booking id"); return n; };

  // the table must be one of the list (when a list exists) and big enough; null = no table chosen yet
  function cleanTable(v, party) {
    const raw = String(v ?? "").trim();
    if (!raw) return null;
    if (tablesConfigured()) {
      const t = tableRow(raw);
      if (!t) throw new HttpError(400, "Table \"" + raw + "\" is not in the table list");
      if (t.seats && party > t.seats) throw new HttpError(400, `Table ${t.name} has ${t.seats} seats, but the booking is for ${party} people`);
      return t.name;
    }
    if (raw.length > 12) throw new HttpError(400, "Table name is too long (max 12 characters)");
    return raw;
  }

  // another active booking of the same table that overlaps this time
  function clash(table, date, time, exceptId) {
    if (!table) return null;
    const mine = minutesOf(time);
    return db.prepare("SELECT * FROM reservations WHERE status = 'booked' AND date = ? AND LOWER(table_name) = ? AND id != ? ORDER BY time")
      .all(date, key(table), exceptId || 0).find((r) => Math.abs(minutesOf(r.time) - mine) < STAY_MIN) || null;
  }
  const clashText = (r) => `Table ${r.table_name} is already booked at ${r.time} for ${r.name} (a booking holds the table for ${STAY_MIN} minutes)`;

  function notInPast(date, time) {
    const [y, m, d] = date.split("-").map(Number), [h, mi] = time.split(":").map(Number);
    if (new Date(y, m - 1, d, h, mi).getTime() < Date.now() - 30 * 60000) throw new HttpError(400, "That time has already passed");
  }

  const view = (r) => r && { id: r.id, name: r.name, phone: r.phone || "", party: r.party, date: r.date, time: r.time, table: r.table_name || null,
    note: r.note || "", series: r.series_id || null, status: r.status, created_by: r.created_by || null, seated_at: r.seated_at || null };
  const get = (id) => { const r = db.prepare("SELECT * FROM reservations WHERE id = ?").get(id); if (!r) throw new HttpError(404, "booking not found"); return r; };
  const changed = () => broadcast("reservations_changed", {});

  // GET /api/reservations?date=YYYY-MM-DD   (default: today)   or  ?from=&to=
  app.get("/api/reservations", R("waiter", "cashier"), wrap((req, res) => {
    const from = req.query.from ? validDate(req.query.from) : validDate(req.query.date || today());
    const to = req.query.to ? validDate(req.query.to) : from;
    if (to < from) throw new HttpError(400, "The end date is before the start date");
    const rows = db.prepare("SELECT * FROM reservations WHERE date >= ? AND date <= ? ORDER BY date, time, id LIMIT 500").all(from, to);
    res.json({ today: today(), stay_minutes: STAY_MIN, reservations: rows.map(view) });
  }));

  app.post("/api/reservations", R("waiter", "cashier"), wrap((req, res) => {
    const b = req.body || {};
    const name = String(b.name ?? "").trim(); if (!name || name.length > 40) throw new HttpError(400, "Write the guest's name (max 40 characters)");
    const phone = String(b.phone ?? "").trim().slice(0, 20);
    const party = Math.round(Number(b.party)); if (!(party >= 1 && party <= 99)) throw new HttpError(400, "Number of people must be between 1 and 99");
    const date = validDate(b.date), time = validTime(b.time);
    notInPast(date, time);
    const weeks = b.repeat_weeks === undefined || b.repeat_weeks === "" ? 1 : Number(b.repeat_weeks);
    if (!Number.isInteger(weeks) || weeks < 1 || weeks > MAX_WEEKS) throw new HttpError(400, `Repeat must be between 1 and ${MAX_WEEKS} weeks`);
    const table = cleanTable(b.table, party);
    const c = clash(table, date, time); if (c) throw new HttpError(409, clashText(c));
    const note = String(b.note ?? "").trim().slice(0, 200);
    const ins = db.prepare("INSERT INTO reservations (name, phone, party, date, time, table_name, note, created_by, created_at, updated_at, series_id) VALUES (?,?,?,?,?,?,?,?,?,?,?)");
    const id = ins.run(name, phone, party, date, time, table, note, req.user.name, nowIso(), nowIso(), null).lastInsertRowid;
    const skipped = []; let created = 0;
    if (weeks > 1) {                                   // Step 26: the same day of the week, same time and table, for the next weeks
      db.prepare("UPDATE reservations SET series_id = ? WHERE id = ?").run(id, id);
      created = 1;
      for (let i = 1; i < weeks; i++) {
        const d = addDays(date, 7 * i), c = clash(table, d, time);
        if (c) { skipped.push({ date: d, reason: clashText(c) }); continue; }
        ins.run(name, phone, party, d, time, table, note, req.user.name, nowIso(), nowIso(), id); created++;
      }
    }
    auth.audit(req.user, "reservation.add", `#${id} ${name} x${party} ${date} ${time}${table ? " table " + table : ""}${weeks > 1 ? ` weekly x${created}${skipped.length ? ` (${skipped.length} skipped)` : ""}` : ""}`);
    res.status(201).json({ ...view(get(id)), ...(weeks > 1 ? { repeats: { created, skipped } } : {}) });
    changed();
  }));

  // cancel this booking and every later one still waiting in the same weekly series
  app.post("/api/reservations/:id/cancel-series", R("waiter", "cashier"), wrap((req, res) => {
    const id = asId(req.params.id), cur = get(id);
    if (!cur.series_id) throw new HttpError(400, "This booking is not part of a weekly series");
    if (cur.status === "seated") throw new HttpError(400, "These guests are already seated");
    const r = db.prepare("UPDATE reservations SET status='cancelled', updated_at=? WHERE series_id = ? AND status = 'booked' AND (date > ? OR (date = ? AND time >= ?))")
      .run(nowIso(), cur.series_id, cur.date, cur.date, cur.time);
    auth.audit(req.user, "reservation.cancel_series", `#${id} ${cur.name} from ${cur.date} (${r.changes} cancelled)`);
    res.json({ cancelled: Number(r.changes) });
    changed();
  }));

  // edit: only a booking that is still "booked"
  app.put("/api/reservations/:id", R("waiter", "cashier"), wrap((req, res) => {
    const id = asId(req.params.id), cur = get(id), b = req.body || {};
    if (cur.status !== "booked") throw new HttpError(400, "Only a booking that is still waiting can be changed");
    const name = b.name !== undefined ? String(b.name).trim() : cur.name;
    if (!name || name.length > 40) throw new HttpError(400, "Write the guest's name (max 40 characters)");
    const phone = b.phone !== undefined ? String(b.phone).trim().slice(0, 20) : cur.phone;
    const party = b.party !== undefined ? Math.round(Number(b.party)) : cur.party;
    if (!(party >= 1 && party <= 99)) throw new HttpError(400, "Number of people must be between 1 and 99");
    const date = b.date !== undefined ? validDate(b.date) : cur.date, time = b.time !== undefined ? validTime(b.time) : cur.time;
    if (date !== cur.date || time !== cur.time) notInPast(date, time);
    const table = b.table !== undefined ? cleanTable(b.table, party) : cleanTable(cur.table_name, party);
    const c = clash(table, date, time, id); if (c) throw new HttpError(409, clashText(c));
    const note = b.note !== undefined ? String(b.note).trim().slice(0, 200) : cur.note;
    db.prepare("UPDATE reservations SET name=?, phone=?, party=?, date=?, time=?, table_name=?, note=?, updated_at=? WHERE id=?").run(name, phone, party, date, time, table, note, nowIso(), id);
    auth.audit(req.user, "reservation.edit", `#${id} ${name} x${party} ${date} ${time}${table ? " table " + table : ""}`);
    res.json(view(get(id)));
    changed();
  }));

  // body: { status: "seated" | "cancelled" | "no_show" | "booked", table? (needed to seat when the booking has no table) }
  app.post("/api/reservations/:id/status", R("waiter", "cashier"), wrap((req, res) => {
    const id = asId(req.params.id), cur = get(id), b = req.body || {}, to = b.status;
    if (!STATUSES.includes(to) || to === cur.status) throw new HttpError(400, "Choose a different status");
    if (cur.status === "seated") throw new HttpError(400, "These guests are already seated");
    if (to === "seated") {
      if (cur.status !== "booked") throw new HttpError(400, "Restore the booking first");
      if (cur.date !== today()) throw new HttpError(400, "Only today's bookings can be seated");
      const table = cleanTable(b.table || cur.table_name, cur.party);
      if (!table) throw new HttpError(400, "Choose a table for these guests");
      const open = db.prepare("SELECT order_no FROM orders WHERE type = 'dine-in' AND status IN ('new','preparing','ready','served') AND LOWER(TRIM(COALESCE(table_no,''))) = ? LIMIT 1").get(key(table));
      if (open) throw new HttpError(400, `Table ${table} is busy (order #${open.order_no}). Choose another table`);
      db.prepare("UPDATE reservations SET status='seated', table_name=?, seated_at=?, updated_at=? WHERE id=?").run(table, nowIso(), nowIso(), id);
      auth.audit(req.user, "reservation.seated", `#${id} ${cur.name} x${cur.party} -> table ${table}`);
    } else if (to === "booked") {                       // restore a cancelled / no-show booking
      notInPast(cur.date, cur.time);
      const c = clash(cur.table_name, cur.date, cur.time, id); if (c) throw new HttpError(409, clashText(c));
      db.prepare("UPDATE reservations SET status='booked', updated_at=? WHERE id=?").run(nowIso(), id);
      auth.audit(req.user, "reservation.restore", `#${id} ${cur.name}`);
    } else {
      db.prepare("UPDATE reservations SET status=?, updated_at=? WHERE id=?").run(to, nowIso(), id);
      auth.audit(req.user, "reservation." + to, `#${id} ${cur.name} x${cur.party} ${cur.date} ${cur.time}`);
    }
    res.json(view(get(id)));
    changed();
  }));

  // used by the tables screen: today's waiting bookings per table (key = lower-case table name)
  function todayByTable() {
    const now = new Date(), nowMin = now.getHours() * 60 + now.getMinutes();
    const out = new Map();
    for (const r of db.prepare("SELECT * FROM reservations WHERE status = 'booked' AND date = ? AND table_name IS NOT NULL ORDER BY time").all(today())) {
      const m = minutesOf(r.time);
      if (m + 30 < nowMin) continue;                      // more than 30 minutes late: no longer shown as holding the table
      const k = key(r.table_name);
      if (!out.has(k)) out.set(k, { id: r.id, name: r.name, party: r.party, time: r.time, soon: m - nowMin <= 60 });
    }
    return out;
  }
  // a table may not be renamed or removed while a booking is waiting for it
  const hasWaiting = (name) => db.prepare("SELECT COUNT(*) c FROM reservations WHERE status = 'booked' AND date >= ? AND LOWER(table_name) = ?").get(today(), key(name)).c > 0;

  return { todayByTable, hasWaiting, STAY_MIN };
};
