// Step 250: loyalty card on the customer's phone number. "Buy 10 pizzas, get the next one free (up to Rs ...)".
// A stamp = one piece of an item from the chosen categories (default Pizza) in a FULLY PAID, not cancelled order from the day loyalty
// was switched on: pizzas inside a deal count, a half & half counts as one pizza (two halves of 0.5). Stamps are worked out from the
// orders every time (nothing to go wrong when an order is edited or cancelled). When the customer has enough stamps, the cashier
// taps "Use reward" on an unpaid order: a discount "Loyalty reward" of up to the reward value. Each reward uses `target` stamps.
const db = require("./db");

db.exec(`CREATE TABLE IF NOT EXISTS loyalty_rewards (
  id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL UNIQUE, phone_key TEXT NOT NULL, stamps INTEGER NOT NULL, value REAL NOT NULL,
  at TEXT NOT NULL, staff TEXT
)`);
db.exec("CREATE INDEX IF NOT EXISTS idx_loyalty_phone ON loyalty_rewards(phone_key)");

const money = (n) => Math.round(Number(n) * 100) / 100;
const keyOf = (p) => { const d = String(p || "").replace(/\D/g, ""); return d.length >= 7 ? d.slice(-10) : ""; };
let getSetting = (k, d) => d, setSetting = () => {};

function settings() {
  let s = {}; try { s = JSON.parse(getSetting("loyalty", "{}")) || {}; } catch {}
  return { on: !!s.on, target: Number.isInteger(s.target) && s.target >= 2 ? s.target : 10, value: Number(s.value) > 0 ? Number(s.value) : 1000,
    categories: Array.isArray(s.categories) && s.categories.length ? s.categories.map(String) : ["Pizza"], since: s.since || null };
}
function save(b, todayStr) {
  const cur = settings();
  const target = b.target === undefined ? cur.target : Number(b.target);
  if (!Number.isInteger(target) || target < 2 || target > 50) throw Object.assign(new Error("Stamps for a reward: 2 to 50"), { status: 400 });
  const value = b.value === undefined ? cur.value : Number(b.value);
  if (!(value > 0 && value <= 100000)) throw Object.assign(new Error("Reward value must be more than 0"), { status: 400 });
  const cats = b.categories === undefined ? cur.categories : (Array.isArray(b.categories) ? b.categories : String(b.categories).split(",")).map((x) => String(x).trim()).filter(Boolean).slice(0, 10);
  if (!cats.length) throw Object.assign(new Error("Choose at least one category that earns stamps"), { status: 400 });
  const on = b.on === undefined ? cur.on : !!b.on;
  const next = { on, target, value: money(value), categories: cats, since: on ? cur.since || todayStr : cur.since };
  setSetting("loyalty", JSON.stringify(next));
  return next;
}

// all orders of one phone (last 10 digits), newest first
function ordersOf(key) {
  if (!key) return [];
  const tail = key.slice(-7);
  return db.prepare("SELECT id, order_no, order_date, status, total, paid, phone FROM orders WHERE phone LIKE ? ORDER BY id DESC LIMIT 2000")
    .all("%" + tail.split("").join("%") + "%").filter((o) => keyOf(o.phone) === key);
}
// stamps one order earns (pieces of the chosen categories)
function stampsOfOrder(orderId, cats) {
  const set = new Set(cats.map((c) => c.trim().toLowerCase()));
  const rows = db.prepare(
    `SELECT oi.qty, COALESCE(oi.share, 1) share, (SELECT m.category FROM menu_items m WHERE m.name = oi.item_name ORDER BY m.active DESC, m.id LIMIT 1) cat
     FROM order_items oi WHERE oi.order_id = ? AND oi.qty > 0`).all(orderId);
  return rows.reduce((a, r) => a + (r.cat && set.has(String(r.cat).trim().toLowerCase()) ? r.qty * r.share : 0), 0);
}
function card(phone) {
  const s = settings(), key = keyOf(phone);
  if (!s.on || !key) return null;
  const orders = ordersOf(key).filter((o) => o.status !== "cancelled" && (!s.since || o.order_date >= s.since));
  const earned = Math.floor(orders.filter((o) => o.paid >= o.total - 0.005 && o.total > 0).reduce((a, o) => a + stampsOfOrder(o.id, s.categories), 0) + 1e-9);
  // a reward on an order that was cancelled later gives its stamps back
  const used = db.prepare("SELECT COALESCE(SUM(r.stamps),0) n FROM loyalty_rewards r JOIN orders o ON o.id = r.order_id WHERE r.phone_key = ? AND o.status != 'cancelled'").get(key).n;
  const balance = Math.max(0, earned - used);
  return { on: true, target: s.target, value: s.value, categories: s.categories, earned, used, stamps: balance, rewards: Math.floor(balance / s.target), toNext: s.target - (balance % s.target) };
}

