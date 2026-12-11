// Step 244: order tracking. Every step of an order (taken, changed, cooking, ready, served, given to a rider, out, delivered,
// could not deliver, paid, refunded, cancelled, rider's cash handed in) is written with its time and who did it, so the cashier /
// manager can see the whole story of one order and how long each part took. Orders from before this step get a story from the times
// that were already kept (taken, ready, out, delivered, payments, refunds).
// Also the customer board: a big screen for the counter with the order NUMBERS that are being made and that are ready (no names).
const db = require("./db");

db.exec(`CREATE TABLE IF NOT EXISTS order_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL, at TEXT NOT NULL, kind TEXT NOT NULL, staff TEXT, detail TEXT
)`);
db.exec("CREATE INDEX IF NOT EXISTS idx_order_events ON order_events(order_id, id)");
// Step 245: the code in a customer's tracking link (random, 12 letters/digits: can not be guessed from the order number)
try { db.exec("ALTER TABLE orders ADD COLUMN track_code TEXT"); } catch {}
db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_track ON orders(track_code)");
const crypto = require("crypto");
function trackCode(orderId) {
  const o = db.prepare("SELECT track_code FROM orders WHERE id = ?").get(orderId);
  if (!o) return null;
  if (o.track_code) return o.track_code;
  const A = "abcdefghjkmnpqrstuvwxyz23456789";
  for (let i = 0; i < 5; i++) {
    const b = crypto.randomBytes(12); let c = ""; for (const x of b) c += A[x % A.length];
    try { db.prepare("UPDATE orders SET track_code = ? WHERE id = ? AND track_code IS NULL").run(c, orderId); break; } catch {}
  }
  return db.prepare("SELECT track_code FROM orders WHERE id = ?").get(orderId).track_code;
}
// What the customer sees: no address, phone, items' prices or staff names. Only today's and yesterday's orders.
function publicView(code, shopName) {
  if (!/^[a-z0-9]{6,40}$/.test(String(code || ""))) return null;
  const o = db.prepare("SELECT * FROM orders WHERE track_code = ?").get(code);
  if (!o) return null;
  if (Date.now() - Date.parse(o.created_at) > 36 * 36e5) return { expired: true, shop: shopName || "" };
  const ev = (k) => (db.prepare("SELECT at FROM order_events WHERE order_id = ? AND kind = ? ORDER BY id LIMIT 1").get(o.id, k) || {}).at || null;
  const cooking = ev("preparing"), ready = ev("ready") || o.ready_at, out = ev("out") || o.out_at, done = ev("delivered") || o.delivered_at || ev("served");
  const steps = o.type === "delivery"
    ? [["Order received", o.created_at], ["Being cooked", cooking], ["Ready", ready], ["On the way", out], ["Delivered", o.delivery_status === "delivered" ? done : null]]
    : [["Order received", o.created_at], ["Being cooked", cooking], ["Ready", ready], [o.type === "dine-in" ? "Served" : "Collected", ["served", "completed"].includes(o.status) ? done || o.updated_at : null]];
  const items = db.prepare("SELECT item_name, size, qty, parent_id, part, share FROM order_items WHERE order_id = ? AND qty > 0 ORDER BY id").all(o.id);
  return {
    shop: shopName || "", order_no: o.order_no, type: o.type, cancelled: o.status === "cancelled",
    failed: o.delivery_status === "failed", rider: o.delivery_status === "out" && o.rider_name ? String(o.rider_name).split(/\s+/)[0] : null,
    steps: steps.map(([label, at]) => ({ label, at: at || null })),
    items: items.filter((i) => !i.parent_id).map((i) => `${i.qty}x ${i.item_name}${i.size && i.size !== "Regular" ? " (" + i.size + ")" : ""}`),
    due: o.status === "cancelled" ? 0 : Math.max(0, Math.round((o.total - o.paid) * 100) / 100),
  };
}

const LABEL = {
  created: "Order taken", edited: "Order changed", new: "Back to New (undo)", preparing: "Kitchen started cooking", ready: "Ready",
  served: "Served / handed over", completed: "Completed", cancelled: "Cancelled", paid: "Payment", refunded: "Refund",
  assign: "Given to rider", unassign: "Rider taken off", out: "Out for delivery", delivered: "Delivered", failed: "Could not deliver",
  settled: "Rider's cash handed in",
};

