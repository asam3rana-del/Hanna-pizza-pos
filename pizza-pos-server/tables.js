// Dining tables: the map (free / kitchen busy / waiting to pay), move a table, join two tables into one bill.
const db = require("./db");

module.exports = function mount(app, { auth, R, getOrder, broadcast, nowIso, r2, printChange, slipIsText, stock, reservations }) {
  const { HttpError } = auth;
  const wrap = (fn) => (req, res) => {
    try { fn(req, res); }
    catch (e) { res.status(e.status || 500).json({ error: e.status ? e.message : "Server error" }); if (!e.status) console.error(e); }
  };
  const OPEN = ["new", "preparing", "ready", "served"];
  const RANK = { new: 0, preparing: 1, ready: 2, served: 3 };
  const key = (s) => String(s ?? "").trim().toLowerCase();

  const configured = () => db.prepare("SELECT COUNT(*) c FROM tables WHERE active = 1").get().c > 0;
  // the table name exactly as the manager wrote it (or null when it is not in the list)
  const canonical = (name) => db.prepare("SELECT name FROM tables WHERE active = 1 AND name = ?").get(String(name ?? "").trim())?.name ?? null;

  function openOrders(name) {
    return db.prepare(
      `SELECT id FROM orders WHERE type = 'dine-in' AND status IN ('new','preparing','ready','served') AND LOWER(TRIM(COALESCE(table_no,''))) = ? ORDER BY id`)
      .all(key(name)).map((r) => getOrder(r.id));
  }

  function map() {
    const booked = reservations ? reservations.todayByTable() : new Map();      // today's waiting bookings (Step 24)
    const rows = db.prepare(
      `SELECT id, order_no, table_no, status, total, paid, created_at FROM orders
       WHERE type = 'dine-in' AND status IN ('new','preparing','ready','served') AND TRIM(COALESCE(table_no,'')) != '' ORDER BY id`).all();
    const items = db.prepare(
      `SELECT order_id, item_name, size, qty FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE type = 'dine-in' AND status IN ('new','preparing','ready','served'))`).all();
    const by = new Map();
    for (const o of rows) {
      const k = key(o.table_no); if (!by.has(k)) by.set(k, { name: String(o.table_no).trim(), orders: [] });
      by.get(k).orders.push({ id: o.id, order_no: o.order_no, status: o.status, total: o.total, paid: o.paid, created_at: o.created_at,
        items: items.filter((i) => i.order_id === o.id).map((i) => `${i.qty}× ${i.item_name}${i.size && i.size !== "Regular" ? " (" + i.size + ")" : ""}`).join(", ") });
    }
    const state = (g) => !g ? "free" : g.orders.some((o) => o.status !== "served") ? "kitchen" : "bill";
    const view = (name, extra) => {
      const g = by.get(key(name));
      return { name, ...extra, state: state(g), reservation: booked.get(key(name)) || null, orders: g ? g.orders : [],
        due: g ? r2(g.orders.reduce((a, o) => a + Math.max(0, o.total - o.paid), 0)) : 0, since: g ? g.orders[0].created_at : null };
    };
    const tables = db.prepare("SELECT * FROM tables WHERE active = 1 ORDER BY LENGTH(name), name").all();
    const known = new Set(tables.map((t) => key(t.name)));
    return {
      configured: tables.length > 0,
      tables: tables.map((t) => view(t.name, { id: t.id, seats: t.seats })),
      extras: [...by.values()].filter((g) => !known.has(key(g.name))).map((g) => view(g.name, { id: null, seats: null, extra: true }))
    };
  }
  app.get("/api/tables", R("waiter", "cashier"), wrap((req, res) => res.json(map())));

  // ---------- manage the list (manager) ----------
  const cleanName = (n) => {
    const v = String(n ?? "").trim();
    if (!v || v.length > 12) throw new HttpError(400, "Table name is required (max 12 characters)");
    return v;
  };
  const seatsOf = (v) => { if (v === undefined || v === null || v === "") return null; const n = Math.round(Number(v)); if (!(n >= 1 && n <= 99)) throw new HttpError(400, "Seats must be between 1 and 99"); return n; };

  app.post("/api/tables", R(), wrap((req, res) => {
    const name = cleanName(req.body?.name);
    if (db.prepare("SELECT 1 FROM tables WHERE name = ?").get(name)) throw new HttpError(400, "A table with this name already exists");
    const id = db.prepare("INSERT INTO tables (name, seats) VALUES (?, ?)").run(name, seatsOf(req.body?.seats)).lastInsertRowid;
    auth.audit(req.user, "table.add", name);
    res.status(201).json({ id });
  }));
  // body: { from: 1, to: 12, prefix?: "T", seats? }  adds T1..T12 (existing names are skipped)
  app.post("/api/tables/bulk", R(), wrap((req, res) => {
    const from = Math.round(Number(req.body?.from)), to = Math.round(Number(req.body?.to)), prefix = String(req.body?.prefix ?? "").trim().slice(0, 6);
    if (!(from >= 0 && to >= from && to - from < 100)) throw new HttpError(400, "Give a range such as 1 to 12 (at most 100 tables)");
    const seats = seatsOf(req.body?.seats), ins = db.prepare("INSERT OR IGNORE INTO tables (name, seats) VALUES (?, ?)");
    let added = 0;
    db.transaction(() => { for (let n = from; n <= to; n++) added += ins.run(prefix + n, seats).changes; })();
    auth.audit(req.user, "table.bulk", `${prefix}${from}-${prefix}${to}, ${added} added`);
    res.status(201).json({ added });
  }));
  app.put("/api/tables/:id", R(), wrap((req, res) => {
    const id = Number(req.params.id), cur = db.prepare("SELECT * FROM tables WHERE id = ?").get(id);
    if (!cur) throw new HttpError(404, "Table not found");
    const b = req.body || {}, name = b.name === undefined ? cur.name : cleanName(b.name);
    const active = b.active === undefined ? cur.active : b.active ? 1 : 0;
    if ((name !== cur.name || !active) && openOrders(cur.name).length) throw new HttpError(400, "This table has open orders. Finish or move them first.");
    if ((name !== cur.name || !active) && reservations && reservations.hasWaiting(cur.name)) throw new HttpError(400, "A booking is waiting for this table. Change or cancel the booking first.");
    if (name.toLowerCase() !== cur.name.toLowerCase() && db.prepare("SELECT 1 FROM tables WHERE name = ?").get(name)) throw new HttpError(400, "A table with this name already exists");
    db.prepare("UPDATE tables SET name = ?, seats = ?, active = ? WHERE id = ?").run(name, b.seats === undefined ? cur.seats : seatsOf(b.seats), active, id);
    auth.audit(req.user, "table.edit", `${cur.name}${name !== cur.name ? " -> " + name : ""}${active ? "" : " (removed)"}`);
    res.json({ ok: true });
  }));

  // ---------- move a whole table ----------
  const pushChange = (orderId, text) => {
    const o = db.prepare("SELECT kitchen_changes FROM orders WHERE id = ?").get(orderId);
    let list = []; try { list = o.kitchen_changes ? JSON.parse(o.kitchen_changes) : []; } catch {}
    return JSON.stringify([...list, text].slice(-30));
  };
  const announce = (orders, changes) => {
    orders.forEach((o) => broadcast("order_edited", o));
    return { orders, changes };
  };

  // body: { from, to }  every open order of table "from" goes to the free table "to"
  app.post("/api/tables/transfer", R("waiter", "cashier"), wrap((req, res) => {
    const from = String(req.body?.from ?? "").trim(), to0 = String(req.body?.to ?? "").trim();
    const to = configured() ? canonical(to0) : to0;
    if (!to) throw new HttpError(400, "Choose a table from the list");
    if (key(from) === key(to)) throw new HttpError(400, "Choose a different table");
    const ids = db.transaction(() => {
      const src = openOrders(from);
      if (!src.length) throw new HttpError(400, `Table ${from} has no open order`);
      if (openOrders(to).length) throw new HttpError(400, `Table ${to} is not free. Use "Join tables" to put both on one bill.`);
      src.forEach((o) => db.prepare("UPDATE orders SET table_no = ?, kitchen_changes = ?, edit_count = edit_count + 1, updated_at = ? WHERE id = ?")
        .run(to, pushChange(o.id, `TABLE: ${o.table_no} -> ${to}`), nowIso(), o.id));
      return src.map((o) => o.id);
    })();
    const orders = ids.map(getOrder), changes = [`TABLE: ${from} -> ${to}`];
    auth.audit(req.user, "table.transfer", `${from} -> ${to} (orders ${orders.map((o) => "#" + o.order_no).join(", ")})`);
    res.json(announce(orders, changes));
    if (slipIsText()) orders.forEach((o) => printChange(o, changes));
  }));

  // body: { from, to }  all open orders of both tables become ONE order (the oldest one at "to") so there is one bill
  app.post("/api/tables/merge", R("cashier"), wrap((req, res) => {
    const from = String(req.body?.from ?? "").trim(), to0 = String(req.body?.to ?? "").trim();
    const to = configured() ? (canonical(to0) || to0) : to0;
    if (key(from) === key(to)) throw new HttpError(400, "Choose a different table");
    const out = db.transaction(() => {
      const a = openOrders(from), b = openOrders(to);
      if (!a.length) throw new HttpError(400, `Table ${from} has no open order`);
      if (!b.length) throw new HttpError(400, `Table ${to} is free. Use "Move table" instead.`);
      const target = b[0], sources = [...b.slice(1), ...a];
      const all = [target, ...sources];
      const moveRows = (table) => db.prepare(`UPDATE ${table} SET order_id = ?, order_no = ? WHERE order_id = ?`);
      const mvPay = moveRows("payments"), mvRef = moveRows("refunds");
      const lines = [];
      for (const s of sources) {
        const n = db.prepare("SELECT COALESCE(SUM(qty),0) q FROM order_items WHERE order_id = ?").get(s.id).q;
        db.prepare("UPDATE order_items SET order_id = ?, fresh = 1 WHERE order_id = ?").run(target.id, s.id);
        mvPay.run(target.id, target.order_no, s.id); mvRef.run(target.id, target.order_no, s.id);
        db.prepare("UPDATE orders SET status = 'cancelled', merged_into = ?, paid = 0, refunded = 0, kitchen_changes = NULL, updated_at = ? WHERE id = ?").run(target.id, nowIso(), s.id);
        lines.push(`JOINED: ${n} item(s) from #${s.order_no} (table ${s.table_no})`);
      }
      if (stock) { sources.forEach((s) => stock.sync(s.id, { restore: true })); stock.sync(target.id); }   // moved items: given back by the source, taken by the target
      const subtotal = db.prepare("SELECT COALESCE(SUM(line_total),0) v FROM order_items WHERE order_id = ?").get(target.id).v;
      const discount = Math.min(subtotal, all.reduce((x, o) => x + o.discount, 0));
      const paid = all.reduce((x, o) => x + o.paid, 0), refunded = all.reduce((x, o) => x + o.refunded, 0);
      const methods = db.prepare("SELECT DISTINCT method FROM payments WHERE order_id = ?").all(target.id).map((r) => r.method);
      const status = all.map((o) => o.status).sort((x, y) => RANK[x] - RANK[y])[0];     // the least finished one, so the kitchen still sees it
      db.prepare(`UPDATE orders SET table_no = ?, subtotal = ?, discount = ?, total = ?, paid = ?, refunded = ?, payment_method = ?, status = ?,
                    kitchen_changes = ?, edit_count = edit_count + 1, updated_at = ? WHERE id = ?`)
        .run(to, subtotal, discount, subtotal - discount, r2(paid), r2(refunded), methods.length > 1 ? "split" : methods[0] || null, status,
             JSON.stringify([...(target.kitchen_changes || []), ...lines].slice(-30)), nowIso(), target.id);
      db.prepare("UPDATE orders SET split_cfg = NULL WHERE id = ?").run(target.id);        // the items changed: a bill split must be made again
      return { targetId: target.id, sourceIds: sources.map((s) => s.id), lines };
    })();
    if (stock) stock.notify();
    const order = getOrder(out.targetId);
    out.sourceIds.forEach((id) => broadcast("order_updated", getOrder(id)));
    auth.audit(req.user, "table.merge", `${from} + ${to} -> #${order.order_no} (Rs ${order.total})`);
    res.json(announce([order], out.lines));
    if (slipIsText()) printChange(order, out.lines);
  }));

  return { configured, canonical };
};
