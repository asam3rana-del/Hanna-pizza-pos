// Pizza shop POS server: works on LAN only, no internet needed.
require("./logs").init();
const express = require("express");
const http = require("http");
const os = require("os");
const path = require("path");
const { WebSocketServer } = require("ws");
const db = require("./db");
const printer = require("./printer");
const backup = require("./backup");
const cloud = require("./cloud");
const events = require("./events");
const discovery = require("./discovery");
const auth = require("./auth");
const R = auth.requireRole;
const mountReports = require("./reports");
const mountExports = require("./exports");
const mountDelivery = require("./delivery");
const mountTables = require("./tables");
const mountReservations = require("./reservations");
const mountStock = require("./stock");

const PORT = process.env.PORT || 3000;
let discoverySocket = null;
const STATUSES = ["new", "preparing", "ready", "served", "completed", "cancelled"];
const TYPES = ["dine-in", "takeaway", "delivery"];

const app = express();
app.use(express.json({ limit: "3mb" }));      // slip pictures are sent as data
// Step 245: from the internet only order tracking, unless the manager opened the POS for staff (Online page)
const online = require("./online");
online.init({ getSetting: auth.getSetting, setSetting: auth.setSetting, audit: auth.audit });
app.use(online.guard);
app.use(express.static(path.join(__dirname, "public")));   // HTML pages are only the shell; all data needs a login

// health check for the start scripts / monitoring (no login, reveals nothing private)
const startedAt = Date.now();
app.get("/api/health", (req, res) => res.json({ ok: true, uptimeSeconds: Math.round((Date.now() - startedAt) / 1000) }));

// Step 129: the shop name only (Printers > Shop name), so the login and kitchen screens can show it before anyone is logged in.
// It is not secret: the Android app already gets it when it looks for the server.
require("./errlog").mountPublic(app, { auth });   // Step 265: screens report their errors (no login needed)
require("./logs").onError = (text) => require("./errlog").fromConsole(text);   // Step 265: every console.error goes into the error list
require("./logo").init(auth);
app.get("/api/shop/logo.png", (req, res) => require("./logo").servePng(req, res));   // Step 264 (no login)
app.get("/api/shop", (req, res) => { const l = require("./logo").get(); res.json({ name: String(printer.load().shopName || "").trim(), logo: l ? l.at : null }); });   // Step 264: logo = when it was set (for the picture's address), or null

// Step 238: license key + free trial (offline). Status needs no login (the login page and every screen can show "trial: N days left");
// it holds nothing secret. Only NEW orders stop when the trial / license is over; everything else keeps working.
const license = require("./license");
license.init({ get: auth.getSetting, set: auth.setSetting });
const licenseView = (s) => ({ state: s.state, canSell: s.canSell, daysLeft: s.daysLeft, message: s.message, installId: s.installId, shop: s.shop || "", expires: s.expires === undefined ? null : s.expires, sellerSetup: s.sellerSetup, seller: s.seller, clockBack: s.clockBack });
app.get("/api/license", (req, res) => res.json(licenseView(license.status())));
// Step 244: order tracking + the customer board (numbers only, no login)
const tracking = require("./tracking");
app.get("/api/board", (req, res) => res.json(tracking.board(today())));
// Step 245: the customer's tracking page (no login; the long random code in the link is the key)
app.get("/api/track/:code", (req, res) => {
  const v = tracking.publicView(req.params.code, String(printer.load().shopName || "").trim());
  if (!v) return res.status(404).json({ error: "Order not found. Check the link." });
  res.json(v);
});

// everything under /api needs a logged-in staff member, except /api/auth/* (login itself)
const authRoutes = auth.routes(express);
app.post("/api/auth/login", online.loginLock);   // Step 245: stricter lock for logins from the internet
app.use("/api/auth", authRoutes.auth);
app.use("/api", auth.authenticate);
app.use("/api/staff", authRoutes.staff);
app.use("/api/admin", authRoutes.admin);
app.use("/api", online.roleWall);                 // Step 245: a session used from the internet must fit the Online switch
// Step 245: Online page (manager): who may use the POS from the internet, and the public address for tracking links
app.get("/api/online", R("manager"), (req, res) => res.json({ ...online.settings(), seen: online.seen, here: online.fromInternet(req) }));
app.put("/api/online", R("manager"), (req, res) => {
  try {
    const before = online.settings(), s = online.save(req.body || {});
    auth.audit(req.user, "online.settings", `staff from internet: ${s.staff}; public address: ${s.publicUrl || "(none)"}`);
    if (before.staff === "off" && s.staff !== "off") auth.audit(req.user, "online.open", "POS opened for staff on the internet (" + s.staff + ")");
    res.json({ ...s, seen: online.seen });
  } catch (e) { bad(res, e.message, e.status || 400); }
});
// Step 245: the tracking link of one order (cashier / manager), to send to the customer
app.get("/api/orders/:id/track-link", R("cashier"), (req, res) => {
  const o = getOrder(Number(req.params.id));
  if (!o || !canSee(req, o)) return bad(res, "order not found", 404);
  const code = tracking.trackCode(o.id), base = online.settings().publicUrl;
  res.json({ code, url: base ? `${base}/track.html?t=${code}` : null, path: `/track.html?t=${code}` });
});
// Step 243: a rider login may only use the rider screen's routes (and log in / out). Several older routes (order list, order status)
// are open to every role, so this wall keeps riders out of everything else.
const RIDER_OK = /^\/api\/(rider(\/|$)|auth\/|shop$|license$)/;
app.use("/api", (req, res, next) => {
  if (req.user && req.user.role === "rider" && !RIDER_OK.test(String(req.originalUrl || req.url || "").split("?")[0])) return res.status(403).json({ error: "Riders can only use the rider screen" });
  next();
});
app.post("/api/license", R("manager"), (req, res) => {   // Step 238: the manager pastes the key from the seller
  const r = license.install(req.body && req.body.key);
  if (!r.ok) return bad(res, r.why);
  auth.audit(req.user, "license.key", `${r.status.state}${r.status.expires ? " until " + r.status.expires : ""} (${r.status.installId})`);
  res.json(licenseView(r.status));
});
app.post("/api/orders", (req, res, next) => {             // Step 238: no new orders after the trial / license (old orders, payments, reports still work)
  const s = license.status();
  if (!s.canSell) return res.status(402).json({ error: s.message, code: "license" });
  next();
});

const server = http.createServer(app);
const wss = new WebSocketServer({
  server, path: "/ws",
  verifyClient: (info, cb) => {                       // live updates only for logged-in devices
    const token = new URL(info.req.url, "http://x").searchParams.get("token");
    const u = auth.verifyToken(token);
    if (u) info.req.wsUser = { name: u.name, role: u.role };
    if (u && !online.wsAllowed(info.req, u)) return cb(false, 403, "Not open on the internet");   // Step 245
    u ? cb(true) : cb(false, 401, "Please log in");
  }
});

