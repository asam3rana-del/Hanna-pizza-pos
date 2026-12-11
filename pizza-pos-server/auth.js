// Staff PINs, login sessions, roles, audit trail.
//   waiter  : takes orders, marks served, prints bill (no discount, no payment)
//   cashier : everything a waiter does + takes payment, cancels unpaid orders, discount up to a limit
//   kitchen : sees orders, preparing / ready / served
//   manager : everything (menu, printers, backup, reports, staff, any discount)
//   rider   : (Step 243) delivery boy: only the rider screen: own deliveries, picked up / delivered / could not deliver, own cash
const crypto = require("crypto");
const db = require("./db");

const ROLES = ["waiter", "cashier", "manager", "kitchen", "rider"];
const IDLE_MS = 12 * 60 * 60 * 1000;         // logged out after 12 hours without any activity
const nowIso = () => new Date().toISOString();
const sha = (t) => crypto.createHash("sha256").update(String(t)).digest("hex");
const pinValid = (p) => /^\d{4,6}$/.test(String(p ?? ""));

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }

// ---------- PIN hashing ----------
function hashPin(pin) {
  const salt = crypto.randomBytes(16).toString("hex");
  return salt + ":" + crypto.scryptSync(String(pin), salt, 32).toString("hex");
}
function checkPin(pin, stored) {
  const [salt, h] = String(stored).split(":");
  const a = crypto.scryptSync(String(pin), salt, 32), b = Buffer.from(h, "hex");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ---------- audit + settings ----------
function audit(user, action, detail) {
  db.prepare("INSERT INTO audit_log (at, staff_id, staff_name, action, detail) VALUES (?, ?, ?, ?, ?)")
    .run(nowIso(), user?.id ?? null, user?.name ?? null, action, detail == null ? null : String(detail).slice(0, 300));
}
function getSetting(key, def) {
  const r = db.prepare("SELECT value FROM settings WHERE key = ?").get(key);
  return r ? r.value : def;
}
function setSetting(key, value) {
  db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, String(value));
}
const cashierMaxDiscountPct = () => Number(getSetting("cashierMaxDiscountPct", "10"));
// Step 27: delivery areas with their own charge, [{name, fee}], kept as JSON in settings
const deliveryZones = () => { try { const z = JSON.parse(getSetting("deliveryZones", "[]")); return Array.isArray(z) ? z : []; } catch { return []; } };
const deliveryFee = () => Math.max(0, Number(getSetting("deliveryFee", "0")) || 0);

// ---------- staff ----------
const staffCount = () => db.prepare("SELECT COUNT(*) c FROM staff").get().c;
const activeManagers = () => db.prepare("SELECT COUNT(*) c FROM staff WHERE role = 'manager' AND active = 1").get().c;

function cleanName(name) {
  const n = String(name ?? "").trim().replace(/\s+/g, " ");
  if (!n || n.length > 40) throw new HttpError(400, "Name is required (max 40 characters)");
  return n;
}
function nameTaken(name, exceptId) {
  return !!db.prepare("SELECT 1 FROM staff WHERE active = 1 AND LOWER(name) = LOWER(?) AND id != ?").get(name, exceptId ?? -1);
}
function createStaff({ name, role, pin }) {
  name = cleanName(name);
  if (!ROLES.includes(role)) throw new HttpError(400, "Role must be one of " + ROLES.join(", "));
  if (!pinValid(pin)) throw new HttpError(400, "PIN must be 4 to 6 digits");
  if (nameTaken(name)) throw new HttpError(400, "A staff member with this name already exists");
  return db.prepare("INSERT INTO staff (name, role, pin_hash, created_at) VALUES (?, ?, ?, ?)")
    .run(name, role, hashPin(pin), nowIso()).lastInsertRowid;
}

