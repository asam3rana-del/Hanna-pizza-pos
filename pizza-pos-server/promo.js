// Step 251: promo codes ("FRIDAY20" = 20% off, "WELCOME" = Rs 200 off...).
// The manager makes codes (Promo codes page): % or Rs off, smallest order, most a % code can take off, from / to date, weekdays,
// hours (happy hour), how many times in all and per customer phone. The cashier types the code on an unpaid order (Today's orders >
// Promo): the discount is added with the reason "Promo FRIDAY20". If the order is changed later, a % code is worked out again on the new
// amount (a Rs code stays, but never more than the order). One code per order; it can sit next to a loyalty reward.
// Uses of cancelled orders do not count.
const db = require("./db");

db.exec(`
CREATE TABLE IF NOT EXISTS promos (
  id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL UNIQUE COLLATE NOCASE, kind TEXT NOT NULL, value REAL NOT NULL,
  min_order REAL NOT NULL DEFAULT 0, max_off REAL, date_from TEXT, date_to TEXT, weekdays TEXT NOT NULL DEFAULT '[]',
  hour_from INTEGER, hour_to INTEGER, max_uses INTEGER, per_phone INTEGER, needs_phone INTEGER NOT NULL DEFAULT 0,
  note TEXT, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, created_by TEXT
);
CREATE TABLE IF NOT EXISTS promo_uses (
  id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL UNIQUE, promo_id INTEGER NOT NULL, code TEXT NOT NULL,
  phone_key TEXT, value REAL NOT NULL, at TEXT NOT NULL, staff TEXT
);
`);

const money = (n) => Math.round(Number(n) * 100) / 100;
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const keyOf = (p) => { const d = String(p || "").replace(/\D/g, ""); return d.length >= 7 ? d.slice(-10) : ""; };
const err = (status, message) => Object.assign(new Error(message), { status });
const wd = (s) => { try { const a = JSON.parse(s || "[]"); return Array.isArray(a) ? a : []; } catch { return []; } };

function clean(b, cur = {}) {
  const v = (k, d) => (b[k] === undefined ? (cur[k] === undefined ? d : cur[k]) : b[k]);
  const code = String(v("code", "")).trim().toUpperCase();
  if (!/^[A-Z0-9_-]{3,20}$/.test(code)) throw err(400, "Code: 3 to 20 letters / digits (like FRIDAY20)");
  const kind = v("kind", "percent") === "amount" ? "amount" : "percent";
  const value = Number(v("value", 0));
  if (!(value > 0) || (kind === "percent" && value > 100) || value > 100000) throw err(400, kind === "percent" ? "Percent must be 1 to 100" : "Rs off must be more than 0");
  const num = (k, name, max = 1000000) => { const x = v(k, null); if (x === null || x === "" || x === undefined) return null; const n = Number(x); if (!(n >= 0 && n <= max)) throw err(400, name + " must be 0 or more"); return n; };
  const minOrder = num("min_order", "Smallest order") || 0, maxOff = num("max_off", "Most off");
  const dateOk = (s) => s === null || s === "" || /^\d{4}-\d{2}-\d{2}$/.test(String(s));
  const from = v("date_from", null) || null, to = v("date_to", null) || null;
  if (!dateOk(from) || !dateOk(to)) throw err(400, "Dates must be YYYY-MM-DD");
  if (from && to && to < from) throw err(400, "The end date is before the start date");
  let days = b.weekdays === undefined ? wd(cur.weekdays) : b.weekdays;
  if (!Array.isArray(days) || days.some((x) => !Number.isInteger(x) || x < 0 || x > 6)) throw err(400, "Weekdays: 0 (Sun) to 6 (Sat)");
  days = [...new Set(days)].sort();
  const hf = num("hour_from", "Hour", 23), ht = num("hour_to", "Hour", 24);
  if ((hf === null) !== (ht === null)) throw err(400, "Give both hours (from and to) or none");
  if (hf !== null && (!Number.isInteger(hf) || !Number.isInteger(ht) || hf === ht)) throw err(400, "Hours are whole hours, from and to not the same");
  const maxUses = num("max_uses", "Times in all"), perPhone = num("per_phone", "Times per customer");
  return { code, kind, value: money(value), min_order: money(minOrder), max_off: maxOff === null ? null : money(maxOff), date_from: from, date_to: to,
    weekdays: JSON.stringify(days), hour_from: hf, hour_to: ht, max_uses: maxUses === null ? null : Math.floor(maxUses), per_phone: perPhone === null ? null : Math.floor(perPhone),
    needs_phone: perPhone !== null || !!v("needs_phone", 0) ? 1 : 0, note: String(v("note", "") || "").trim().slice(0, 80) || null, active: v("active", 1) ? 1 : 0 };
}