function mount(app, { auth, R, today, nowIso, getOrder, broadcast }) {
  getSetting = auth.getSetting; setSetting = auth.setSetting;
  const { HttpError } = auth;
  const wrap = (fn) => (req, res) => {
    try { fn(req, res); }
    catch (e) { res.status(e.status || 500).json({ error: e.status ? e.message : "Server error" }); if (!e.status) console.error(e); }
  };
  app.get("/api/loyalty", R("waiter", "cashier"), wrap((req, res) => res.json(settings())));
  app.put("/api/loyalty", R("manager"), wrap((req, res) => {
    const s = save(req.body || {}, today());
    auth.audit(req.user, "loyalty.settings", `${s.on ? "on" : "off"}: ${s.target} ${s.categories.join("/")} = Rs ${s.value} off`);
    res.json(s);
  }));
  app.get("/api/loyalty/card", R("waiter", "cashier"), wrap((req, res) => res.json(card(req.query.phone) || { on: settings().on, stamps: 0, rewards: 0 })));
  // use one reward on an order that is not paid yet
  app.post("/api/orders/:id/loyalty", R("cashier"), wrap((req, res) => {
    const id = Number(req.params.id);
    const o = db.prepare("SELECT * FROM orders WHERE id = ?").get(id);
    if (!o) throw new HttpError(404, "order not found");
    if (o.status === "cancelled") throw new HttpError(400, "This order is cancelled");
    if (o.paid > 0) throw new HttpError(400, "Use the reward before taking payment");
    if (db.prepare("SELECT 1 FROM loyalty_rewards WHERE order_id = ?").get(id)) throw new HttpError(409, "A reward is already used on this order");
    const c = card(o.phone);
    if (!c) throw new HttpError(400, settings().on ? "This order has no customer phone number" : "Loyalty is switched off");
    if (c.rewards < 1) throw new HttpError(400, `Not enough stamps yet (${c.stamps} of ${c.target})`);
    const room = money(o.subtotal - o.discount);
    const value = money(Math.min(c.value, room));
    if (!(value > 0)) throw new HttpError(400, "Nothing left on this order to take the reward off");
    db.transaction(() => {
      db.prepare("UPDATE orders SET discount = discount + ?, total = total - ?, discount_reason = ?, updated_at = ? WHERE id = ?")
        .run(value, value, (o.discount > 0 && o.discount_reason ? o.discount_reason + " + " : "") + "Loyalty reward", nowIso(), id);
      db.prepare("INSERT INTO loyalty_rewards (order_id, phone_key, stamps, value, at, staff) VALUES (?, ?, ?, ?, ?, ?)").run(id, keyOf(o.phone), c.target, value, nowIso(), req.user.name);
    })();
    auth.audit(req.user, "loyalty.use", `#${o.order_no}: Rs ${value} off (${c.target} stamps, phone ...${keyOf(o.phone).slice(-4)})`);
    const out = getOrder(id);
    res.json(out); broadcast("order_updated", out);
  }));
  app.delete("/api/orders/:id/loyalty", R("cashier"), wrap((req, res) => {
    const id = Number(req.params.id);
    const o = db.prepare("SELECT * FROM orders WHERE id = ?").get(id), r = db.prepare("SELECT * FROM loyalty_rewards WHERE order_id = ?").get(id);
    if (!o || !r) throw new HttpError(404, "No reward on this order");
    if (o.paid > 0) throw new HttpError(400, "The order is already (part) paid");
    db.transaction(() => {
      const reason = String(o.discount_reason || "").replace(/( \+ )?Loyalty reward$/, "") || null;
      db.prepare("UPDATE orders SET discount = MAX(0, discount - ?), total = total + ?, discount_reason = ?, updated_at = ? WHERE id = ?").run(r.value, r.value, reason, nowIso(), id);
      db.prepare("DELETE FROM loyalty_rewards WHERE id = ?").run(r.id);
    })();
    auth.audit(req.user, "loyalty.undo", `#${o.order_no}: Rs ${r.value}`);
    const out = getOrder(id);
    res.json(out); broadcast("order_updated", out);
  }));
}

module.exports = { mount, card, settings, keyOf, stampsOfOrder };