// ---------- sessions ----------
function newSession(staffId) {
  const token = crypto.randomBytes(24).toString("hex");
  const ts = nowIso();
  db.prepare("INSERT INTO sessions (token_hash, staff_id, created_at, last_seen) VALUES (?, ?, ?, ?)").run(sha(token), staffId, ts, ts);
  db.prepare("DELETE FROM sessions WHERE last_seen < ?").run(new Date(Date.now() - IDLE_MS).toISOString());
  return token;
}
function verifyToken(token, { touch = true } = {}) {
  if (!token) return null;
  const h = sha(token);
  const r = db.prepare(
    `SELECT s.last_seen, st.id, st.name, st.role FROM sessions s JOIN staff st ON st.id = s.staff_id
     WHERE s.token_hash = ? AND st.active = 1`).get(h);
  if (!r) return null;
  const idle = Date.now() - new Date(r.last_seen).getTime();
  if (idle > IDLE_MS) { db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(h); return null; }
  if (touch && idle > 60 * 1000) db.prepare("UPDATE sessions SET last_seen = ? WHERE token_hash = ?").run(nowIso(), h);
  return { id: r.id, name: r.name, role: r.role, tokenHash: h };
}
const dropSessions = (staffId, exceptHash) =>
  db.prepare("DELETE FROM sessions WHERE staff_id = ? AND token_hash != ?").run(staffId, exceptHash || "");

// ---------- brute-force protection (5 wrong PINs -> 60 s wait, per device + staff member) ----------
const fails = new Map();
const waitSeconds = (k) => { const f = fails.get(k); return f && f.until > Date.now() ? Math.ceil((f.until - Date.now()) / 1000) : 0; };
function noteFail(k) {
  const f = fails.get(k) || { count: 0, until: 0 };
  if (++f.count >= 5) { f.count = 0; f.until = Date.now() + 60 * 1000; }
  fails.set(k, f);
}

function login(staffId, pin, ip) {
  const key = ip + "|" + staffId;
  const wait = waitSeconds(key);
  if (wait) throw new HttpError(429, `Too many wrong PINs. Try again in ${wait} seconds`);
  const st = db.prepare("SELECT * FROM staff WHERE id = ? AND active = 1").get(Number(staffId));
  if (!st || !pinValid(pin) || !checkPin(pin, st.pin_hash)) {
    noteFail(key);
    audit(st ? { id: st.id, name: st.name } : null, "login.failed", ip);
    throw new HttpError(401, "Wrong PIN");
  }
  fails.delete(key);
  const user = { id: st.id, name: st.name, role: st.role };
  audit(user, "login", ip);
  return { token: newSession(st.id), user };
}

// A manager types his PIN on a cashier's screen to approve one action (refund). Same lockout as login.
function approveWithManagerPin(pin, ip) {
  const key = (ip || "?") + "|approve";
  const wait = waitSeconds(key);
  if (wait) throw new HttpError(429, `Too many wrong PINs. Try again in ${wait} seconds`);
  if (pinValid(pin)) {
    for (const m of db.prepare("SELECT * FROM staff WHERE active = 1 AND role = 'manager'").all()) {
      if (checkPin(pin, m.pin_hash)) { fails.delete(key); return { id: m.id, name: m.name }; }
    }
  }
  noteFail(key);
  audit(null, "approve.failed", ip || "?");
  throw new HttpError(403, "Wrong manager PIN");   // 403 (not 401): a 401 would log the cashier out on the screen
}

// Step 247: a staff member types his own PIN on a shared screen (clock in / out). Same lockout as login (per device + staff member).
function checkStaffPin(staffId, pin, ip) {
  const key = (ip || "?") + "|punch|" + Number(staffId);
  const wait = waitSeconds(key);
  if (wait) throw new HttpError(429, `Too many wrong PINs. Try again in ${wait} seconds`);
  const st = db.prepare("SELECT * FROM staff WHERE id = ? AND active = 1").get(Number(staffId));
  if (st && pinValid(pin) && checkPin(pin, st.pin_hash)) { fails.delete(key); return { id: st.id, name: st.name, role: st.role }; }
  noteFail(key);
  audit(st ? { id: st.id, name: st.name } : null, "punch.failed", ip || "?");
  throw new HttpError(403, "Wrong PIN");   // 403, not 401: the shared screen stays logged in
}

// ---------- express middleware ----------
function tokenOf(req) {
  const h = req.headers?.authorization || "";
  return h.startsWith("Bearer ") ? h.slice(7) : req.query?.token;   // ?token= is used by download links and WebSocket
}
function authenticate(req, res, next) {
  // quiet=1 (the phone's background alert check) must not renew the login, otherwise a phone left on a table stays logged in forever
  const user = verifyToken(tokenOf(req), { touch: req.query?.quiet !== "1" });
  if (!user) return res.status(401).json({ error: "Please log in" });
  req.user = user;
  next();
}
// manager can always do everything
const requireRole = (...roles) => (req, res, next) =>
  (req.user && (req.user.role === "manager" || roles.includes(req.user.role)))
    ? next() : res.status(403).json({ error: "Not allowed for your role" });