const usesOf = (promoId, exceptOrder = 0) => db.prepare("SELECT COUNT(*) n FROM promo_uses u JOIN orders o ON o.id = u.order_id WHERE u.promo_id = ? AND o.status != 'cancelled' AND u.order_id != ?").get(promoId, exceptOrder).n;
const usesByPhone = (promoId, key, exceptOrder = 0) => db.prepare("SELECT COUNT(*) n FROM promo_uses u JOIN orders o ON o.id = u.order_id WHERE u.promo_id = ? AND u.phone_key = ? AND o.status != 'cancelled' AND u.order_id != ?").get(promoId, key, exceptOrder).n;
// what the code takes off this order (the part of the order not already taken off by other discounts)
function valueFor(p, room) {
  let v = p.kind === "percent" ? room * p.value / 100 : p.value;
  if (p.max_off !== null && p.max_off !== undefined) v = Math.min(v, p.max_off);
  return money(Math.max(0, Math.min(v, room)));
}
// can this code be used on this order now? Returns the promo or throws a plain message.
function check(code, o, todayStr, now = new Date()) {
  const p = db.prepare("SELECT * FROM promos WHERE code = ? COLLATE NOCASE").get(String(code || "").trim());
  if (!p || !p.active) throw err(404, "Code not found (check the spelling)");
  if (p.date_from && todayStr < p.date_from) throw err(400, `This code starts on ${p.date_from}`);
  if (p.date_to && todayStr > p.date_to) throw err(400, `This code ended on ${p.date_to}`);
  const days = wd(p.weekdays);
  if (days.length && !days.includes(now.getDay())) throw err(400, `This code works only on ${days.map((d) => DAYS[d]).join(", ")}`);
  if (p.hour_from !== null && p.hour_from !== undefined) {
    const h = now.getHours(), inside = p.hour_from < p.hour_to ? h >= p.hour_from && h < p.hour_to : h >= p.hour_from || h < p.hour_to;
    if (!inside) throw err(400, `This code works only from ${p.hour_from}:00 to ${p.hour_to}:00`);
  }
  if (o.subtotal < p.min_order) throw err(400, `The order must be at least Rs ${p.min_order} (items) for this code`);
  if (p.max_uses !== null && p.max_uses !== undefined && usesOf(p.id, o.id) >= p.max_uses) throw err(400, "This code has been used up");
  const key = keyOf(o.phone);
  if (p.needs_phone && !key) throw err(400, "This code needs the customer's phone number on the order");
  if (p.per_phone !== null && p.per_phone !== undefined && usesByPhone(p.id, key, o.id) >= p.per_phone) throw err(400, `This customer already used this code${p.per_phone > 1 ? " " + p.per_phone + " times" : ""}`);
  return p;
}
const withReason = (reason, code) => (reason ? reason + " + " : "") + "Promo " + code;
const withoutReason = (reason, code) => String(reason || "").replace(new RegExp("( \\+ )?Promo " + code.replace(/[-_]/g, "\\$&") + "$"), "") || null;

// after an order is changed: work the code out again on the new amount (inside the edit's transaction)
function reprice(orderId) {
  const u = db.prepare("SELECT * FROM promo_uses WHERE order_id = ?").get(orderId);
  if (!u) return;
  const p = db.prepare("SELECT * FROM promos WHERE id = ?").get(u.promo_id), o = db.prepare("SELECT * FROM orders WHERE id = ?").get(orderId);
  if (!p || !o) return;
  const otherOff = Math.max(0, money(o.discount - u.value));
  const nv = valueFor(p, Math.max(0, money(o.subtotal - otherOff)));
  if (Math.abs(nv - u.value) < 0.005) return;
  const d = money(nv - u.value);
  db.prepare("UPDATE orders SET discount = discount + ?, total = total - ? WHERE id = ?").run(d, d, orderId);
  db.prepare("UPDATE promo_uses SET value = ? WHERE id = ?").run(nv, u.id);
}

