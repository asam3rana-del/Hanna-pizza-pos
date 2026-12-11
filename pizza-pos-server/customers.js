// Step 40: who the regular customers are. A customer is a phone number (last 10 digits, so 0300-1234567,
// +92 300 1234567 and 03001234567 are the same person), taken from live (not cancelled) orders.
// Used by Reports ("Best customers") and by the Customers CSV. Manager only; nothing here is written to the database.
const db = require("./db");

const money = (n) => Math.round(Number(n || 0) * 100) / 100;
const keyOf = (phone) => {
  const d = String(phone || "").replace(/\D/g, "");
  return d.length >= 7 ? d.slice(-10) : null;
};

// Every customer who ordered between `from` and `to` (YYYY-MM-DD, business dates), best spender first.
// `before` is true when the same phone had a live order on an earlier date: a customer who came back, not a new one.
function list(from, to) {
  // Step 261: only the orders of the period are read in full; for the time before it, one line per phone number
  // (first order date), so a report for today does not walk through every order of the year.
  const rows = db.prepare(
    `SELECT order_date, created_at, id, customer_name, phone, total, paid FROM orders
     WHERE order_date BETWEEN ? AND ? AND status != 'cancelled' AND phone IS NOT NULL AND TRIM(phone) != ''
     ORDER BY order_date, id`).all(from, to);
  const by = new Map();
  if (from > "0000-01-01") {
    for (const p of db.prepare(`SELECT phone, MIN(order_date) f FROM orders
        WHERE order_date < ? AND status != 'cancelled' AND phone IS NOT NULL AND TRIM(phone) != '' GROUP BY phone`).all(from)) {
      const k = keyOf(p.phone);
      if (!k) continue;
      const c = by.get(k);
      if (!c) by.set(k, { key: k, name: "", phone: "", orders: 0, spent: 0, owes: 0, first: p.f, last: null, before: true });
      else if (p.f < c.first) c.first = p.f;
    }
  }
  for (const o of rows) {
    const k = keyOf(o.phone);
    if (!k) continue;
    let c = by.get(k);
    if (!c) { c = { key: k, name: "", phone: "", orders: 0, spent: 0, owes: 0, first: o.order_date, last: null, before: false }; by.set(k, c); }
    if (o.order_date < from) { c.before = true; continue; }
    c.orders += 1; c.spent += Number(o.total) || 0; c.last = o.order_date;
    c.owes += Math.max(0, (Number(o.total) || 0) - (Number(o.paid) || 0));   // Step 90: money still not paid on this customer's live orders
    if (o.customer_name && String(o.customer_name).trim()) c.name = String(o.customer_name).trim();   // rows run oldest to newest, so the newest name wins
    c.phone = String(o.phone).trim();
  }
  return [...by.values()].filter((c) => c.orders > 0)
    .map((c) => ({ name: c.name, phone: c.phone, orders: c.orders, spent: money(c.spent), owes: money(c.owes), avg: money(c.spent / c.orders), first: c.first, last: c.last, before: c.before }))
    .sort((a, b) => b.spent - a.spent || b.orders - a.orders || (a.phone < b.phone ? -1 : 1));
}

// Summary for the Reports screen. Orders without a usable phone number (most dine-in) are only counted, not listed.
function report(from, to) {
  const all = list(from, to);
  const liveOrders = db.prepare(
    "SELECT COUNT(*) n FROM orders WHERE order_date BETWEEN ? AND ? AND status != 'cancelled'").get(from, to).n;
  const named = all.reduce((a, c) => a + c.orders, 0);
  return {
    customers: all.length,
    cameBack: all.filter((c) => c.before).length,                    // had ordered before this period
    repeat: all.filter((c) => !c.before && c.orders >= 2).length,    // new this period and ordered more than once
    fresh: all.filter((c) => !c.before && c.orders === 1).length,    // new this period, one order so far
    orders: named, otherOrders: Math.max(liveOrders - named, 0),      // orders with / without a phone number
    spent: money(all.reduce((a, c) => a + c.spent, 0)),
    top: all.slice(0, 10)
  };
}

