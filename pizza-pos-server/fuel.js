// Step 249: rider's petrol allowance.
// Rule (manager): Rs per delivery, a different amount per delivery area (far areas cost more petrol), an optional fixed amount per
// working day, and whether a trip that could NOT be delivered also counts (the rider still drove). Every business day each rider's
// petrol is worked out from his delivered (and failed) orders; the cashier pays it (from the drawer = Cash out "Fuel", or from outside
// = an expense) and the rider sees it on his own screen. Paying the same rider twice for one day needs "again".
const db = require("./db");

db.exec(`CREATE TABLE IF NOT EXISTS fuel_payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT, rider_id INTEGER NOT NULL, rider_name TEXT NOT NULL, date TEXT NOT NULL, at TEXT NOT NULL,
  amount REAL NOT NULL, trips INTEGER NOT NULL DEFAULT 0, from_drawer INTEGER NOT NULL DEFAULT 1, method TEXT, note TEXT, paid_by TEXT, move_id INTEGER, expense_id INTEGER
)`);

const money = (n) => Math.round(Number(n) * 100) / 100;
const METHODS = { bank: "Bank", easypaisa: "Easypaisa/JazzCash", owner: "Owner's pocket", other: "Other" };
let getSetting = (k, d) => d, setSetting = () => {};

function rule() {
  let r = {}; try { r = JSON.parse(getSetting("fuelRule", "{}")) || {}; } catch {}
  const zones = r.zones && typeof r.zones === "object" ? r.zones : {};
  return { perDelivery: Number(r.perDelivery) >= 0 ? Number(r.perDelivery) : 0, daily: Number(r.daily) >= 0 ? Number(r.daily) : 0,
    countFailed: r.countFailed === undefined ? true : !!r.countFailed, zones: Object.fromEntries(Object.entries(zones).filter(([k, v]) => k && Number(v) >= 0).map(([k, v]) => [k, Number(v)])) };
}
function saveRule(b) {
  const num = (v, name) => { const n = Number(v); if (!(n >= 0 && n <= 100000)) throw Object.assign(new Error(name + " must be 0 or more"), { status: 400 }); return money(n); };
  const cur = rule();
  const next = {
    perDelivery: b.perDelivery === undefined ? cur.perDelivery : num(b.perDelivery, "Per delivery"),
    daily: b.daily === undefined ? cur.daily : num(b.daily, "Per day"),
    countFailed: b.countFailed === undefined ? cur.countFailed : !!b.countFailed,
    zones: cur.zones,
  };
  if (b.zones !== undefined) {
    if (!b.zones || typeof b.zones !== "object" || Array.isArray(b.zones)) throw Object.assign(new Error("zones must be { area: amount }"), { status: 400 });
    next.zones = {};
    for (const [k, v] of Object.entries(b.zones)) { const name = String(k).trim().slice(0, 40); if (!name || v === "" || v === null) continue; next.zones[name] = num(v, name); }
  }
  setSetting("fuelRule", JSON.stringify(next));
  return next;
}

// One rider's day: trips, petrol due, paid, left
function riderDay(r, date, rl = rule()) {
  const delivered = db.prepare("SELECT id, order_no, delivery_zone FROM orders WHERE rider_id = ? AND order_date = ? AND type = 'delivery' AND delivery_status = 'delivered' AND status != 'cancelled'").all(r.id, date);
  const failed = rl.countFailed ? db.prepare("SELECT order_no FROM delivery_failures WHERE date = ? AND LOWER(rider_name) = LOWER(?)").all(date, r.name) : [];
  const zoneLower = new Map(Object.entries(rl.zones).map(([k, v]) => [k.toLowerCase(), v]));
  const forOrder = (o) => (o.delivery_zone && zoneLower.has(String(o.delivery_zone).toLowerCase()) ? zoneLower.get(String(o.delivery_zone).toLowerCase()) : rl.perDelivery);
  const tripsAmount = delivered.reduce((a, o) => a + forOrder(o), 0) + failed.length * rl.perDelivery;
  const trips = delivered.length + failed.length;
  const due = money(tripsAmount + (trips > 0 ? rl.daily : 0));
  const pays = db.prepare("SELECT id, at, amount, from_drawer, method, note, paid_by FROM fuel_payments WHERE rider_id = ? AND date = ? ORDER BY id").all(r.id, date);
  const paid = money(pays.reduce((a, p) => a + p.amount, 0));
  return { rider_id: r.id, rider: r.name, delivered: delivered.length, failed: failed.length, trips, due, paid, left: money(Math.max(0, due - paid)), payments: pays };
}
function day(date) {
  const rl = rule();
  const riders = db.prepare("SELECT id, name FROM riders WHERE active = 1 OR id IN (SELECT rider_id FROM orders WHERE order_date = ? AND rider_id IS NOT NULL) ORDER BY name").all(date);
  const list = riders.map((r) => riderDay(r, date, rl)).filter((x) => x.trips || x.paid);
  return { date, rule: rl, riders: list, due: money(list.reduce((a, x) => a + x.due, 0)), paid: money(list.reduce((a, x) => a + x.paid, 0)), left: money(list.reduce((a, x) => a + x.left, 0)) };
}