// never lets a tracking problem stop the real work
function log(orderId, kind, staff, detail) {
  try {
    db.prepare("INSERT INTO order_events (order_id, at, kind, staff, detail) VALUES (?, ?, ?, ?, ?)")
      .run(Number(orderId), new Date().toISOString(), String(kind), staff ? String(staff).slice(0, 40) : null, detail == null ? null : String(detail).slice(0, 200));
  } catch (e) { console.error("tracking:", e.message); }
}

const mins = (a, b) => (a && b ? Math.round((Date.parse(b) - Date.parse(a)) / 6000) / 10 : null);

function timeline(orderId) {
  const o = db.prepare("SELECT * FROM orders WHERE id = ?").get(orderId);
  if (!o) return null;
  let steps = db.prepare("SELECT at, kind, staff, detail FROM order_events WHERE order_id = ? ORDER BY at, id").all(orderId);
  const fromEvents = steps.length > 0;
  if (!fromEvents) {                                  // an older order: rebuild what can be rebuilt
    steps = [{ at: o.created_at, kind: "created", staff: o.created_by || null, detail: `${o.type} Rs ${o.total}` }];
    if (o.ready_at) steps.push({ at: o.ready_at, kind: "ready", staff: null, detail: null });
    if (o.out_at) steps.push({ at: o.out_at, kind: "out", staff: null, detail: o.rider_name ? "with " + o.rider_name : null });
    if (o.delivered_at) steps.push({ at: o.delivered_at, kind: "delivered", staff: null, detail: null });
    for (const p of db.prepare("SELECT at, method, applied, staff FROM payments WHERE order_id = ? ORDER BY id").all(orderId)) steps.push({ at: p.at, kind: "paid", staff: p.staff, detail: `Rs ${p.applied} ${p.method}` });
    try { for (const r of db.prepare("SELECT at, method, amount, staff, reason FROM refunds WHERE order_id = ? ORDER BY id").all(orderId)) steps.push({ at: r.at, kind: "refunded", staff: r.staff, detail: `Rs ${r.amount} ${r.method} (${r.reason})` }); } catch {}
    if (o.status === "cancelled") steps.push({ at: o.updated_at, kind: "cancelled", staff: null, detail: o.cancel_reason || null });
    steps.sort((a, b) => String(a.at).localeCompare(String(b.at)));
  }
  const first = (k) => (steps.find((s) => s.kind === k) || {}).at || null;
  const start = o.created_at, cook = first("preparing"), ready = first("ready") || o.ready_at, out = first("out") || o.out_at, done = first("delivered") || o.delivered_at || first("served");
  return {
    id: o.id, order_no: o.order_no, order_date: o.order_date, type: o.type, status: o.status, delivery_status: o.delivery_status || null,
    rider_name: o.rider_name || null, phone: o.phone || null, customer_name: o.customer_name || null, total: o.total, paid: o.paid,
    fromEvents,
    steps: steps.map((s) => ({ ...s, label: LABEL[s.kind] || s.kind, sinceStart: mins(start, s.at) })),
    times: { waitBeforeCooking: mins(start, cook), cooking: mins(cook, ready), kitchen: mins(start, ready), onTheRoad: mins(out, first("delivered") || o.delivered_at), total: mins(start, done) },
  };
}

module.exports = function mount(app, { auth, R, canSee, today, getOrder }) {
  app.get("/api/orders/:id/timeline", R("waiter", "cashier"), (req, res) => {
    const o = getOrder(Number(req.params.id));
    if (!o || !canSee(req, o)) return res.status(404).json({ error: "order not found" });
    res.json(timeline(o.id));
  });
};
// Customer board (no login: it shows only order numbers, never names, phones or money). Delivery orders are left out
// (the customer is not in the shop). Ready numbers stay on the board for 20 minutes or until served. server.js serves it before the login wall.
function board(day) {
    const rows = db.prepare(`SELECT order_no, type, status, ready_at, updated_at FROM orders WHERE order_date = ? AND type != 'delivery' AND status IN ('new','preparing','ready') ORDER BY order_no`).all(day);
    const now = Date.now();
    return {
      preparing: rows.filter((r) => r.status !== "ready").map((r) => ({ no: r.order_no, type: r.type })),
      ready: rows.filter((r) => r.status === "ready" && now - Date.parse(r.ready_at || r.updated_at) < 20 * 6e4).map((r) => ({ no: r.order_no, type: r.type })),
    };
}
module.exports.log = log;
module.exports.timeline = timeline;
module.exports.LABEL = LABEL;
module.exports.board = board;
module.exports.trackCode = trackCode;
module.exports.publicView = publicView;