function mount(app, { auth, R, today, nowIso, getOrder, broadcast }) {
  const { HttpError } = auth;
  const wrap = (fn) => (req, res) => {
    try { fn(req, res); }
    catch (e) { res.status(e.status || 500).json({ error: e.status ? e.message : "Server error" }); if (!e.status) console.error(e); }
  };
  const stats = (id) => db.prepare(`SELECT COUNT(*) uses, COALESCE(SUM(u.value),0) off, COALESCE(SUM(o.total),0) sales FROM promo_uses u JOIN orders o ON o.id = u.order_id WHERE u.promo_id = ? AND o.status != 'cancelled'`).get(id);
  const view = (p) => ({ ...p, weekdays: wd(p.weekdays), active: !!p.active, needs_phone: !!p.needs_phone, ...(() => { const s = stats(p.id); return { uses: s.uses, off: money(s.off), sales: money(s.sales) }; })() });
  app.get("/api/promos", R("manager"), wrap((req, res) => res.json(db.prepare("SELECT * FROM promos ORDER BY active DESC, id DESC").all().map(view))));
  app.post("/api/promos", R("manager"), wrap((req, res) => {
    const p = clean(req.body || {});
    if (db.prepare("SELECT 1 FROM promos WHERE code = ? COLLATE NOCASE").get(p.code)) throw new HttpError(409, `${p.code} already exists`);
    const id = Number(db.prepare(`INSERT INTO promos (code, kind, value, min_order, max_off, date_from, date_to, weekdays, hour_from, hour_to, max_uses, per_phone, needs_phone, note, active, created_at, created_by)
      VALUES (@code, @kind, @value, @min_order, @max_off, @date_from, @date_to, @weekdays, @hour_from, @hour_to, @max_uses, @per_phone, @needs_phone, @note, @active, @at, @by)`).run({ ...p, at: nowIso(), by: req.user.name }).lastInsertRowid);
    auth.audit(req.user, "promo.add", `${p.code}: ${p.kind === "percent" ? p.value + "%" : "Rs " + p.value} off`);
    res.status(201).json({ id });
  }));
  app.put("/api/promos/:id", R("manager"), wrap((req, res) => {
    const cur = db.prepare("SELECT * FROM promos WHERE id = ?").get(Number(req.params.id));
    if (!cur) throw new HttpError(404, "Not found");
    const p = clean(req.body || {}, cur);
    if (p.code !== cur.code && db.prepare("SELECT 1 FROM promos WHERE code = ? COLLATE NOCASE AND id != ?").get(p.code, cur.id)) throw new HttpError(409, `${p.code} already exists`);
    db.prepare(`UPDATE promos SET code=@code, kind=@kind, value=@value, min_order=@min_order, max_off=@max_off, date_from=@date_from, date_to=@date_to, weekdays=@weekdays,
      hour_from=@hour_from, hour_to=@hour_to, max_uses=@max_uses, per_phone=@per_phone, needs_phone=@needs_phone, note=@note, active=@active WHERE id=@id`).run({ ...p, id: cur.id });
    auth.audit(req.user, "promo.edit", `${p.code}${p.active ? "" : " (off)"}`);
    res.json({ ok: true });
  }));

  app.post("/api/orders/:id/promo", R("cashier"), wrap((req, res) => {
    const id = Number(req.params.id), o = db.prepare("SELECT * FROM orders WHERE id = ?").get(id);
    if (!o) throw new HttpError(404, "order not found");
    if (o.status === "cancelled") throw new HttpError(400, "This order is cancelled");
    if (o.paid > 0) throw new HttpError(400, "Add the code before taking payment");
    if (db.prepare("SELECT 1 FROM promo_uses WHERE order_id = ?").get(id)) throw new HttpError(409, "A code is already on this order. Remove it first.");
    const p = check((req.body || {}).code, o, today());
    const value = valueFor(p, Math.max(0, money(o.subtotal - o.discount)));
    if (!(value > 0)) throw new HttpError(400, "Nothing left on this order to take off");
    db.transaction(() => {
      db.prepare("UPDATE orders SET discount = discount + ?, total = total - ?, discount_reason = ?, updated_at = ? WHERE id = ?").run(value, value, withReason(o.discount > 0 ? o.discount_reason : "", p.code), nowIso(), id);
      db.prepare("INSERT INTO promo_uses (order_id, promo_id, code, phone_key, value, at, staff) VALUES (?, ?, ?, ?, ?, ?, ?)").run(id, p.id, p.code, keyOf(o.phone) || null, value, nowIso(), req.user.name);
    })();
    auth.audit(req.user, "promo.use", `#${o.order_no}: ${p.code} Rs ${value} off`);
    const out = getOrder(id); res.json(out); broadcast("order_updated", out);
  }));
  app.delete("/api/orders/:id/promo", R("cashier"), wrap((req, res) => {
    const id = Number(req.params.id), o = db.prepare("SELECT * FROM orders WHERE id = ?").get(id), u = db.prepare("SELECT * FROM promo_uses WHERE order_id = ?").get(id);
    if (!o || !u) throw new HttpError(404, "No code on this order");
    if (o.paid > 0) throw new HttpError(400, "The order is already (part) paid");
    db.transaction(() => {
      db.prepare("UPDATE orders SET discount = MAX(0, discount - ?), total = total + ?, discount_reason = ?, updated_at = ? WHERE id = ?").run(u.value, u.value, withoutReason(o.discount_reason, u.code), nowIso(), id);
      db.prepare("DELETE FROM promo_uses WHERE id = ?").run(u.id);
    })();
    auth.audit(req.user, "promo.remove", `#${o.order_no}: ${u.code}`);
    const out = getOrder(id); res.json(out); broadcast("order_updated", out);
  }));
}

module.exports = { mount, check, valueFor, reprice, clean };