const wrap = (fn) => (req, res) => {
  try { fn(req, res); }
  catch (e) { res.status(e.status || 500).json({ error: e.status ? e.message : "Server error" }); if (!e.status) console.error(e); }
};

// ---------- routes ----------
function routes(express) {
  const auth = express.Router();          // mounted at /api/auth  (public, except /me and /logout)
  const staff = express.Router();         // mounted at /api/staff (manager only)
  const admin = express.Router();         // mounted at /api/admin (manager only)

  auth.get("/status", wrap((req, res) => res.json({ setupNeeded: staffCount() === 0 })));

  // names for the login screen (no PINs, no hashes)
  auth.get("/staff", wrap((req, res) =>
    res.json(db.prepare("SELECT id, name, role FROM staff WHERE active = 1 ORDER BY role = 'manager' DESC, name").all())));

  // first run only: create the owner (manager) account
  auth.post("/setup", wrap((req, res) => {
    if (staffCount() > 0) throw new HttpError(403, "Setup is already done");
    const id = createStaff({ name: req.body?.name, role: "manager", pin: req.body?.pin });
    const user = { id, name: cleanName(req.body.name), role: "manager" };
    audit(user, "setup", "first manager created");
    res.status(201).json({ token: newSession(id), user });
  }));

  auth.post("/login", wrap((req, res) => {
    const ip = req.clientIp || req.ip || req.socket?.remoteAddress || "?";   // Step 245: behind a tunnel, the visitor's own address (not 127.0.0.1)
    res.json(login(req.body?.staff_id, req.body?.pin, ip));
  }));

  auth.post("/logout", authenticate, wrap((req, res) => {
    db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(req.user.tokenHash);
    audit(req.user, "logout");
    res.json({ ok: true });
  }));

  auth.get("/me", authenticate, wrap((req, res) =>
    res.json({ user: { id: req.user.id, name: req.user.name, role: req.user.role },
               settings: { cashierMaxDiscountPct: cashierMaxDiscountPct(), deliveryFee: deliveryFee(), deliveryZones: deliveryZones() } })));

  // ---- staff management ----
  staff.use(requireRole("manager"));
  staff.get("/", wrap((req, res) =>
    res.json(db.prepare("SELECT id, name, role, active, created_at FROM staff ORDER BY active DESC, role = 'manager' DESC, name").all())));

  staff.post("/", wrap((req, res) => {
    const id = createStaff(req.body || {});
    audit(req.user, "staff.add", `${req.body.name} (${req.body.role})`);
    res.status(201).json({ id });
  }));

  staff.put("/:id", wrap((req, res) => {
    const id = Number(req.params.id);
    const cur = db.prepare("SELECT * FROM staff WHERE id = ?").get(id);
    if (!cur) throw new HttpError(404, "Staff member not found");
    const b = req.body || {};
    const name = b.name === undefined ? cur.name : cleanName(b.name);
    const role = b.role === undefined ? cur.role : b.role;
    const active = b.active === undefined ? cur.active : (b.active ? 1 : 0);
    if (!ROLES.includes(role)) throw new HttpError(400, "Role must be one of " + ROLES.join(", "));
    if (b.pin !== undefined && b.pin !== "" && !pinValid(b.pin)) throw new HttpError(400, "PIN must be 4 to 6 digits");
    if (active && nameTaken(name, id)) throw new HttpError(400, "A staff member with this name already exists");
    const loses = cur.role === "manager" && cur.active && (role !== "manager" || !active);
    if (loses && activeManagers() <= 1) throw new HttpError(400, "There must always be at least one active manager");

    const pinChanged = b.pin !== undefined && b.pin !== "";
    db.prepare("UPDATE staff SET name = ?, role = ?, active = ?, pin_hash = ? WHERE id = ?")
      .run(name, role, active, pinChanged ? hashPin(b.pin) : cur.pin_hash, id);
    // changed PIN / role / deactivated: other devices of this person must log in again
    if (pinChanged || role !== cur.role || !active) dropSessions(id, id === req.user.id ? req.user.tokenHash : "");
    audit(req.user, "staff.edit", `${cur.name}${pinChanged ? " (PIN changed)" : ""}${role !== cur.role ? ` role ${cur.role}->${role}` : ""}${active !== cur.active ? (active ? " activated" : " deactivated") : ""}`);
    res.json({ ok: true });
  }));

  // ---- general settings + audit trail ----
  admin.use(requireRole("manager"));
  const dayStartHour = () => Number(getSetting("dayStartHour", "0")) || 0;
  const soldOutMode = () => (getSetting("soldOutMode", "warn") === "block" ? "block" : "warn");
  const allSettings = () => ({ waiterOwnOnly: getSetting("waiterOwnOnly", "0") === "1", cashierMaxDiscountPct: cashierMaxDiscountPct(), dayStartHour: dayStartHour(), deliveryFee: deliveryFee(), deliveryZones: deliveryZones(), soldOutMode: soldOutMode() });
  admin.get("/settings", wrap((req, res) => res.json(allSettings())));
  admin.put("/settings", wrap((req, res) => {
    const b = req.body || {};
    if (b.cashierMaxDiscountPct !== undefined) {
      const v = Math.round(Number(b.cashierMaxDiscountPct));
      if (!(v >= 0 && v <= 100)) throw new HttpError(400, "Discount limit must be between 0 and 100");
      setSetting("cashierMaxDiscountPct", v);
      audit(req.user, "settings.discount", `cashier max discount ${v}%`);
    }
    if (b.dayStartHour !== undefined) {
      const h = Math.round(Number(b.dayStartHour));
      if (!(h >= 0 && h <= 8)) throw new HttpError(400, "Day start hour must be between 0 and 8");
      setSetting("dayStartHour", h);
      audit(req.user, "settings.daystart", `business day starts at ${h}:00`);
    }
    if (b.deliveryFee !== undefined) {
      const v = Math.round(Number(b.deliveryFee) * 100) / 100;
      if (!(v >= 0 && v <= 100000)) throw new HttpError(400, "Delivery charge must be 0 or more");
      setSetting("deliveryFee", v);
      audit(req.user, "settings.deliveryfee", `delivery charge Rs ${v}`);
    }
    if (b.deliveryZones !== undefined) {
      if (!Array.isArray(b.deliveryZones) || b.deliveryZones.length > 30) throw new HttpError(400, "Delivery areas: send a list of at most 30");
      const seen = new Set(), clean = [];
      for (const z of b.deliveryZones) {
        const name = String(z && z.name || "").trim(), fee = Math.round(Number(z && z.fee) * 100) / 100;
        if (!name || name.length > 30) throw new HttpError(400, "Each delivery area needs a name (max 30 characters)");
        if (!(fee >= 0 && fee <= 100000)) throw new HttpError(400, `Delivery charge for "${name}" must be 0 or more`);
        if (seen.has(name.toLowerCase())) throw new HttpError(400, `"${name}" is listed twice`);
        seen.add(name.toLowerCase()); clean.push({ name, fee });
      }
      setSetting("deliveryZones", JSON.stringify(clean));
      audit(req.user, "settings.deliveryzones", clean.length ? clean.map((z) => `${z.name} Rs ${z.fee}`).join(", ") : "no delivery areas");
    }
    if (b.soldOutMode !== undefined) {
      if (!["warn", "block"].includes(b.soldOutMode)) throw new HttpError(400, "soldOutMode must be warn or block");
      setSetting("soldOutMode", b.soldOutMode);
      audit(req.user, "settings.soldout", b.soldOutMode === "block" ? "stop selling when an ingredient runs out" : "only warn when an ingredient runs out");
    }
    if (b.waiterOwnOnly !== undefined) {
      if (typeof b.waiterOwnOnly !== "boolean") throw new HttpError(400, "waiterOwnOnly must be true or false");
      setSetting("waiterOwnOnly", b.waiterOwnOnly ? "1" : "0");
      audit(req.user, "settings.waiterown", b.waiterOwnOnly ? "waiters see only their own orders" : "waiters see all orders");
    }
    res.json(allSettings());
  }));
  admin.get("/audit", wrap((req, res) => {
    const limit = Math.min(500, Math.max(1, parseInt(req.query.limit, 10) || 100));
    res.json(db.prepare("SELECT id, at, staff_name, action, detail FROM audit_log ORDER BY id DESC LIMIT ?").all(limit));
  }));

  return { auth, staff, admin };
}

module.exports = { ROLES, HttpError, authenticate, requireRole, verifyToken, audit, cashierMaxDiscountPct, deliveryFee, deliveryZones, approveWithManagerPin, checkStaffPin, getSetting, setSetting, routes };