// Step 44: the Customers screen. Every phone number that has a live order or a saved note, matched on name or phone digits.
// Newest order first (numbers with only a note come last). Used by cashier / manager only.
// Step 46: `opts.sort` = "recent" (default) | "orders" | "spent"; `opts.lapsedDays` (1..3650) keeps only customers whose last
// order is more than that many days before `opts.today` (YYYY-MM-DD, the business date). Note-only numbers are never "lapsed".
const SEARCH_LIMIT = 50;
const SORTS = new Set(["recent", "orders", "spent"]);
function daysBefore(day, n) {
  const d = new Date(day + "T00:00:00Z");
  if (Number.isNaN(d.getTime())) return null;
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
}
function search(q, opts = {}) {
  const sort = SORTS.has(opts.sort) ? opts.sort : "recent";
  const lapsedDays = Math.floor(Number(opts.lapsedDays));   // Step 90: opts.owesOnly keeps only customers with unpaid money
  const cutoff = lapsedDays >= 1 && lapsedDays <= 3650 && opts.today ? daysBefore(String(opts.today), lapsedDays) : null;
  const text = String(q || "").trim().toLowerCase(), digits = text.replace(/\D/g, "");
  const all = list("0000-01-01", "9999-12-31");   // every order ever, same rules as Best customers (cancelled and phone-less orders ignored)
  const notes = new Map(db.prepare("SELECT phone_key, note FROM customer_notes").all().map((r) => [r.phone_key, r.note]));
  const rows = all.map((c) => ({ ...c, key: keyOf(c.phone), note: notes.get(keyOf(c.phone)) || "" }));
  const seen = new Set(rows.map((r) => r.key));
  for (const [k, note] of notes) if (!seen.has(k)) rows.push({ name: "", phone: k, orders: 0, spent: 0, owes: 0, avg: 0, first: null, last: null, before: false, key: k, note });
  const hit = (r) => !text || (r.name && r.name.toLowerCase().includes(text)) || (digits.length >= 3 && r.key.includes(digits.length > 10 ? digits.slice(-10) : digits)) || (r.note && r.note.toLowerCase().includes(text));
  const byRecent = (a, b) => (b.last || "") < (a.last || "") ? -1 : (b.last || "") > (a.last || "") ? 1 : (a.phone < b.phone ? -1 : 1);
  const by = { recent: byRecent,
    orders: (a, b) => b.orders - a.orders || b.spent - a.spent || byRecent(a, b),
    spent: (a, b) => b.spent - a.spent || b.orders - a.orders || byRecent(a, b) }[sort];
  const out = rows.filter(hit).filter((r) => !opts.owesOnly || r.owes > 0.004).filter((r) => !cutoff || (r.orders > 0 && r.last < cutoff)).sort((a, b) => (!a.orders - !b.orders) || by(a, b));   // note-only numbers always last
  // Step 48: `opts.all` returns every match (for the CSV download) instead of the first 50.
  return { total: out.length, customers: (opts.all ? out : out.slice(0, SEARCH_LIMIT)).map(({ key, before, first, ...c }) => c) };
}

// Step 45: the last few orders of one phone number, for the Customers screen (cashier / manager). Same matching as the lookup:
// last 10 digits, cancelled orders ignored. Items are a short text like "2 x Fajita (Large), 1 x Coke".
function recent(phone, limit = 5) {
  const digits = String(phone || "").replace(/\D/g, "");
  if (digits.length < 7) return [];
  const key = digits.slice(-10), tail = digits.slice(-7);
  const itemSql = db.prepare("SELECT item_name, size, qty FROM order_items WHERE order_id = ? AND qty > 0 ORDER BY id");
  return db.prepare("SELECT id, order_no, order_date, type, phone, total FROM orders WHERE status != 'cancelled' AND phone LIKE ? ORDER BY id DESC LIMIT 400")
    .all("%" + tail.split("").join("%") + "%")
    .filter((o) => keyOf(o.phone) === key).slice(0, limit)
    .map((o) => ({ id: o.id, order_no: o.order_no, date: o.order_date, type: o.type, total: money(o.total),
      items: itemSql.all(o.id).map((i) => `${i.qty} x ${i.item_name}${i.size && i.size !== "Regular" ? " (" + i.size + ")" : ""}`).join(", ") }));
}

module.exports = { list, report, keyOf, search, recent };