function mount(app, { auth, R, today, nowIso }) {
  getSetting = auth.getSetting; setSetting = auth.setSetting;
  const { HttpError } = auth;
  const wrap = (fn) => (req, res) => {
    try { fn(req, res); }
    catch (e) { res.status(e.status || 500).json({ error: e.status ? e.message : "Server error" }); if (!e.status) console.error(e); }
  };
  app.get("/api/fuel", R("cashier"), wrap((req, res) => {
    const date = req.query.date ? String(req.query.date) : today();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new HttpError(400, "Date must be YYYY-MM-DD");
    if (date !== today() && req.user.role !== "manager") throw new HttpError(403, "Only the manager can see other days");
    res.json({ ...day(date), zones: auth.deliveryZones().map((z) => z.name) });
  }));
  app.put("/api/fuel/rule", R("manager"), wrap((req, res) => {
    const r = saveRule(req.body || {});
    auth.audit(req.user, "fuel.rule", `Rs ${r.perDelivery}/delivery, Rs ${r.daily}/day, failed trips ${r.countFailed ? "count" : "do not count"}${Object.keys(r.zones).length ? "; areas " + Object.entries(r.zones).map(([k, v]) => k + " " + v).join(", ") : ""}`);
    res.json(r);
  }));
  // body: { rider_id, amount?, from_drawer (default true), method, note, again }. Cashier: today only, from the drawer.
  app.post("/api/fuel/pay", R("cashier"), wrap((req, res) => {
    const b = req.body || {}, date = today();
    const r = db.prepare("SELECT id, name FROM riders WHERE id = ?").get(Number(b.rider_id));
    if (!r) throw new HttpError(400, "Choose a rider");
    const d = riderDay(r, date);
    const amount = b.amount === undefined || b.amount === null || b.amount === "" ? d.left : money(Number(b.amount));
    if (!(amount > 0)) throw new HttpError(400, d.trips ? "Nothing left to pay for today" : "No deliveries today");
    if (d.paid > 0 && !b.again) throw new HttpError(409, `${r.name}'s petrol for today is already paid (Rs ${d.paid}). Pay again?`);
    const fromDrawer = b.from_drawer === undefined ? true : !!b.from_drawer;
    if (!fromDrawer && req.user.role !== "manager") throw new HttpError(403, "The cashier pays petrol from the drawer");
    const note = String(b.note || "").trim().slice(0, 60);
    if (amount !== d.left && !note) throw new HttpError(400, `The amount is not the Rs ${d.left} worked out. Write why.`);
    const reason = `Petrol: ${r.name} (${d.trips} trip${d.trips === 1 ? "" : "s"})${note ? " " + note : ""}`;
    const id = db.transaction(() => {
      let move = null, exp = null;
      if (fromDrawer) {
        const day0 = db.prepare("SELECT closed FROM cash_days WHERE date = ?").get(date);
        if (!day0) throw new HttpError(400, "The cash drawer is not open today. Open the day first.");
        if (day0.closed) throw new HttpError(400, "Today's cash drawer is closed.");
        move = Number(db.prepare("INSERT INTO cash_moves (date, at, kind, amount, reason, staff, category) VALUES (?, ?, 'out', ?, ?, ?, 'Fuel')").run(date, nowIso(), amount, reason.slice(0, 80), req.user.name).lastInsertRowid);
      } else {
        if (!Object.prototype.hasOwnProperty.call(METHODS, b.method)) throw new HttpError(400, "Choose how it was paid (Bank, Easypaisa, Owner's pocket, Other)");
        exp = Number(db.prepare("INSERT INTO expenses (date, at, amount, category, reason, method, staff) VALUES (?, ?, ?, 'Fuel', ?, ?, ?)").run(date, nowIso(), amount, reason.slice(0, 80), b.method, req.user.name).lastInsertRowid);
      }
      return Number(db.prepare("INSERT INTO fuel_payments (rider_id, rider_name, date, at, amount, trips, from_drawer, method, note, paid_by, move_id, expense_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(r.id, r.name, date, nowIso(), amount, d.trips, fromDrawer ? 1 : 0, fromDrawer ? "cash" : b.method, note || null, req.user.name, move, exp).lastInsertRowid);
    })();
    auth.audit(req.user, "fuel.pay", `${r.name}: Rs ${amount} for ${d.trips} trip(s)${note ? " (" + note + ")" : ""}`);
    res.status(201).json({ id, amount });
  }));
  app.delete("/api/fuel/pay/:id", R("manager"), wrap((req, res) => {
    const p = db.prepare("SELECT * FROM fuel_payments WHERE id = ?").get(Number(req.params.id));
    if (!p) throw new HttpError(404, "Not found");
    db.transaction(() => {
      if (p.move_id) {
        const c = db.prepare("SELECT closed FROM cash_days WHERE date = ?").get(p.date);
        if (c && c.closed) throw new HttpError(400, "That day's cash drawer is closed. Reopen it first.");
        db.prepare("DELETE FROM cash_moves WHERE id = ?").run(p.move_id);
      }
      if (p.expense_id) db.prepare("DELETE FROM expenses WHERE id = ?").run(p.expense_id);
      db.prepare("DELETE FROM fuel_payments WHERE id = ?").run(p.id);
    })();
    auth.audit(req.user, "fuel.pay.undo", `${p.rider_name}: Rs ${p.amount}`);
    res.json({ ok: true });
  }));
}

module.exports = { mount, rule, riderDay, day };