// ---------- helpers ----------
const pad = (n) => String(n).padStart(2, "0");
// "Business date": if the shop stays open past midnight, set the day to change later (Staff > Rules),
// e.g. 5 means orders until 04:59 still belong to the previous day.
function today() {
  const startHour = Number(auth.getSetting("dayStartHour", "0")) || 0;
  const d = new Date(Date.now() - startHour * 3600 * 1000);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
const nowIso = () => new Date().toISOString();

// Step 38: Staff > Rules "Waiters see only their own orders". Orders are matched by the name of the staff member who took them.
const waiterOwnOnly = () => auth.getSetting("waiterOwnOnly", "0") === "1";
const ownOnly = (req) => req.user.role === "waiter" && waiterOwnOnly();
const canSee = (req, order) => !ownOnly(req) || (order && order.created_by === req.user.name);

function broadcast(type, payload) {
  const msg = JSON.stringify({ type, data: payload });
  let slim = null;                                        // what a waiter gets for somebody else's order: only that something changed
  const strict = payload && payload.created_by !== undefined && waiterOwnOnly();
  wss.clients.forEach((c) => {
    if (c.readyState !== 1) return;
    if (c.user && c.user.role === "rider") return;          // Step 243: riders get no live copy of every order (their screen asks for its own)
    if (strict && c.user && c.user.role === "waiter" && payload.created_by !== c.user.name) c.send(slim || (slim = JSON.stringify({ type, data: { id: payload.id } })));
    else c.send(msg);
  });
}

const r2 = (n) => Math.round(Number(n) * 100) / 100;
const METHODS = ["cash", "card", "easypaisa", "bank"];

// money per payment method for one order: tendered (handed over), applied (sale money), refunded, net (applied - refunded)
function paySummary(id) {
  const m = new Map();
  const row = (method) => { if (!m.has(method)) m.set(method, { method, tendered: 0, applied: 0, refunded: 0, net: 0 }); return m.get(method); };
  db.prepare("SELECT method, SUM(tendered) t, SUM(applied) a FROM payments WHERE order_id = ? GROUP BY method").all(id)
    .forEach((p) => { const r = row(p.method); r.tendered = r2(p.t); r.applied = r2(p.a); });
  db.prepare("SELECT method, SUM(amount) a FROM refunds WHERE order_id = ? GROUP BY method").all(id)
    .forEach((p) => { row(p.method).refunded = r2(p.a); });
  return [...m.values()].map((r) => ({ ...r, net: r2(r.applied - r.refunded) }));
}
const netPaid = (id) => paySummary(id).reduce((s, p) => s + p.net, 0);

// Step 258: lines in "pizza, then what belongs to it" order (an extra added later to an old pizza is stored last but shown under it).
// Kitchen screen, slips, bill and delivery all print in this order.
function treeOrder(rows) {
  const ids = new Set(rows.map((r) => r.id)), kids = new Map();
  for (const r of rows) if (r.parent_id && ids.has(r.parent_id)) { const k = kids.get(r.parent_id) || []; k.push(r); kids.set(r.parent_id, k); }
  const out = [], walk = (r) => { out.push(r); for (const c of (kids.get(r.id) || []).sort((a, b) => (b.part - a.part) || a.id - b.id)) walk(c); };
  for (const r of rows) if (!r.parent_id || !ids.has(r.parent_id)) walk(r);
  return out;
}
function getOrder(id) {
  const order = db.prepare("SELECT * FROM orders WHERE id = ?").get(id);
  if (!order) return null;
  order.items = treeOrder(db.prepare("SELECT * FROM order_items WHERE order_id = ? ORDER BY id").all(id));
  try { order.kitchen_changes = order.kitchen_changes ? JSON.parse(order.kitchen_changes) : []; } catch { order.kitchen_changes = []; }
  order.pay_summary = paySummary(id);
  const lastPay = db.prepare("SELECT at, staff FROM payments WHERE order_id = ? ORDER BY id DESC LIMIT 1").get(id);   // receipt: "Paid At" / "Paid By"
  order.paid_at = lastPay ? lastPay.at : null; order.paid_by = lastPay ? lastPay.staff : null;
  order.payers = db.prepare("SELECT payer, SUM(applied) amount, GROUP_CONCAT(DISTINCT method) methods FROM payments WHERE order_id = ? AND payer IS NOT NULL GROUP BY payer ORDER BY MIN(id)").all(id)
    .map((p) => ({ payer: p.payer, amount: r2(p.amount), methods: String(p.methods || "").split(",") }));
  try { order.split = order.split_cfg ? JSON.parse(order.split_cfg) : null; } catch { order.split = null; }
  // Step 43: the customer's standing note (Step 42) travels with a delivery order, read live, so the rider slip and the delivery board show it
  order.customer_note = "";
  if (order.type === "delivery" && order.phone) {
    const d = String(order.phone).replace(/\D/g, "");
    const n = d.length >= 7 ? db.prepare("SELECT note FROM customer_notes WHERE phone_key = ?").get(d.slice(-10)) : null;
    if (n) order.customer_note = n.note;
  }
  return order;
}

const bad = (res, msg, code = 400) => res.status(code).json({ error: msg });
const badErr = (res, e) => res.status(e.status || 400).json({ error: e.message, ...(e.code ? { code: e.code } : {}) });   // keeps the "stock" code so the screen can offer the manager override
const canOverrideStock = (req) => req.user.role === "manager" && req.body?.override_stock === true;
const pricesOk = (prices) => Array.isArray(prices) && prices.length > 0 &&
  prices.every((p) => Number.isFinite(Number(p.price)) && Number(p.price) >= 0 && String(p.price).trim() !== "");

// ---------- MENU ----------
app.get("/api/menu", (req, res) => {
  // ?all=1 also returns hidden items (used by the menu editor)
  const items = db.prepare(`SELECT * FROM menu_items ${req.query.all ? "" : "WHERE active = 1"} ORDER BY category, name`).all();
  const prices = db.prepare("SELECT * FROM menu_prices").all();
  items.forEach((i) => (i.prices = prices.filter((p) => p.item_id === i.id)));
  const parts = db.prepare("SELECT deal_id, item_name, category, size, qty FROM deal_parts ORDER BY deal_id, pos, id").all();   // Step 241
  items.forEach((i) => { const ps = parts.filter((p) => p.deal_id === i.id).map(({ deal_id, ...p }) => p); if (ps.length) i.parts = ps; });
  res.json(items);
});

// body: { name, category, prices: [{size, price}] }
app.post("/api/menu", R("manager"), (req, res) => {
  const { name, category = "Pizza", prices } = req.body || {};
  const nameUr = String(req.body?.name_ur ?? "").trim().slice(0, 60) || null;
  if (!name || !String(name).trim()) return bad(res, "name is required");
  if (!pricesOk(prices)) return bad(res, "every size needs a valid price");
  const create = db.transaction(() => {
    const id = db.prepare("INSERT INTO menu_items (name, category, name_ur) VALUES (?, ?, ?)").run(name, category, nameUr).lastInsertRowid;
    const ins = db.prepare("INSERT INTO menu_prices (item_id, size, price) VALUES (?, ?, ?)");
    prices.forEach((p) => ins.run(id, p.size || "Regular", Number(p.price)));
    return id;
  });
  const newId = create();
  auth.audit(req.user, "menu.add", name);
  res.status(201).json({ id: newId });
  broadcast("menu_changed", {});
});

app.put("/api/menu/:id", R("manager"), (req, res) => {
  const id = Number(req.params.id);
  const { name, category, prices, active } = req.body || {};
  const item = db.prepare("SELECT * FROM menu_items WHERE id = ?").get(id);
  if (!item) return bad(res, "item not found", 404);
  if (prices !== undefined && !pricesOk(prices)) return bad(res, "every size needs a valid price");
  if (name !== undefined && !String(name).trim()) return bad(res, "name is required");
  db.transaction(() => {
    db.prepare("UPDATE menu_items SET name = ?, category = ?, active = ?, name_ur = ? WHERE id = ?").run(
      name ?? item.name, category ?? item.category, active === undefined ? item.active : active ? 1 : 0,
      req.body?.name_ur === undefined ? item.name_ur : String(req.body.name_ur ?? "").trim().slice(0, 60) || null, id
    );
    if (Array.isArray(prices)) {
      db.prepare("DELETE FROM menu_prices WHERE item_id = ?").run(id);
      const ins = db.prepare("INSERT INTO menu_prices (item_id, size, price) VALUES (?, ?, ?)");
      prices.forEach((p) => ins.run(id, p.size || "Regular", Number(p.price)));
    }
  })();
  auth.audit(req.user, "menu.edit", `${name ?? item.name}${active === undefined ? "" : active ? " shown" : " hidden"}`);
  res.json({ ok: true });
  broadcast("menu_changed", {});
});

// Step 241: set what a deal holds. body: { parts: [{ item_name } | { category }, size, qty] }; an empty list makes it a normal item again.
app.put("/api/menu/:id/parts", R("manager"), (req, res) => {
  const id = Number(req.params.id);
  const item = db.prepare("SELECT * FROM menu_items WHERE id = ?").get(id);
  if (!item) return bad(res, "item not found", 404);
  const raw = req.body && req.body.parts;
  if (!Array.isArray(raw)) return bad(res, "parts must be a list");
  if (raw.length && isExtrasCat(item.category)) return bad(res, "An extra can not be a deal");
  const list = [];
  try {
    for (const p of raw) {
      const size = String((p && p.size) || "Regular").trim() || "Regular", qty = Number(p && p.qty === undefined ? 1 : p && p.qty);
      if (!Number.isInteger(qty) || qty < 1 || qty > 10) throw new Error("Each part needs a quantity from 1 to 10");
      const nm = String((p && p.item_name) || "").trim(), cat = String((p && p.category) || "").trim();
      if (!!nm === !!cat) throw new Error("Each part is either one item or a category to choose from");
      if (nm) {
        const m = db.prepare("SELECT m.id, m.name, m.category FROM menu_items m JOIN menu_prices pr ON pr.item_id = m.id WHERE m.name = ? AND m.active = 1 AND pr.size = ? LIMIT 1").get(nm, size);
        if (!m) throw new Error(`${nm} (${size}) is not on the menu`);
        if (m.id === id || isExtrasCat(m.category) || isDealsCat(m.category) || dealPartsOf(m.id).length) throw new Error(`${nm} can not be a part of a deal`);
        list.push({ item_name: m.name, category: null, size, qty });
      } else {
        if (isExtrasCat(cat) || isDealsCat(cat)) throw new Error(`${cat} can not be chosen inside a deal`);
        const n = db.prepare("SELECT COUNT(*) n FROM menu_items m JOIN menu_prices pr ON pr.item_id = m.id WHERE lower(trim(m.category)) = lower(?) AND m.active = 1 AND pr.size = ? AND m.id != ?").get(cat, size, id).n;
        if (!n) throw new Error(`No ${cat} item on the menu has the size ${size}`);
        list.push({ item_name: null, category: cat, size, qty });
      }
    }
    if (list.reduce((a, p) => a + p.qty, 0) > 20) throw new Error("A deal can hold at most 20 pieces");
  } catch (e) { return bad(res, e.message); }
  db.transaction(() => {
    db.prepare("DELETE FROM deal_parts WHERE deal_id = ?").run(id);
    const ins = db.prepare("INSERT INTO deal_parts (deal_id, pos, item_name, category, size, qty) VALUES (?, ?, ?, ?, ?, ?)");
    list.forEach((p, i) => ins.run(id, i, p.item_name, p.category, p.size, p.qty));
  })();
  auth.audit(req.user, "menu.deal", `${item.name}: ${list.map((p) => `${p.qty}x ${p.item_name || "any " + p.category} (${p.size})`).join(", ") || "(not a deal any more)"}`);
  res.json({ ok: true, parts: list });
  broadcast("menu_changed", {});
});

// Step 240: which menu categories the cashier screen offers extras for (default "Pizza"), as a list of names
const extrasFor = () => { try { const v = JSON.parse(auth.getSetting("extrasFor", '["Pizza"]')); return Array.isArray(v) ? v.map(String) : ["Pizza"]; } catch { return ["Pizza"]; } };
app.get("/api/extras-for", (req, res) => res.json({ categories: extrasFor(), half: halfSettings() }));   // Step 242: + half & half settings
app.put("/api/half-half", R("manager"), (req, res) => {   // Step 242: { categories: "Pizza", price: "higher" | "average" }
  const raw = req.body && req.body.categories;
  const list = (Array.isArray(raw) ? raw : String(raw ?? "").split(",")).map((x) => String(x || "").trim()).filter((x) => x && !isExtrasCat(x) && !isDealsCat(x)).slice(0, 20);
  const uniq = []; for (const x of list) if (!uniq.some((u) => u.toLowerCase() === x.toLowerCase())) uniq.push(x.slice(0, 40));
  const price = req.body && req.body.price === "average" ? "average" : "higher";
  auth.setSetting("halfFor", JSON.stringify(uniq)); auth.setSetting("halfPrice", price);
  auth.audit(req.user, "menu.halfHalf", `${uniq.join(", ") || "(off)"}; price: ${price}`);
  res.json(halfSettings());
  broadcast("menu_changed", {});
});
app.put("/api/extras-for", R("manager"), (req, res) => {
  const raw = req.body && req.body.categories;
  const list = (Array.isArray(raw) ? raw : String(raw || "").split(",")).map((x) => String(x || "").trim()).filter((x) => x && !isExtrasCat(x)).slice(0, 20);
  const uniq = []; for (const x of list) if (!uniq.some((u) => u.toLowerCase() === x.toLowerCase())) uniq.push(x.slice(0, 40));
  auth.setSetting("extrasFor", JSON.stringify(uniq));
  auth.audit(req.user, "menu.extrasFor", uniq.join(", ") || "(none)");
  res.json({ categories: uniq });
  broadcast("menu_changed", {});
});

// soft delete so old orders stay intact
app.delete("/api/menu/:id", R("manager"), (req, res) => {
  db.prepare("UPDATE menu_items SET active = 0 WHERE id = ?").run(Number(req.params.id));
  auth.audit(req.user, "menu.hide", "item #" + Number(req.params.id));
  res.json({ ok: true });
  broadcast("menu_changed", {});
});

function clearKitchenFlags(id) {
  db.prepare("UPDATE order_items SET fresh = 0 WHERE order_id = ? AND fresh = 1").run(id);
  db.prepare("UPDATE orders SET kitchen_changes = NULL WHERE id = ?").run(id);
}

// ---------- ORDERS ----------
// body: { type, table_no, customer_name, phone, address, note, discount,
//         items: [{ name, size, qty, unit_price, note }] }
// (unit_price is optional: if omitted it is looked up from the menu)
app.post("/api/orders", R("waiter", "cashier"), (req, res) => {
  const b = req.body || {};
  const type = b.type || "dine-in";
  if (!TYPES.includes(type)) return bad(res, "type must be one of " + TYPES.join(", "));
  if (!Array.isArray(b.items) || !b.items.length) return bad(res, "items[] required");
  if (type === "delivery" && (!b.phone || !b.address)) return bad(res, "delivery needs phone and address");
  if (type === "dine-in" && tablesApi.configured()) {                       // a table list exists: the table must be one of them
    const tname = tablesApi.canonical(b.table_no);
    if (!tname) return bad(res, "Choose a table from the list");
    b.table_no = tname;
  }

  const priceLookup = db.prepare(
    `SELECT p.price FROM menu_prices p JOIN menu_items i ON i.id = p.item_id
     WHERE i.name = ? AND p.size = ? LIMIT 1`
  );

  const urLookup = db.prepare("SELECT name_ur FROM menu_items WHERE name = ? AND name_ur IS NOT NULL LIMIT 1");
  let orderId, sold = [];
  try {
    orderId = db.transaction(() => {
      const lines = b.items.map((it) => {
        const qty = Math.max(1, parseInt(it.qty, 10) || 1);
        if (it.half !== undefined && it.half !== null) {                   // Step 242: half & half
          if (qty > 999) throw new auth.HttpError(400, `Quantity ${qty} is too big (typing mistake?)`);
          const h = halfLine(it), extras = extraLines(it.extras, h.size, h.name);
          options.check(options.categoryOf(h.parts[0].name), extras, lineLabel(h.name, h.size), h.size);   // Step 256: must-choose groups
          return { name: h.name, size: h.size, qty, unit: h.unit, total: h.unit * qty, note: it.note || null, ur: null, extras, parts: h.parts };
        }
        if (!String(it.name || "").trim()) throw new auth.HttpError(400, "Every item needs a name");
        if (qty > 999) throw new auth.HttpError(400, `Quantity ${qty} for ${it.name} is too big (typing mistake?)`);
        // Step 239 (bug fix): the menu price always wins. Before, a price sent by the screen was taken as it is,
        // so anyone could sell a Rs 1,400 pizza for Rs 1 without it showing as a discount. A price is only taken
        // for an item that is NOT on the menu, and only from the cashier / manager.
        let unit = priceLookup.get(it.name, it.size || "Regular")?.price;
        if (unit === undefined) unit = offMenuPrice(it, req.user.role);
        unit = Number(unit);
        const parts = dealLines(it.name, it.parts, it.size || "Regular");   // Step 241
        if (parts.length && Array.isArray(it.extras) && it.extras.length) throw new auth.HttpError(400, `Extras can not be added to the deal ${it.name} itself`);
        const extras = extraLines(it.extras, it.size || "Regular", it.name);   // Step 240
        if (!parts.length) options.check(options.categoryOf(it.name), extras, lineLabel(it.name, it.size || "Regular"), it.size || "Regular");   // Step 256
        return { name: it.name, size: it.size || null, qty, unit, total: unit * qty, note: it.note || null, ur: urLookup.get(it.name)?.name_ur || null, extras, parts };
      });
      const subtotal = lines.reduce((s, l) => s + l.total + l.extras.reduce((a, e) => a + e.unit * l.qty, 0) + partExtrasEach(l.parts) * l.qty, 0);
      const wanted = Math.max(0, Number(b.discount) || 0);
      if (wanted > 0 && req.user.role === "waiter") throw new auth.HttpError(403, "Waiters cannot give a discount. Ask the cashier.");
      if (wanted > 0 && req.user.role === "cashier") {
        const max = auth.cashierMaxDiscountPct();
        if (wanted > (subtotal * max) / 100 + 0.001) throw new auth.HttpError(403, `Discount above ${max}% needs a manager`);
      }
      const discount = Math.min(wanted, subtotal);
      const zone = type === "delivery" ? zoneFor(b.delivery_zone) : null;
      const fee = type === "delivery" ? feeFor(b.delivery_fee, zone ? zone.fee : auth.deliveryFee(), req.user.role) : 0;
      const date = today();
      const orderNo = db.prepare("SELECT COALESCE(MAX(order_no), 0) + 1 n FROM orders WHERE order_date = ?").get(date).n;
      const ts = nowIso();

      const id = db.prepare(
        `INSERT INTO orders (order_no, order_date, type, table_no, customer_name, phone, address,
           status, subtotal, discount, total, note, created_at, updated_at, created_by, delivery_fee, delivery_zone)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'new', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(orderNo, date, type, b.table_no || null, b.customer_name || null, b.phone || null,
            b.address || null, subtotal, discount, subtotal - discount + fee, b.note || null, ts, ts, req.user.name, fee, zone ? zone.name : null).lastInsertRowid;

      const ins = db.prepare(
        `INSERT INTO order_items (order_id, item_name, name_ur, size, qty, unit_price, line_total, note)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      );
      const insX = db.prepare("INSERT INTO order_items (order_id, item_name, name_ur, size, qty, unit_price, line_total, note, parent_id) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)");
      const insP = db.prepare("INSERT INTO order_items (order_id, item_name, name_ur, size, qty, unit_price, line_total, note, parent_id, part, share) VALUES (?, ?, ?, ?, ?, 0, 0, NULL, ?, 1, ?)");
      lines.forEach((l) => {
        const pid = Number(ins.run(id, l.name, l.ur, l.size, l.qty, l.unit, l.total, l.note).lastInsertRowid);
        for (const pt of l.parts) {
          const ptId = Number(insP.run(id, pt.name, pt.ur, pt.size, pt.per * l.qty, pid, pt.share || 1).lastInsertRowid);   // Step 241: the deal's parts, price 0 (242: halves 0.5)
          for (const e of pt.extras || []) insX.run(id, e.name, e.ur, e.size, pt.per * l.qty, e.unit, e.unit * pt.per * l.qty, ptId);   // Step 257: crust / extras of a pizza in a deal, under it
        }
        for (const e of l.extras) insX.run(id, e.name, e.ur, e.size, l.qty, e.unit, e.unit * l.qty, pid);   // Step 240: after its pizza (and its halves)
      });
      const dReason = discount > 0 ? String(b.discount_reason || "").replace(/\s+/g, " ").trim().slice(0, 60) : "";   // Step 60
      if (dReason) db.prepare("UPDATE orders SET discount_reason = ? WHERE id = ?").run(dReason, id);
      sold = stockApi.assertEnough(id, { create: true, override: canOverrideStock(req) });   // sold-out rule (Step 22): refuses and rolls back
      stockApi.sync(id, { create: true, staff: req.user.name });   // take the ingredients out of stock
      return id;
    })();
  } catch (e) {
    return badErr(res, e);
  }

  stockApi.notify();
  const order = getOrder(orderId);
  tracking.trackCode(orderId);   // Step 245: the customer's tracking link exists from the start
  tracking.log(orderId, "created", req.user.name, `${order.type}${order.table_no ? " table " + order.table_no : ""} Rs ${order.total}`);   // Step 244
  auth.audit(req.user, "order.create", `#${order.order_no} ${order.type} Rs ${order.total}${order.discount ? " (discount " + order.discount + (order.discount_reason ? ": " + order.discount_reason : "") + ")" : ""}`);
  if (sold.length) auth.audit(req.user, "stock.override", `#${order.order_no} sold although stock is short: ${stockApi.shortText(sold)}`);
  res.status(201).json(order);
  broadcast("order_new", order); // kitchen screen/printer picks this up instantly
  // phones of the cashier / manager are told about a new order (Android app, Step 23)
  events.push({ type: "order_new", order_id: orderId, order_no: order.order_no, order_type: order.type, table_no: order.table_no || null, created_by: order.created_by || null,
    item_count: (order.items || []).reduce((a, i) => a + (Number(i.qty) || 0), 0) });

  // automatic thermal printing (errors are logged, they never block the order)
  const cfg = printer.load();
  // in "pictures" mode (Urdu slips) the cashier/waiter screen draws and sends the slip itself
  if (cfg.slipMode !== "image") {
    if (cfg.autoKitchen && cfg.kitchen.ip) printer.printOrder(order, "kitchen").catch((e) => console.error("Kitchen print:", e.message));
    if (cfg.autoReceipt && cfg.receipt.ip) printer.printOrder(order, "receipt").catch((e) => console.error("Receipt print:", e.message));
  }
});

// ?status=new,preparing  &date=YYYY-MM-DD (default today)  &all=1 (all dates)
app.get("/api/orders", (req, res) => {
  const where = [];
  const args = [];
  if (ownOnly(req)) { where.push("created_by = ?"); args.push(req.user.name); }
  if (!req.query.all) { where.push("order_date = ?"); args.push(req.query.date || today()); }
  if (req.query.status) {
    const list = String(req.query.status).split(",").filter((s) => STATUSES.includes(s));
    if (list.length) { where.push(`status IN (${list.map(() => "?").join(",")})`); args.push(...list); }
  }
  const sql = `SELECT id FROM orders ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY id DESC`;
  res.json(db.prepare(sql).all(...args).map((r) => getOrder(r.id)));
});

// Step 39: a regular customer: type the phone number and the name, address and area of the last order come back.
// Matches on the last 10 digits (0300-1234567, +92 300 1234567 and 03001234567 are the same number). Cancelled orders are ignored.
// A waiter under the "own orders" rule only gets customers from their own orders.
// Step 41: also returns `usual`, the items of the customer's last order.
app.get("/api/customers/lookup", R("waiter", "cashier"), (req, res) => {
  const digits = String(req.query.phone || "").replace(/\D/g, "");
  if (digits.length < 7) return res.json({ found: false });
  const key = digits.slice(-10), tail = digits.slice(-7);
  const args = ["%" + tail.split("").join("%") + "%"];
  let sql = "SELECT id, order_no, type, customer_name, phone, address, delivery_zone, total, created_at FROM orders WHERE status != 'cancelled' AND phone LIKE ?";
  if (ownOnly(req)) { sql += " AND created_by = ?"; args.push(req.user.name); }
  const rows = db.prepare(sql + " ORDER BY id DESC LIMIT 400").all(...args).filter((o) => String(o.phone).replace(/\D/g, "").slice(-10) === key);
  const noteRow = db.prepare("SELECT note FROM customer_notes WHERE phone_key = ?").get(key);
  const note = noteRow ? noteRow.note : "";
  let loyaltyCard = null; try { loyaltyCard = loyalty.card(req.query.phone); } catch {}   // Step 250
  if (!rows.length) return res.json({ found: false, note: ownOnly(req) ? "" : note, loyalty: loyaltyCard });   // a waiter under the "own orders" rule only sees notes of their own customers
  const pick = (f) => rows.find((o) => o[f] && String(o[f]).trim());
  const last = rows[0];
  // Step 41: what the customer ordered last time (the newest order that has items), for the "Same as last time" button
  const itemSql = db.prepare("SELECT item_name, size, qty, note FROM order_items WHERE order_id = ? AND qty > 0 AND parent_id IS NULL ORDER BY id");   // Step 241: not the extras / deal parts (they come with their line)
  let usual = [], usualOrder = null;
  for (const o of rows.slice(0, 10)) {
    const its = itemSql.all(o.id);
    if (its.length) { usual = its.slice(0, 30).map((i) => ({ name: i.item_name, size: i.size || "Regular", qty: i.qty, note: i.note || "" })); usualOrder = o.order_no; break; }
  }
  res.json({ found: true, name: pick("customer_name")?.customer_name || "", address: pick("address")?.address || "", zone: pick("address")?.delivery_zone || "",
    orders: rows.length, last: { order_no: last.order_no, type: last.type, total: last.total, at: last.created_at }, usual, usualOrder, note, loyalty: loyaltyCard });
});

// Step 44: Customers screen (cashier or manager): search by name, phone digits or note text. At most 50 rows, `total` says how many matched.
// Step 46: optional `sort` (recent | orders | spent) and `lapsed` (days: only customers not seen for more than that many days).
app.get("/api/customers", R("cashier"), (req, res) => res.json(require("./customers").search(req.query.q, { sort: req.query.sort, lapsedDays: req.query.lapsed, owesOnly: req.query.lapsed === "owes", today: today() })));

// Step 48: the list on the Customers screen (same search, sort and filter) as a CSV for Excel. Cashier or manager. Reads only, but is written to the activity log.
app.get("/api/customers/export", R("cashier"), (req, res) => {
  const r = require("./customers").search(req.query.q, { sort: req.query.sort, lapsedDays: req.query.lapsed, owesOnly: req.query.lapsed === "owes", today: today(), all: true });
  const rows = r.customers.slice(0, 5000).map((c) => [c.name, c.phone, c.orders, c.spent, c.last || "", c.note, c.owes || 0]);
  auth.audit(req.user, "customers.export", `${rows.length} customers`);
  res.set({ "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="customers-${today()}.csv"`, "Cache-Control": "no-store" });
  res.send(mountExports.toCsv(["Name", "Phone", "Orders", "Spent", "Last order", "Note", "Owes"], rows));   // Step 90: Owes = unpaid money
});

// Step 45: a customer's last 5 orders (cashier or manager), shown when a card on the Customers screen is opened.
app.get("/api/customers/orders", R("cashier"), (req, res) => res.json({ orders: require("./customers").recent(req.query.phone) }));

// Step 42: standing note for a customer (cashier or manager). An empty note removes it. Max 200 characters.
app.put("/api/customers/note", R("cashier"), (req, res) => {
  const digits = String((req.body || {}).phone || "").replace(/\D/g, "");
  if (digits.length < 7) return bad(res, "Write a phone number of at least 7 digits first");
  const key = digits.slice(-10);
  const note = String((req.body || {}).note || "").replace(/\s+/g, " ").trim();
  if (note.length > 200) return bad(res, "Note is too long (200 characters at most)");
  if (!note) db.prepare("DELETE FROM customer_notes WHERE phone_key = ?").run(key);
  else db.prepare(`INSERT INTO customer_notes (phone_key, note, updated_by, updated_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(phone_key) DO UPDATE SET note = excluded.note, updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
    .run(key, note, req.user.name, new Date().toISOString());
  auth.audit(req.user, note ? "customer.note" : "customer.note.clear", "…" + key.slice(-4) + (note ? ": " + note : ""));
  res.json({ ok: true, note });
});

app.get("/api/orders/:id", (req, res) => {
  const o = getOrder(Number(req.params.id));
  o && canSee(req, o) ? res.json(o) : bad(res, "order not found", 404);
});

// body: { status }  (kitchen: preparing/ready, waiter: served, cashier: completed/cancelled)
app.patch("/api/orders/:id/status", (req, res) => {
  const id = Number(req.params.id);
  const { status } = req.body || {};
  const cReason = String((req.body || {}).reason || "").replace(/\s+/g, " ").trim().slice(0, 60);   // Step 61 (used only when cancelling)
  if (!STATUSES.includes(status)) return bad(res, "status must be one of " + STATUSES.join(", "));
  const cur = db.prepare("SELECT order_no, status, paid, total, created_by FROM orders WHERE id = ?").get(id);
  if (!cur || !canSee(req, cur)) return bad(res, "order not found", 404);
  const role = req.user.role;
  const allowed = { kitchen: ["new", "preparing", "ready", "served"], waiter: ["served"], cashier: ["served", "completed", "cancelled"] }[role];   // Step 125: kitchen may set "new", but only as an Undo of "Start cooking" (next line)
  if (role !== "manager" && !(allowed || []).includes(status)) return bad(res, "Your role cannot set this status", 403);
  if (role === "kitchen" && status === "new" && cur.status !== "preparing") return bad(res, "Your role cannot set this status", 403);
  if (role !== "manager" && cur.status === "cancelled") return bad(res, "This order is cancelled", 403);
  if (role === "kitchen" && cur.status === "completed") return bad(res, "This order is already finished (paid and handed over)", 400);   // Step 268
  if (status === "cancelled" && cur.paid > 0 && role !== "manager") return bad(res, "Only a manager can cancel a paid order", 403);
  if (status === "completed" && cur.paid < cur.total && role !== "manager") return bad(res, "Order is not fully paid yet", 400);
  // Step 268: an order still in the kitchen (New / Cooking) cannot be marked Served / Completed by staff, or it disappears
  // from the kitchen screen before it is cooked. The kitchen marks it Ready first (a manager can still force it).
  if ((status === "served" || status === "completed") && ["new", "preparing"].includes(cur.status) && role !== "manager")
    return bad(res, "The kitchen has not finished this order yet. It must be Ready first.", 400);
  if (status === "cancelled") {
    const ds = db.prepare("SELECT delivery_status ds FROM orders WHERE id = ?").get(id).ds;
    if (ds === "out" || ds === "delivered") return bad(res, ds === "out" ? "The order is out for delivery. Mark it Failed first." : "The order was delivered and cannot be cancelled.", 400);
    const held = netPaid(id);
    if (held > 0.001) return bad(res, `Customer paid Rs ${r2(held)}. A manager must use "Refund" (with cancel) to cancel this order.`, 400);
  }
  db.transaction(() => {
    // Step 268: an order that was paid before it was cooked is finished once it is served / handed over
    const finalStatus = status === "served" && cur.paid >= cur.total - 0.004 && cur.total > 0 ? "completed" : status;
    db.prepare("UPDATE orders SET status = ?, updated_at = ? WHERE id = ?").run(finalStatus, nowIso(), id);
    if (status === "cancelled" && cReason) db.prepare("UPDATE orders SET cancel_reason = ? WHERE id = ?").run(cReason, id);   // Step 61
    if (status === "ready") db.prepare("UPDATE orders SET ready_at = ? WHERE id = ? AND ready_at IS NULL").run(nowIso(), id);   // Step 53: first Ready only
    // cancelled before the kitchen started: the food was not made, so the stock comes back
    if (status === "cancelled" && cur.status === "new") stockApi.sync(id, { restore: true, staff: req.user.name });
  })();
  stockApi.notify();
  if (status === "preparing" || status === "ready") clearKitchenFlags(id);   // kitchen has acted, so it has seen the changes
  if (status !== cur.status) tracking.log(id, status, req.user.name, status === "cancelled" ? cReason || null : null);   // Step 244
  auth.audit(req.user, "order.status", `#${cur.order_no} ${cur.status} -> ${status}${status === "cancelled" && cReason ? " (" + cReason + ")" : ""}`);
  const order = getOrder(id);
  res.json(order);
  broadcast("order_updated", order);
  if (status === "ready" && cur.status !== "ready") {               // waiters' phones are told (Android app, Step 16c)
    events.push({ type: "order_ready", order_id: id, order_no: cur.order_no, order_type: order.type, table_no: order.table_no || null, created_by: order.created_by || null,
      rider_id: order.type === "delivery" && order.delivery_status === "assigned" ? order.rider_id : null });   // Step 260: the rider waiting for it hears too
  }
  if (status === "cancelled" && cur.status !== "cancelled" && order.type === "delivery" && order.rider_id && order.delivery_status === "assigned")   // Step 260: tell the rider not to go
    events.push({ type: "rider_cancelled", rider_only: true, rider_id: order.rider_id, order_id: id, order_no: cur.order_no });
});

// ---------- EDIT AN ORDER AFTER IT WAS PLACED ----------
// body: { items: [{ id?, name, size, qty, unit_price?, note }], table_no?, customer_name?, phone?, address?, note?, discount? }
// The items list is the full new list: a line with an "id" is an existing line, a line without one is new,
// and an existing line that is missing (or has qty 0) is removed.
// Waiters may only add items / change notes; reducing or removing needs a cashier or manager.
const EDITABLE = ["new", "preparing", "ready", "served"];
// delivery charge: the shop's default unless the cashier/manager sets another amount; waiters cannot change it
// Step 27: the delivery area a request names, as {name, fee} from the shop's list (null = none / standard charge)
function zoneFor(name) {
  const n = String(name ?? "").trim();
  if (!n) return null;
  const z = auth.deliveryZones().find((x) => x.name.toLowerCase() === n.toLowerCase());
  if (!z) throw new auth.HttpError(400, `Delivery area "${n}" is not in the list`);
  return z;
}
function feeFor(wanted, def, role) {
  if (wanted === undefined || wanted === null || wanted === "") return def;
  const v = Math.round(Number(wanted) * 100) / 100;
  if (!(v >= 0 && v <= 100000)) throw new auth.HttpError(400, "Delivery charge must be 0 or more");
  if (Math.abs(v - def) > 0.001 && role === "waiter") throw new auth.HttpError(403, "Waiters cannot change the delivery charge. Ask the cashier.");
  return v;
}
// Step 240: extras / toppings. A menu item in the category "Extras" (any case) is an extra: it has its own prices per size and its own
// recipe, so stock, cost and profit work as for any item. An order line may carry extras: [{ name }] -> each becomes its own line
// with parent_id = the pizza line, the SAME quantity as the pizza, and the extra's price for the pizza's size (or its Regular price).
// The setting "extrasFor" says for which menu categories the cashier screen offers extras (default "Pizza").
const isExtrasCat = (c) => String(c || "").trim().toLowerCase() === "extras";
const options = require("./options");   // Step 256: must-choose groups (Crust...)
function extraLines(list, parentSize, parentName) {
  if (list === undefined || list === null) return [];
  if (!Array.isArray(list)) throw new auth.HttpError(400, "extras must be a list");
  if (list.length > 12) throw new auth.HttpError(400, `Too many extras on ${parentName}`);
  const find = db.prepare("SELECT id, name, name_ur, category FROM menu_items WHERE name = ? AND active = 1 ORDER BY id DESC LIMIT 1");
  const priceOf = db.prepare("SELECT size, price FROM menu_prices WHERE item_id = ? AND size = ?");
  const seen = new Set();
  return list.map((x) => {
    const name = String((x && x.name) || "").trim();
    const m = name ? find.get(name) : null;
    if (!m || !isExtrasCat(m.category)) throw new auth.HttpError(400, `"${name || "?"}" is not an extra on the menu`);
    if (seen.has(m.name.toLowerCase())) throw new auth.HttpError(400, `${m.name} is twice on ${parentName}`);
    seen.add(m.name.toLowerCase());
    const p = priceOf.get(m.id, parentSize || "Regular") || priceOf.get(m.id, "Regular");
    if (!p) throw new auth.HttpError(400, `${m.name} has no price for ${parentSize || "Regular"} (and no Regular price)`);
    return { name: m.name, ur: m.name_ur || null, size: p.size, unit: p.price };
  });
}
const extrasText = (ex) => (ex && ex.length ? " + " + ex.map((e) => e.name).join(" + ") : "");

// Step 241: deals / combos. A menu item with deal parts (Menu editor > Deal contents) is a deal: its own price is the deal price,
// and it holds parts: a fixed item ("1.5L Drink") or "any item of a category" in a size ("any Pizza, Medium"), each with a quantity.
// In an order the deal is one line; every part is its own line under it (parent_id, part = 1, price 0) so stock and cost
// come from the real items, and the profit report puts that cost on the deal.
const isDealsCat = (c) => String(c || "").trim().toLowerCase() === "deals";
const dealPartsOf = (itemId) => db.prepare("SELECT item_name, category, size, qty FROM deal_parts WHERE deal_id = ? ORDER BY pos, id").all(itemId);
// slots: one per piece the customer gets (qty 2 = two slots, so two different pizzas can be chosen)
const dealSlots = (parts) => parts.flatMap((p) => Array.from({ length: p.qty }, () => ({ item_name: p.item_name, category: p.category, size: p.size })));
function dealLines(name, picks, dealSize) {
  const it = db.prepare("SELECT id, category FROM menu_items WHERE name = ? AND active = 1 ORDER BY id DESC LIMIT 1").get(name);
  const def = it ? dealPartsOf(it.id) : [];
  if (!def.length) {
    if (picks !== undefined && picks !== null && !(Array.isArray(picks) && !picks.length)) throw new auth.HttpError(400, `${name} is not a deal`);
    return [];
  }
  const slots = dealSlots(def), list = picks === undefined || picks === null ? [] : picks;
  if (!Array.isArray(list)) throw new auth.HttpError(400, "parts must be a list");
  const find = db.prepare("SELECT m.id, m.name, m.name_ur, m.category FROM menu_items m JOIN menu_prices p ON p.item_id = m.id WHERE m.name = ? AND m.active = 1 AND p.size = ? ORDER BY m.id DESC LIMIT 1");
  const out = new Map();
  slots.forEach((sl, i) => {
    let want = sl.item_name;
    const pk = list[i];
    if (!want) {
      const nm = String((pk && typeof pk === "object" ? pk.name : pk) || "").trim();
      if (!nm) throw new auth.HttpError(400, `${name}: choose the ${sl.category} (${sl.size}) for part ${i + 1}`);
      want = nm;
    }
    const m = find.get(want, sl.size);
    if (!m) throw new auth.HttpError(400, `${name}: ${want} (${sl.size}) is not on the menu`);
    if (!sl.item_name && String(m.category).trim().toLowerCase() !== String(sl.category).trim().toLowerCase()) throw new auth.HttpError(400, `${name}: ${m.name} is not a ${sl.category}`);
    if (isExtrasCat(m.category) || isDealsCat(m.category) || dealPartsOf(m.id).length) throw new auth.HttpError(400, `${name}: ${m.name} can not be a part of a deal`);
    // Step 257: a pizza in a deal may have its own choices (crust) and extras, priced like on a pizza of that size (added to the deal's price)
    const label = `${lineLabel(m.name, sl.size)} in ${name}`;
    const extras = extraLines(pk && typeof pk === "object" ? pk.extras : undefined, sl.size, label);
    options.check(m.category, extras, label, sl.size);
    const k = m.name + "|" + sl.size + "|" + extras.map((e) => e.name).sort().join("+"), cur = out.get(k);
    cur ? cur.per++ : out.set(k, { name: m.name, size: sl.size, ur: m.name_ur || null, per: 1, extras });
  });
  return [...out.values()];
}
// Step 242: half & half pizza. An order line { half: ["Fajita", "Chicken Tikka"], size } becomes the line "Half & Half" (size) with the
// price of the dearer half (or the average, rounded up to Rs 10: Menu editor setting) and two part lines, each using HALF of its recipe
// (share 0.5) so stock and cost are right. Both halves must be in the same category, one the shop allows halves for (default Pizza).
const HALF_NAME = "Half & Half";
const halfSettings = () => {
  let cats = ["Pizza"]; try { const v = JSON.parse(auth.getSetting("halfFor", '["Pizza"]')); if (Array.isArray(v)) cats = v.map(String); } catch {}
  return { categories: cats, price: auth.getSetting("halfPrice", "higher") === "average" ? "average" : "higher" };
};
function halfLine(it) {
  const names = it.half;
  if (!Array.isArray(names) || names.length !== 2) throw new auth.HttpError(400, "Half & half needs exactly 2 pizzas");
  const size = String(it.size || "Regular");
  const find = db.prepare("SELECT m.id, m.name, m.name_ur, m.category, p.price FROM menu_items m JOIN menu_prices p ON p.item_id = m.id WHERE m.name = ? AND m.active = 1 AND p.size = ? ORDER BY m.id DESC LIMIT 1");
  const hs = halfSettings(), allowed = new Set(hs.categories.map((c) => c.trim().toLowerCase()));
  const got = names.map((n) => { const nm = String((n && typeof n === "object" ? n.name : n) || "").trim(), m = nm ? find.get(nm, size) : null;
    if (!m) throw new auth.HttpError(400, `Half & half: ${nm || "?"} (${size}) is not on the menu`);
    if (dealPartsOf(m.id).length || isExtrasCat(m.category) || isDealsCat(m.category)) throw new auth.HttpError(400, `Half & half: ${m.name} can not be a half`);
    return m; });
  if (got[0].name === got[1].name) throw new auth.HttpError(400, "Half & half needs two different pizzas");
  const cat = String(got[0].category).trim().toLowerCase();
  if (String(got[1].category).trim().toLowerCase() !== cat) throw new auth.HttpError(400, "Both halves must be from the same category");
  if (!allowed.has(cat)) throw new auth.HttpError(400, `Half & half is not allowed for ${got[0].category}`);
  const unit = hs.price === "average" ? Math.ceil((got[0].price + got[1].price) / 2 / 10) * 10 : Math.max(got[0].price, got[1].price);
  return { name: HALF_NAME, size, unit, parts: got.map((m) => ({ name: m.name, size, ur: m.name_ur || null, per: 1, share: 0.5 })) };
}
const partsText = (ps) => (ps && ps.length ? " [" + ps.map((p) => p.share && p.share < 1 ? `1/2 ${p.name}` : `${p.per > 1 ? p.per + "x " : ""}${p.name}${p.size !== "Regular" ? " (" + p.size + ")" : ""}${extrasText(p.extras)}`).join(", ") + "]" : "");
// Step 257: what the extras of a deal's pizzas add to ONE deal
const partExtrasEach = (ps) => (ps || []).reduce((a, p) => a + (p.extras || []).reduce((b, e) => b + e.unit * p.per, 0), 0);

// Step 239: price of an item that is not on the menu (a one-off item). Only the cashier / manager may do this, with a real price.
function offMenuPrice(it, role) {
  const size = it.size || "Regular";
  if (role !== "cashier" && role !== "manager") throw new auth.HttpError(400, `No price for ${it.name} (${size}): it is not on the menu`);
  const v = it.unit_price === undefined || it.unit_price === null || it.unit_price === "" ? NaN : Number(it.unit_price);
  if (!(Number.isFinite(v) && v >= 0 && v <= 1000000)) throw new auth.HttpError(400, `No price for ${it.name} (${size})`);
  return Math.round(v * 100) / 100;
}
const lineLabel = (name, size) => `${name}${size && size !== "Regular" ? " (" + size + ")" : ""}`;

app.put("/api/orders/:id", R("waiter", "cashier"), (req, res) => {
  const id = Number(req.params.id);
  const b = req.body || {};
  const canReduce = req.user.role === "cashier" || req.user.role === "manager";
  const priceLookup = db.prepare(
    `SELECT p.price FROM menu_prices p JOIN menu_items i ON i.id = p.item_id WHERE i.name = ? AND p.size = ? LIMIT 1`);
  let result, sold = [];
  try {
    result = db.transaction(() => {
      const cur = getOrder(id);
      if (!cur || !canSee(req, cur)) throw new auth.HttpError(404, "order not found");
      if (!EDITABLE.includes(cur.status)) throw new auth.HttpError(400, `This order is ${cur.status} and cannot be edited`);
      if (cur.delivery_status === "out" || cur.delivery_status === "delivered") throw new auth.HttpError(400, "This order is already out for delivery and cannot be edited");
      if (!Array.isArray(b.items) || !b.items.length) throw new auth.HttpError(400, "An order needs at least one item. Use Cancel to cancel the whole order.");

      const old = new Map(cur.items.map((i) => [i.id, i]));
      const keep = new Map();        // existing line id -> wanted { qty, note }
      const fresh = [];              // brand new lines
      const addX = new Map();        // Step 258: existing pizza line id -> extras / crust to put on it now
      for (const it of b.items) {
        const qty = parseInt(it.qty, 10) || 0;
        if (it.id !== undefined && it.id !== null) {
          if (!old.has(Number(it.id))) throw new auth.HttpError(400, "A line does not belong to this order");
          if (qty > 0) keep.set(Number(it.id), { qty, note: String(it.note ?? "").trim() || null });
          if (qty > 0 && Array.isArray(it.add_extras) && it.add_extras.length) addX.set(Number(it.id), it.add_extras);   // Step 258
        } else if (qty > 0 && it.half !== undefined && it.half !== null) {    // Step 242: a new half & half
          if (qty > 999) throw new auth.HttpError(400, `Quantity ${qty} is too big (typing mistake?)`);
          const h = halfLine(it), hx = extraLines(it.extras, h.size, h.name);
          options.check(options.categoryOf(h.parts[0].name), hx, lineLabel(h.name, h.size), h.size);   // Step 256
          fresh.push({ name: h.name, size: h.size, qty, unit: h.unit, note: String(it.note ?? "").trim() || null, extras: hx, parts: h.parts });
        } else if (qty > 0) {
          if (!it.name) throw new auth.HttpError(400, "Every new item needs a name");
          const size = it.size || "Regular";
          if (qty > 999) throw new auth.HttpError(400, `Quantity ${qty} for ${it.name} is too big (typing mistake?)`);
          let unit = priceLookup.get(it.name, size)?.price;
          if (unit === undefined) unit = offMenuPrice({ ...it, size }, req.user.role);   // Step 239: only cashier / manager
          const parts = dealLines(it.name, it.parts, size);   // Step 241
          if (parts.length && Array.isArray(it.extras) && it.extras.length) throw new auth.HttpError(400, `Extras can not be added to the deal ${it.name} itself`);
          const fx = extraLines(it.extras, size, it.name);
          if (!parts.length) options.check(options.categoryOf(it.name), fx, lineLabel(it.name, size), size);   // Step 256
          fresh.push({ name: it.name, size, qty, unit: Number(unit), note: String(it.note ?? "").trim() || null, extras: fx, parts });
        }
      }
      if (!keep.size && !fresh.length) throw new auth.HttpError(400, "An order needs at least one item. Use Cancel to cancel the whole order.");

      // Step 240: an extra follows its pizza: gone when the pizza is gone, always the pizza's quantity. Leaving an extra out = removing it.
      // Step 241: a deal part always stays with its deal (the screen need not send it) and keeps its share: 2 pizzas per deal x 3 deals = 6.
      for (const o of old.values()) {
        if (!o.parent_id) continue;
        const par = old.get(o.parent_id);
        if (!keep.has(o.parent_id)) { keep.delete(o.id); continue; }
        const per = par && par.qty > 0 ? Math.max(1, Math.round(o.qty / par.qty)) : 1;
        if (o.part || keep.has(o.id) || (par && par.part)) keep.set(o.id, { qty: per * keep.get(o.parent_id).qty, note: o.part ? o.note || null : null });   // Step 257: extras of a deal's pizza follow it like the part itself
      }
      const changes = [];
      let reduced = false, grew = false;
      const upd = db.prepare("UPDATE order_items SET qty = ?, line_total = ?, note = ?, fresh = ? WHERE id = ?");
      // Step 241: one kitchen line per pizza / deal; its extras and deal parts are named in it and do not get lines of their own
      // when they only follow it (removed with it, or the same share of a new quantity).
      const kidsText = (o) => {
        const ks = [...old.values()].filter((c) => c.parent_id === o.id), pts = ks.filter((c) => c.part), exs = ks.filter((c) => !c.part);
        return (pts.length ? " [" + pts.map((c) => { if (c.share > 0 && c.share < 1) return "1/2 " + c.item_name; const per = o.qty > 0 ? Math.round(c.qty / o.qty) : 1; const gx = [...old.values()].filter((g) => g.parent_id === c.id).map((g) => " + " + g.item_name).join(""); return (per > 1 ? per + "x " : "") + lineLabel(c.item_name, c.size) + gx; }).join(", ") + "]" : "") +
          (exs.length ? " + " + exs.map((c) => c.item_name).join(" + ") : "");
      };
      for (const o of old.values()) {
        const k = keep.get(o.id);
        const par = o.parent_id ? old.get(o.parent_id) : null;
        const label = par ? (o.part ? `${lineLabel(o.item_name, o.size)} in ${par.item_name}` : `${o.item_name} on ${lineLabel(par.item_name, par.size)}`) : lineLabel(o.item_name, o.size) + kidsText(o);   // Step 240 / 241
        const pk = par ? keep.get(par.id) : null;
        if (par && !k && !pk) { db.prepare("DELETE FROM order_items WHERE id = ?").run(o.id); continue; }     // went with its pizza / deal (named there)
        if (!k) { reduced = true; changes.push(`REMOVED ${o.qty}x ${label}`); db.prepare("DELETE FROM order_items WHERE id = ?").run(o.id); continue; }
        if (par && pk && pk.qty !== par.qty && par.qty > 0 && k.qty === Math.max(1, Math.round(o.qty / par.qty)) * pk.qty && (k.note || null) === (o.note || null)) {
          if (k.qty !== o.qty) upd.run(k.qty, o.unit_price * k.qty, k.note, k.qty > o.qty ? 1 : o.fresh, o.id);   // follows its pizza / deal quietly
          continue;
        }
        let mark = o.fresh;
        if (k.qty < o.qty) { reduced = true; changes.push(`LESS ${label}: ${o.qty} -> ${k.qty}`); }
        if (k.qty > o.qty) { grew = true; mark = 1; changes.push(`MORE ${label}: ${o.qty} -> ${k.qty}`); }
        if ((k.note || null) !== (o.note || null)) { mark = 1; grew = true; changes.push(`NOTE ${label}: ${k.note || "(cleared)"}`); }
        if (k.qty !== o.qty || (k.note || null) !== (o.note || null)) upd.run(k.qty, o.unit_price * k.qty, k.note, mark, o.id);
      }
      // Step 258: extras / crust put on a pizza that is already in the order (or taken off it): the pizza's whole set is checked
      // again (MUST groups, how many), new ones get today's price for the pizza's size and the pizza's quantity.
      for (const [pid, list] of addX) {
        const par = old.get(pid);
        if (!par || par.parent_id) throw new auth.HttpError(400, "Extras can only be put on a pizza line");
        const kids = [...old.values()].filter((c) => c.parent_id === pid);
        if (kids.some((c) => c.part) && par.item_name !== HALF_NAME) throw new auth.HttpError(400, `Extras can not be added to the deal ${par.item_name} itself`);
        const label = lineLabel(par.item_name, par.size);
        const add = extraLines(list, par.size || "Regular", label);
        const kept = kids.filter((c) => !c.part && keep.has(c.id));
        for (const e of add) if (kept.some((c) => c.item_name.toLowerCase() === e.name.toLowerCase())) throw new auth.HttpError(400, `${e.name} is already on ${label}`);
        addX.set(pid, add);
      }
      for (const o of old.values()) {   // a pizza whose extras changed (added or taken off) is checked as a whole
        if (o.parent_id || !keep.has(o.id)) continue;
        const kids = [...old.values()].filter((c) => c.parent_id === o.id), xs = kids.filter((c) => !c.part);
        const removed = xs.some((c) => !keep.has(c.id)), added = addX.get(o.id) || [];
        if (!removed && !added.length) continue;
        const cat = o.item_name === HALF_NAME ? options.categoryOf((kids.find((c) => c.part) || {}).item_name) : (kids.some((c) => c.part) ? null : options.categoryOf(o.item_name));
        options.check(cat, [...xs.filter((c) => keep.has(c.id)).map((c) => ({ name: c.item_name })), ...added], lineLabel(o.item_name, o.size), o.size || "Regular");
      }
      {
        const insE = db.prepare("INSERT INTO order_items (order_id, item_name, name_ur, size, qty, unit_price, line_total, note, fresh, parent_id) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 1, ?)");
        for (const [pid, add] of addX) {
          const q = keep.get(pid).qty, par = old.get(pid);
          for (const e of add) insE.run(id, e.name, e.ur, e.size, q, e.unit, e.unit * q, pid);
          if (add.length) { grew = true; changes.push(`ADDED ${add.map((e) => "+ " + e.name).join(" ")} on ${q}x ${lineLabel(par.item_name, par.size)}`); }
        }
      }
      if (reduced && !canReduce) throw new auth.HttpError(403, "Waiters can only add items. Ask the cashier to remove or reduce items.");
      const ins = db.prepare("INSERT INTO order_items (order_id, item_name, name_ur, size, qty, unit_price, line_total, note, fresh) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)");
      const urOf = db.prepare("SELECT name_ur FROM menu_items WHERE name = ? AND name_ur IS NOT NULL LIMIT 1");
      const insX = db.prepare("INSERT INTO order_items (order_id, item_name, name_ur, size, qty, unit_price, line_total, note, fresh, parent_id) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 1, ?)");
      const insP = db.prepare("INSERT INTO order_items (order_id, item_name, name_ur, size, qty, unit_price, line_total, note, fresh, parent_id, part, share) VALUES (?, ?, ?, ?, ?, 0, 0, NULL, 1, ?, 1, ?)");
      for (const l of fresh) {
        grew = true;
        const pid = Number(ins.run(id, l.name, urOf.get(l.name)?.name_ur || null, l.size, l.qty, l.unit, l.unit * l.qty, l.note).lastInsertRowid);
        for (const pt of l.parts) {
          const ptId = Number(insP.run(id, pt.name, pt.ur, pt.size, pt.per * l.qty, pid, pt.share || 1).lastInsertRowid);   // Step 241 / 242
          for (const e of pt.extras || []) insX.run(id, e.name, e.ur, e.size, pt.per * l.qty, e.unit, e.unit * pt.per * l.qty, ptId);   // Step 257
        }
        for (const e of l.extras) insX.run(id, e.name, e.ur, e.size, l.qty, e.unit, e.unit * l.qty, pid);   // Step 240
        changes.push(`ADDED ${l.qty}x ${lineLabel(l.name, l.size)}${partsText(l.parts)}${extrasText(l.extras)}${l.note ? " >> " + l.note : ""}`);
      }

      // order type change (dine-in / takeaway / delivery): cashier or manager only
      const newType = b.type === undefined || b.type === null || b.type === "" ? cur.type : String(b.type);
      if (!TYPES.includes(newType)) throw new auth.HttpError(400, "type must be one of " + TYPES.join(", "));
      const typeChanged = newType !== cur.type;
      if (typeChanged) {
        if (!canReduce) throw new auth.HttpError(403, "Only the cashier or manager can change the order type.");
        changes.push(`TYPE: ${cur.type} -> ${newType}`);
      }
      // header fields
      const head = {};
      for (const f of ["table_no", "customer_name", "phone", "address", "note"]) {
        if (b[f] !== undefined) {
          const v = String(b[f] ?? "").trim() || null;
          if (v !== (cur[f] || null)) { head[f] = v; if (f === "note") changes.push(`ORDER NOTE: ${v || "(cleared)"}`); if (f === "table_no") changes.push(`TABLE: ${v || "-"}`); }
        }
      }
      if ((head.table_no !== undefined || typeChanged) && newType === "dine-in" && tablesApi.configured()) {
        const tname = tablesApi.canonical(head.table_no !== undefined ? head.table_no : cur.table_no);
        if (!tname) throw new auth.HttpError(400, "Choose a table from the list");
        if (tname !== (cur.table_no || null)) head.table_no = tname;
      }
      const merged = { ...cur, ...head };
      if (typeChanged && newType !== "dine-in") merged.table_no = null;          // only dine-in orders sit at a table
      if (newType === "delivery" && (!merged.phone || !merged.address)) throw new auth.HttpError(400, "delivery needs phone and address");

      const lines = db.prepare("SELECT line_total FROM order_items WHERE order_id = ?").all(id);
      const subtotal = lines.reduce((s, l) => s + l.line_total, 0);
      let discount = Math.min(cur.discount, subtotal);
      if (b.discount !== undefined) {
        const wanted = Math.max(0, Number(b.discount) || 0);
        if (Math.abs(wanted - cur.discount) > 0.001) {
          if (req.user.role === "waiter") throw new auth.HttpError(403, "Waiters cannot change the discount. Ask the cashier.");
          if (req.user.role === "cashier") {
            const max = auth.cashierMaxDiscountPct();
            if (wanted > (subtotal * max) / 100 + 0.001) throw new auth.HttpError(403, `Discount above ${max}% needs a manager`);
          }
          discount = Math.min(wanted, subtotal);
          changes.push(`DISCOUNT: ${r2(cur.discount)} -> ${r2(discount)}`);
        }
      }
      let fee = cur.delivery_fee || 0, zoneName = cur.delivery_zone || null;
      if (typeChanged) {                                  // leaving delivery drops the charge, entering it adds the shop's (or the cashier's) amount
        const z = newType === "delivery" ? zoneFor(b.delivery_zone) : null;
        zoneName = z ? z.name : null;
        fee = newType === "delivery" ? feeFor(b.delivery_fee, z ? z.fee : auth.deliveryFee(), req.user.role) : 0;
        if (Math.abs(fee - (cur.delivery_fee || 0)) > 0.001) changes.push(`DELIVERY CHARGE: ${r2(cur.delivery_fee || 0)} -> ${r2(fee)}`);
      } else if (cur.type === "delivery") {
        let def = fee, zoneChanged = false;
        const sameAsNow = b.delivery_zone === undefined || String(b.delivery_zone ?? "").trim().toLowerCase() === (zoneName || "").toLowerCase();
        if (!sameAsNow) {                                 // another area: its charge becomes the normal one for this order
          if (req.user.role === "waiter") throw new auth.HttpError(403, "Waiters cannot change the delivery area. Ask the cashier.");
          const z = zoneFor(b.delivery_zone);
          changes.push(`DELIVERY AREA: ${zoneName || "standard"} -> ${z ? z.name : "standard"}`);
          zoneName = z ? z.name : null; zoneChanged = true; def = z ? z.fee : auth.deliveryFee();
        }
        if (zoneChanged || b.delivery_fee !== undefined) {
          const nf = feeFor(b.delivery_fee === undefined ? def : b.delivery_fee, def, req.user.role);
          if (Math.abs(nf - fee) > 0.001) { changes.push(`DELIVERY CHARGE: ${r2(fee)} -> ${r2(nf)}`); fee = nf; }
        }
      }
      const total = subtotal - discount + fee;
      const held = netPaid(id);
      if (total < held - 0.001) throw new auth.HttpError(400, `Customer already paid Rs ${r2(held)}, which is more than the new total (Rs ${r2(total)}). A manager must refund first.`);
      if (!changes.length && Math.abs(total - cur.total) < 0.001) return { order: cur, changes: [], unchanged: true };

      const kitchenChanges = [...cur.kitchen_changes, ...changes.filter((c) => !c.startsWith("DISCOUNT") && !c.startsWith("DELIVERY CHARGE") && !c.startsWith("DELIVERY AREA"))].slice(-30);
      const status = grew && (cur.status === "ready" || cur.status === "served") ? "preparing" : cur.status;
      db.prepare(
        `UPDATE orders SET type = ?, table_no = ?, customer_name = ?, phone = ?, address = ?, note = ?, subtotal = ?, discount = ?, total = ?, delivery_fee = ?, delivery_zone = ?,
           status = ?, edit_count = edit_count + 1, kitchen_changes = ?, updated_at = ? WHERE id = ?`
      ).run(newType, merged.table_no || null, merged.customer_name || null, merged.phone || null, merged.address || null, merged.note || null,
            subtotal, discount, total, fee, zoneName, status, kitchenChanges.length ? JSON.stringify(kitchenChanges) : null, nowIso(), id);
      if (typeChanged && cur.type === "delivery")            // no longer a delivery: forget the rider
        db.prepare("UPDATE orders SET rider_id = NULL, rider_name = NULL, delivery_status = NULL, delivery_note = NULL WHERE id = ?").run(id);
      if (discount <= 0) db.prepare("UPDATE orders SET discount_reason = NULL WHERE id = ?").run(id);                 // Step 60
      else if (b.discount_reason !== undefined && req.user.role !== "waiter")
        db.prepare("UPDATE orders SET discount_reason = ? WHERE id = ?").run(String(b.discount_reason || "").replace(/\s+/g, " ").trim().slice(0, 60) || null, id);
      db.prepare("UPDATE orders SET split_cfg = NULL WHERE id = ?").run(id);   // the items changed: the split must be made again
      sold = stockApi.assertEnough(id, { override: canOverrideStock(req) });   // sold-out rule (Step 22): only what the edit adds is checked
      stockApi.sync(id, { staff: req.user.name });                 // only the difference is taken / given back
      require("./promo").reprice(id);                              // Step 251: a % code is worked out again on the new amount
      return { order: getOrder(id), changes, unchanged: false };
    })();
  } catch (e) {
    return badErr(res, e);
  }
  stockApi.notify();
  if (result.unchanged) return res.json(result.order);
  if (sold.length) auth.audit(req.user, "stock.override", `#${result.order.order_no} sold although stock is short: ${stockApi.shortText(sold)}`);
  tracking.log(id, "edited", req.user.name, `${result.changes.join("; ")} -> Rs ${result.order.total}`);   // Step 244
  auth.audit(req.user, "order.edit", `#${result.order.order_no} ${result.changes.join("; ")} -> Rs ${result.order.total}`);
  res.json({ ...result.order, last_changes: result.changes.filter((c) => !c.startsWith("DISCOUNT") && !c.startsWith("DELIVERY CHARGE")) });
  broadcast("order_edited", result.order);          // kitchen beeps and highlights what changed
  {   // Step 260: the rider who has this delivery is told it changed (address, items, money to collect)
    const o = result.order;
    if (o.type === "delivery" && o.rider_id && o.delivery_status === "assigned")
      events.push({ type: "rider_changed", rider_only: true, rider_id: o.rider_id, order_id: id, order_no: o.order_no, address: o.address || "", due: r2(Math.max(0, o.total - o.paid)) });
  }

  const cfg = printer.load();
  if (cfg.slipMode !== "image" && cfg.autoKitchen && cfg.kitchen.ip) printer.printChange(result.order, result.changes.filter((c) => !c.startsWith("DISCOUNT") && !c.startsWith("DELIVERY CHARGE"))).catch((e) => console.error("Kitchen print:", e.message));
});

// the kitchen taps "Seen" to clear the NEW/CHANGED marks on an order
app.post("/api/orders/:id/ack", R("kitchen", "waiter", "cashier"), (req, res) => {
  const id = Number(req.params.id);
  const own = db.prepare("SELECT created_by FROM orders WHERE id = ?").get(id);
  if (!own || !canSee(req, own)) return bad(res, "order not found", 404);
  clearKitchenFlags(id);
  const order = getOrder(id);
  res.json(order);
  broadcast("order_updated", order);
});

// ---------- PAYMENT (one method or split between several) ----------
// body: { amount, method }   or   { payments: [{ amount, method }, ...] }   (cash by default)
// Only cash can give change; card / Easypaisa / bank amounts cannot be more than what is still due.
app.post("/api/orders/:id/pay", R("cashier"), (req, res) => {
  const id = Number(req.params.id);
  const order = getOrder(id);
  if (!order) return bad(res, "order not found", 404);
  if (order.status === "cancelled") return bad(res, "This order is cancelled");
  const raw = Array.isArray(req.body?.payments) ? req.body.payments : [{ amount: req.body?.amount, method: req.body?.method }];
  if (!raw.length || raw.length > 6) return bad(res, "Give between 1 and 6 payments");
  const byMethod = new Map();
  for (const p of raw) {
    const amount = Number(p?.amount), method = String(p?.method || "cash").toLowerCase();
    if (!(amount > 0)) return bad(res, "amount must be > 0");
    if (!METHODS.includes(method)) return bad(res, "method must be one of " + METHODS.join(", "));
    byMethod.set(method, r2((byMethod.get(method) || 0) + amount));
  }
  let due = Math.max(0, r2(order.total - order.paid));
  if (due <= 0) return bad(res, "This order is already fully paid");
  // paying one person's share of a split bill: change is worked out against that person's share, not the whole bill
  const payer = req.body?.payer ? String(req.body.payer).trim().slice(0, 20) : null;
  if (payer) {
    let person;
    try { person = splitPlan(order, order.split).people.find((p) => p.payer === payer); } catch (e) { return bad(res, e.message, e.status || 400); }
    if (!person) return bad(res, "Split the bill between people first");
    if (person.due <= 0) return bad(res, payer + " has already paid");
    due = Math.min(due, person.due);
  }
  const tendered = r2([...byMethod.values()].reduce((a, b) => a + b, 0));
  const cash = byMethod.get("cash") || 0;
  const nonCash = r2(tendered - cash);
  if (nonCash > due + 0.001) return bad(res, `Card / Easypaisa / bank payments cannot be more than the amount due (Rs ${due}). Only cash can give change.`);
  const change = Math.max(0, r2(tendered - due));
  const paid = payer ? r2(order.paid + tendered - change) : r2(order.paid + tendered);   // a person's change goes back to that person
  // Step 268: paying first (counter / takeaway) must NOT take the order away from the kitchen. A fully paid order that is still
  // new / preparing (still in the kitchen) keeps that status; it becomes "completed" when it is Served / handed over (or delivered).
  // Paying for an order that is already Ready still finishes it (the customer pays and takes it), as before.
  const status = paid >= order.total && !["new", "preparing"].includes(order.status) ? "completed" : order.status;
  db.transaction(() => {
    const ins = db.prepare("INSERT INTO payments (order_id, order_no, date, at, method, tendered, applied, staff, payer) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
    for (const [method, amt] of byMethod) {
      // ledger: "applied" is the real sale money (change given back is not counted, and it only comes out of cash)
      ins.run(id, order.order_no, today(), nowIso(), method, amt, method === "cash" ? r2(amt - change) : amt, req.user.name, payer);
    }
    const methods = db.prepare("SELECT DISTINCT method FROM payments WHERE order_id = ?").all(id).map((r) => r.method);
    db.prepare("UPDATE orders SET paid = ?, payment_method = ?, status = ?, updated_at = ? WHERE id = ?")
      .run(paid, methods.length > 1 ? "split" : methods[0], status, nowIso(), id);
  })();
  const updated = getOrder(id);
  tracking.log(id, "paid", req.user.name, `${[...byMethod].map(([m, a]) => `Rs ${a} ${m}`).join(" + ")}${payer ? " (" + payer + ")" : ""}`);   // Step 244
  auth.audit(req.user, "order.pay", `#${order.order_no} ${[...byMethod].map(([m, a]) => `Rs ${a} ${m}`).join(" + ")}${payer ? " (" + payer + ")" : ""}`);
  res.json({ ...updated, change });
  broadcast("order_updated", updated);
});

// ---------- SPLIT THE BILL BETWEEN PEOPLE ----------
// cfg: { mode: "equal" | "items", people: 2..12, assign: { [order_item_id]: personIndex } }
// Shares are whole rupees (the last person gets the rounding), they always add up to the order total.
function splitPlan(order, cfg) {
  const H = (m) => new auth.HttpError(400, m);
  if (!cfg) throw H("Split the bill between people first");
  if (order.status === "cancelled") throw H("This order is cancelled");
  const n = Math.round(Number(cfg.people));
  if (!(n >= 2 && n <= 12)) throw H("People must be between 2 and 12");
  if (order.refunded > 0.001) throw H("This order has refunds. Take the rest of the payment normally.");
  const plain = db.prepare("SELECT COALESCE(SUM(applied),0) a FROM payments WHERE order_id = ? AND payer IS NULL").get(order.id).a;
  if (plain > 0.001) throw H("Part of this bill was paid without a split. Take the rest of the payment normally.");
  const total = r2(order.total);
  let shares = [];
  if (cfg.mode === "items") {
    const base = Array(n).fill(0), cnt = Array(n).fill(0);
    for (const it of order.items) {
      const p = Number(cfg.assign?.[it.id]);
      if (!Number.isInteger(p) || p < 0 || p >= n) throw H("Choose a person for every item");
      base[p] += it.line_total; cnt[p]++;
    }
    const k = cnt.findIndex((c) => !c);
    if (k >= 0) throw H(`Person ${k + 1} has no items`);
    const sub = base.reduce((a, b) => a + b, 0) || 1, fee = order.delivery_fee || 0;
    for (let i = 0; i < n - 1; i++) shares.push(Math.round(base[i] - order.discount * base[i] / sub + fee / n));
    shares.push(r2(total - shares.reduce((a, b) => a + b, 0)));
  } else if (cfg.mode === "equal") {
    const each = Math.floor(total / n);
    for (let i = 0; i < n - 1; i++) shares.push(each);
    shares.push(r2(total - each * (n - 1)));
  } else throw H("mode must be equal or items");
  if (shares.some((s) => s < 0)) throw H("These shares do not work out. Split equally instead.");
  const paidBy = new Map(db.prepare("SELECT payer, SUM(applied) a FROM payments WHERE order_id = ? AND payer IS NOT NULL GROUP BY payer").all(order.id).map((r) => [r.payer, r.a]));
  const people = shares.map((share, i) => {
    const payer = "Person " + (i + 1), paid = r2(paidBy.get(payer) || 0);
    return { payer, share, paid, due: Math.max(0, r2(share - paid)) };
  });
  return { mode: cfg.mode, people_count: n, total, due: r2(people.reduce((a, p) => a + p.due, 0)), people };
}
// body: cfg (see above). Returns the shares; the plan is remembered on the order so it can be reopened.
app.post("/api/orders/:id/split", R("cashier"), (req, res) => {
  const order = getOrder(Number(req.params.id));
  if (!order) return bad(res, "order not found", 404);
  const b = req.body || {};
  const cfg = { mode: b.mode, people: Math.round(Number(b.people)), assign: b.mode === "items" ? Object.fromEntries(Object.entries(b.assign || {}).map(([k, v]) => [Number(k), Number(v)])) : undefined };
  let plan;
  try { plan = splitPlan(order, cfg); } catch (e) { return bad(res, e.message, e.status || 400); }
  db.prepare("UPDATE orders SET split_cfg = ? WHERE id = ?").run(JSON.stringify(cfg), order.id);
  auth.audit(req.user, "order.split", `#${order.order_no} ${cfg.mode} between ${cfg.people}`);
  res.json({ ...plan, cfg });
});
app.get("/api/orders/:id/split", R("cashier"), (req, res) => {
  const order = getOrder(Number(req.params.id));
  if (!order) return bad(res, "order not found", 404);
  if (!order.split) return res.json({ cfg: null });
  try { res.json({ ...splitPlan(order, order.split), cfg: order.split }); } catch (e) { bad(res, e.message, e.status || 400); }
});
app.delete("/api/orders/:id/split", R("cashier"), (req, res) => {
  const id = Number(req.params.id);
  if (db.prepare("SELECT COUNT(*) c FROM payments WHERE order_id = ? AND payer IS NOT NULL").get(id).c) return bad(res, "Someone already paid their share. The split cannot be removed.");
  db.prepare("UPDATE orders SET split_cfg = NULL WHERE id = ?").run(id);
  res.json({ ok: true });
});

// ---------- REFUND (manager only) ----------
// body: { amount, method, reason }  or  { refunds: [{ method, amount }], reason }
// add "cancel": true to give back everything that is held and cancel the order in one step.
app.post("/api/orders/:id/refund", R("cashier"), (req, res) => {
  const id = Number(req.params.id);
  const b = req.body || {};
  let order, approver = null;
  try {
    // a cashier can refund only when a manager types his PIN to approve
    if (req.user.role !== "manager") {
      if (!b.manager_pin) throw new auth.HttpError(403, "A manager must approve this refund: ask the manager to type his PIN");
      approver = auth.approveWithManagerPin(b.manager_pin, req.ip || req.socket?.remoteAddress);
    }
    order = db.transaction(() => {
      const cur = getOrder(id);
      if (!cur) throw new auth.HttpError(404, "order not found");
      const reason = String(b.reason ?? "").trim();
      if (reason.length < 2) throw new auth.HttpError(400, "Write the reason for the refund");
      if (cur.status === "cancelled") throw new auth.HttpError(400, "This order is already cancelled");
      const net = new Map(cur.pay_summary.map((p) => [p.method, p.net]));
      let list;
      if (b.cancel) list = [...net].filter(([, v]) => v > 0.001).map(([method, amount]) => ({ method, amount }));
      else {
        const raw = Array.isArray(b.refunds) ? b.refunds : [{ method: b.method || "cash", amount: b.amount }];
        const merged = new Map();
        for (const r of raw) {
          const method = String(r?.method || "cash").toLowerCase(), amount = Number(r?.amount);
          if (!METHODS.includes(method)) throw new auth.HttpError(400, "method must be one of " + METHODS.join(", "));
          if (!(amount > 0)) throw new auth.HttpError(400, "Refund amount must be more than 0");
          merged.set(method, r2((merged.get(method) || 0) + amount));
        }
        list = [...merged].map(([method, amount]) => ({ method, amount }));
        if (!list.length) throw new auth.HttpError(400, "Nothing to refund");
      }
      for (const r of list) {
        const have = net.get(r.method) || 0;
        if (r.amount > have + 0.001) throw new auth.HttpError(400, `Only Rs ${r2(have)} was paid by ${r.method} (after earlier refunds). You cannot refund more.`);
        if (r.method === "cash") {
          const day = db.prepare("SELECT closed FROM cash_days WHERE date = ?").get(today());
          if (day && day.closed) throw new auth.HttpError(400, "Today's cash drawer is closed. Reopen the day (Cash screen) to refund cash.");
        }
      }
      const ins = db.prepare("INSERT INTO refunds (order_id, order_no, date, at, method, amount, reason, staff) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
      list.forEach((r) => ins.run(id, cur.order_no, today(), nowIso(), r.method, r.amount, reason.slice(0, 120), req.user.name));
      const sum = r2(list.reduce((a, r) => a + r.amount, 0));
      db.prepare("UPDATE orders SET refunded = refunded + ?, status = ?, updated_at = ? WHERE id = ?")
        .run(sum, b.cancel ? "cancelled" : cur.status, nowIso(), id);
      if (b.cancel) db.prepare("UPDATE orders SET cancel_reason = ? WHERE id = ?").run(reason.replace(/\s+/g, " ").slice(0, 60), id);   // Step 61
      if (b.cancel && cur.status === "new") stockApi.sync(id, { restore: true, staff: req.user.name });
      tracking.log(id, "refunded", req.user.name, `${list.map((r) => `Rs ${r.amount} ${r.method}`).join(" + ")} (${reason})`);   // Step 244
      if (b.cancel) tracking.log(id, "cancelled", req.user.name, reason.slice(0, 60));
      auth.audit(req.user, "order.refund", `#${cur.order_no} ${list.map((r) => `Rs ${r.amount} ${r.method}`).join(" + ") || "nothing"} (${reason})${b.cancel ? " + cancelled" : ""}${approver ? " [approved by " + approver.name + "]" : ""}`);
      return getOrder(id);
    })();
  } catch (e) {
    return bad(res, e.message, e.status || 400);
  }
  stockApi.notify();
  res.json(order);
  broadcast("order_updated", order);
});

// ---------- PRINTING ----------
app.get("/api/settings/printers", R("waiter", "cashier"), (req, res) => res.json(printer.load()));
app.put("/api/settings/printers", R("manager"), (req, res) => {
  const saved = printer.save(req.body || {});
  auth.audit(req.user, "settings.printers", `kitchen ${saved.kitchen.ip || "-"}, bill ${saved.receipt.ip || "-"}`);
  res.json(saved);
});

app.post("/api/print/test", R("manager"), async (req, res) => {
  try { await printer.printTest(req.body?.target); res.json({ ok: true }); }
  catch (e) { bad(res, e.message); }
});

// Urdu slips: the screen draws the slip as a black/white picture and the server only sends it to the printer.
// body: { target: "kitchen" | "receipt", width, height, data }   data = base64 of 1-bit rows (1 = black), width multiple of 8
// The phone printed over its own Bluetooth printer; this only keeps the activity log complete.
app.post("/api/print/log", R("waiter", "cashier"), (req, res) => {
  const re = db.prepare("SELECT order_no FROM orders WHERE id = ?").get(Number(req.body?.reprint_order));
  if (re) auth.audit(req.user, "order.reprint", `#${re.order_no} kitchen slip (Bluetooth)`);
  res.json({ ok: true });
});

app.post("/api/print/image", R("waiter", "cashier"), async (req, res) => {
  try {
    await printer.printImage(req.body?.target, req.body || {});
    const re = req.body?.reprint_order && db.prepare("SELECT order_no FROM orders WHERE id = ?").get(Number(req.body.reprint_order));
    if (re) auth.audit(req.user, "order.reprint", `#${re.order_no} kitchen slip`);
    res.json({ ok: true });
  }
  catch (e) { bad(res, e.message); }
});

// ready-made notes for the order screen (e.g. "No onion", "Piyaz nahi"); one per line in the Printers dialog
const DEFAULT_NOTES = ["No onion", "Extra cheese", "Less spicy", "Extra spicy", "Well done", "Cut in 8 pieces"];
const readNotes = () => { try { const v = JSON.parse(auth.getSetting("quickNotes", "null")); return Array.isArray(v) ? v : DEFAULT_NOTES; } catch { return DEFAULT_NOTES; } };
app.get("/api/settings/quicknotes", (req, res) => res.json({ notes: readNotes() }));
app.put("/api/settings/quicknotes", R(), (req, res) => {
  const notes = (Array.isArray(req.body?.notes) ? req.body.notes : []).map((n) => String(n).trim().slice(0, 40)).filter(Boolean).slice(0, 30);
  auth.setSetting("quickNotes", JSON.stringify(notes));
  auth.audit(req.user, "settings.quicknotes", `${notes.length} notes`);
  res.json({ notes });
});

// body: { target: "kitchen" | "receipt" }
app.post("/api/orders/:id/print", R("waiter", "cashier"), async (req, res) => {
  const order = getOrder(Number(req.params.id));
  if (!order || !canSee(req, order)) return bad(res, "order not found", 404);
  const target = req.body?.target || "receipt";
  try {
    await printer.printOrder(order, target, { reprint: target === "kitchen" });
    if (target === "kitchen") auth.audit(req.user, "order.reprint", `#${order.order_no} kitchen slip`);
    res.json({ ok: true });
  }
  catch (e) { bad(res, e.message); }
});

// ---------- BACKUP ----------
app.get("/api/settings/backup", R("manager"), (req, res) => res.json({ ...backup.load(), folderInUse: backup.mainDir(backup.load()) }));
app.put("/api/settings/backup", R("manager"), (req, res) => {
  auth.audit(req.user, "settings.backup", "changed");
  res.json(backup.save(req.body || {}));
});
// Step 50: Shop check (manager): clock, menu, staff, printers, backups, online copy, cash drawer, database. Reads only. `now` = the browser's clock.
app.get("/api/check", R("manager"), async (req, res) => res.json(await require("./check").run({ clientNow: req.query.now, today: today() })));

app.get("/api/backup/list", R("manager"), (req, res) => res.json(backup.list()));
app.post("/api/backup/run", R("manager"), async (req, res) => {
  try { const r = await backup.run(false); auth.audit(req.user, "backup.run", r.name); res.json(r); } catch (e) { bad(res, e.message, 500); }
});
// download a backup file to the phone/PC you are using (name is strictly validated)
app.get("/api/backup/download/:name", R("manager"), (req, res) => {
  const name = req.params.name;
  if (!backup.NAME_RE.test(name)) return bad(res, "invalid name");
  res.download(path.join(backup.mainDir(backup.load()), name), name, (err) => { if (err && !res.headersSent) bad(res, "file not found", 404); });
});

// ---------- STOCK (stock.js) ----------
const stockApi = mountStock(app, { auth, R, broadcast, today, nowIso });   // order routes above call it only when a request arrives

// ---------- RESERVATIONS (reservations.js, Step 24) ----------
const reservationsApi = mountReservations(app, { auth, R, broadcast, today, nowIso });

// ---------- TABLES (tables.js) ----------
const tablesApi = mountTables(app, {
  auth, R, getOrder, broadcast, nowIso, r2, stock: stockApi, reservations: reservationsApi,
  slipIsText: () => printer.load().slipMode !== "image",
  printChange: (order, changes) => { const cfg = printer.load(); if (cfg.autoKitchen && cfg.kitchen.ip) printer.printChange(order, changes).catch((e) => console.error("Kitchen print:", e.message)); }
});

// ---------- DELIVERY (delivery.js) ----------
mountDelivery(app, { auth, R, getOrder, broadcast, today, nowIso, r2, canSee, ownOnly });
tracking(app, { auth, R, canSee, today, getOrder });   // Step 244: GET /api/orders/:id/timeline
require("./staffpay")(app, { auth, R, today, nowIso });   // Step 247: attendance, advances, salary
require("./fuel").mount(app, { auth, R, today, nowIso });  // Step 249: rider's petrol allowance
const loyalty = require("./loyalty");
loyalty.mount(app, { auth, R, today, nowIso, getOrder, broadcast });   // Step 250: loyalty stamps on the phone number
require("./promo").mount(app, { auth, R, today, nowIso, getOrder, broadcast });   // Step 251: promo codes
options.mount(app, { auth, R, broadcast });   // Step 256: choice groups
require("./logo").mount(app, { auth, R, broadcast });   // Step 264: shop logo
require("./errlog").mount(app, { auth, R, check: () => require("./check").run({ today: today() }) });   // Step 265
require("./prep").mount(app, { auth, R, today });   // Step 252: dough / prep plan for the day
require("./setup").mount(app, { auth, R, broadcast, printer, today });   // Step 253: shop setup list + menu import

// ---------- REPORTS + CASH DRAWER (reports.js) ----------
const reportsApi = mountReports(app, { auth, R, businessDate: today, HttpError: auth.HttpError });
// Step 246: print the Z / X report on the bill printer (same rules as viewing it: cashier only today's, after closing)
app.post("/api/cash/zreport/print", R("cashier"), async (req, res) => {
  const date = req.body && req.body.date ? String(req.body.date) : today();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return bad(res, "Date must be YYYY-MM-DD");
  const row = db.prepare("SELECT closed FROM cash_days WHERE date = ?").get(date);
  if (req.user.role !== "manager" && (date !== today() || !row || !row.closed)) return bad(res, "The report is printed after the day is closed (manager: any day)", 403);
  const z = reportsApi.zreport(date);
  try { await printer.printZ(z); auth.audit(req.user, "cash.zprint", `${z.kind} report ${date}`); res.json({ ok: true, kind: z.kind }); }
  catch (e) { bad(res, e.message); }
});
mountExports(app, { auth, R, reports: reportsApi });   // CSV downloads for Excel (exports.js)
cloud.mount(app, { auth, R });                      // online backup (cloud.js)
events.mount(app, { R });                           // "order ready" alerts for the Android app (events.js)

// ---------- START ----------
wss.on("connection", (ws, req) => { ws.user = req.wsUser || null; ws.send(JSON.stringify({ type: "hello", data: { time: nowIso() } })); });

// ---- safe stop / crash handling (the start script restarts the server after an exit) ----
let stopping = false;
function shutdown(why, code) {
  if (stopping) return;
  stopping = true;
  console.log(`Stopping (${why})...`);
  const done = () => { try { db.pragma("wal_checkpoint(TRUNCATE)"); db.close && db.close(); } catch {} process.exit(code); };
  setTimeout(done, 3000).unref();                       // never hang
  try { if (discoverySocket) discoverySocket.close(); wss.clients.forEach((c) => c.terminate()); wss.close(); server.close(done); } catch { done(); }
}
process.on("SIGINT", () => shutdown("Ctrl+C", 0));
process.on("SIGTERM", () => shutdown("terminated", 0));
process.on("SIGBREAK", () => shutdown("window closed", 0));
process.on("uncaughtException", (e) => { console.error("CRASH (uncaught):", e); shutdown("crash", 1); });
process.on("unhandledRejection", (e) => console.error("Unhandled error (server keeps running):", e));
server.on("error", (e) => {
  console.error(e.code === "EADDRINUSE" ? `Port ${PORT} is already in use. Is the POS already running?` : "Server error: " + e.message);
  shutdown("cannot start", 2);
});

// Step 265: the last stop for an error inside any request: saved in the error list, and the screen gets a short, honest message
app.use((err, req, res, next) => {
  if (err && (err.type === "entity.parse.failed" || err.type === "entity.too.large")) return res.status(err.status || 400).json({ error: err.type === "entity.too.large" ? "What was sent is too big" : "Bad request" });
  require("./errlog").record({ source: "server", message: String((err && err.message) || err), detail: String((err && err.stack) || "").split("\n").slice(1, 10).join("\n"), page: req.method + " " + req.path, staff: req.user ? req.user.name : "" });
  console.warn("Request failed:", req.method, req.path, String((err && err.message) || err));
  if (res.headersSent) return;
  res.status(500).json({ error: "Something went wrong on the server. It is saved in Home > Errors; tell the seller if it happens again." });
});
try { const ix = require("./indexes").ensure(); if (ix.made.length) console.log("Made " + ix.made.length + " database indexes (faster screens with a lot of orders)."); }   // Step 261
catch (e) { console.error("Indexes not made:", e.message); }
server.listen(PORT, "0.0.0.0", () => {
  backup.start();
  // keep the activity log from growing forever: delete entries older than 365 days (at start and then daily)
  const pruneAudit = () => { try { const n = db.prepare("DELETE FROM audit_log WHERE at < ?").run(new Date(Date.now() - 365 * 864e5).toISOString()).changes; if (n) console.log("Activity log: removed " + n + " entries older than a year"); } catch (e) { console.error("Audit prune:", e.message); } };
  pruneAudit(); setInterval(pruneAudit, 24 * 3600 * 1000).unref();
  cloud.start();
  if (!process.env.NO_DISCOVERY) discoverySocket = discovery.start({ httpPort: PORT, shopName: () => printer.load().shopName });
  console.log(`Pizza POS server running on port ${PORT}`);
  const nets = os.networkInterfaces();
  Object.values(nets).flat().filter((n) => n.family === "IPv4" && !n.internal)
    .forEach((n) => console.log(`  Open on other devices: http://${n.address}:${PORT}`));
});
