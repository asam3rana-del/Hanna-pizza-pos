// Delivery: riders, "out for delivery" hand-over, and the cash a rider brings back.
const db = require("./db");
const events = require("./events");   // phone alerts (Step 23)
const tracking = require("./tracking");   // Step 244

module.exports = function mount(app, { auth, R, getOrder, broadcast, today, nowIso, r2, canSee, ownOnly }) {
  const { HttpError } = auth;
  const wrap = (fn) => (req, res) => {
    try { fn(req, res); }
    catch (e) { res.status(e.status || 500).json({ error: e.status ? e.message : "Server error" }); if (!e.status) console.error(e); }
  };
  const due = (o) => Math.max(0, r2(o.total - o.paid));

  // ---------- riders ----------
  function riderList(includeInactive) {
    const riders = db.prepare(`SELECT * FROM riders ${includeInactive ? "" : "WHERE active = 1"} ORDER BY active DESC, name`).all();
    const orders = db.prepare(
      `SELECT rider_id, delivery_status, total, paid FROM orders
       WHERE rider_id IS NOT NULL AND status != 'cancelled' AND delivery_status IN ('assigned','out','delivered')`).all();
    return riders.map((r) => {
      const mine = orders.filter((o) => o.rider_id === r.id);
      return { ...r,
        assigned: mine.filter((o) => o.delivery_status === "assigned").length,
        out: mine.filter((o) => o.delivery_status === "out").length,
        toCollect: r2(mine.filter((o) => o.delivery_status === "delivered").reduce((a, o) => a + Math.max(0, o.total - o.paid), 0)) };
    });
  }
  app.get("/api/riders", R("waiter", "cashier"), wrap((req, res) => res.json(riderList(req.query.all && req.user.role === "manager"))));

  const cleanRider = (b) => {
    const name = String(b?.name ?? "").trim();
    if (!name || name.length > 40) throw new HttpError(400, "Rider name is required (max 40 characters)");
    return { name, phone: String(b?.phone ?? "").trim().slice(0, 30) || null };
  };
  app.post("/api/riders", R(), wrap((req, res) => {
    const r = cleanRider(req.body);
    if (db.prepare("SELECT 1 FROM riders WHERE LOWER(name) = LOWER(?) AND active = 1").get(r.name)) throw new HttpError(400, "A rider with this name already exists");
    const id = db.prepare("INSERT INTO riders (name, phone) VALUES (?, ?)").run(r.name, r.phone).lastInsertRowid;
    auth.audit(req.user, "rider.add", r.name);
    res.status(201).json({ id });
  }));
  app.put("/api/riders/:id", R(), wrap((req, res) => {
    const id = Number(req.params.id), cur = db.prepare("SELECT * FROM riders WHERE id = ?").get(id);
    if (!cur) throw new HttpError(404, "Rider not found");
    const b = req.body || {}, r = cleanRider({ name: b.name ?? cur.name, phone: b.phone ?? cur.phone });
    const active = b.active === undefined ? cur.active : b.active ? 1 : 0;
    if (!active) {
      const busy = db.prepare("SELECT COUNT(*) c FROM orders WHERE rider_id = ? AND (delivery_status IN ('assigned','out') OR (delivery_status = 'delivered' AND total > paid AND status != 'cancelled'))").get(id).c;
      if (busy) throw new HttpError(400, "This rider still has orders or cash to hand over. Finish those first.");
    }
    db.prepare("UPDATE riders SET name = ?, phone = ?, active = ? WHERE id = ?").run(r.name, r.phone, active, id);
    auth.audit(req.user, "rider.edit", `${r.name}${active ? "" : " (removed)"}`);
    res.json({ ok: true });
  }));

  // ---------- delivery board ----------
  // today's delivery orders + any older one that is still open (assigned / out / delivered with cash not yet handed in)
  app.get("/api/delivery/orders", R("waiter", "cashier"), wrap((req, res) => {
    const ids = db.prepare(
      `SELECT id FROM orders WHERE type = 'delivery' AND (order_date = ? OR
         (status != 'cancelled' AND (delivery_status IN ('assigned','out','failed') OR (delivery_status = 'delivered' AND total > paid))))
       ORDER BY id DESC`).all(today());
    res.json(ids.map((r) => getOrder(r.id)).filter((o) => canSee(req, o)));   // Step 38: a waiter under the "own orders" rule sees only theirs
  }));

  // body: { action: "assign" | "unassign" | "out" | "delivered" | "failed", rider_id?, note? }
  const FLOW = ["assign", "unassign", "out", "delivered", "failed"];
  app.patch("/api/orders/:id/delivery", R("waiter", "cashier"), wrap((req, res) => {
    const id = Number(req.params.id), b = req.body || {}, action = b.action;
    if (!FLOW.includes(action)) throw new HttpError(400, "action must be one of " + FLOW.join(", "));
    deliveryAction(req, res, id, action, b, null);
  }));
  // Step 243: one place for the delivery steps, used by the delivery board and by the rider's own screen (onlyRider = that rider's id)
  // Step 260: news for the rider's own phone (Android app alerts): a delivery given to him, taken off him, ready to pick up, cancelled, changed
  const riderNews = [];
  const assignedNews = (o) => ({ type: "rider_assigned", rider_id: o.rider_id, order_id: o.id, order_no: o.order_no, address: o.address || "", zone: o.delivery_zone || "",
    ready: ["ready", "served", "completed"].includes(o.status), due: r2(Math.max(0, (o.total || 0) - (o.paid || 0))) });
  function deliveryAction(req, res, id, action, b, onlyRider) {
    riderNews.length = 0;
    const order = db.transaction(() => {
      const o = db.prepare("SELECT * FROM orders WHERE id = ?").get(id);
      if (o && onlyRider === null && !canSee(req, o)) throw new HttpError(404, "Order not found");
      if (!o) throw new HttpError(404, "order not found");
      if (onlyRider !== null) {
        if (o.rider_id !== onlyRider) throw new HttpError(404, "This order is not yours");
        if (action === "out" && o.delivery_status !== "assigned") throw new HttpError(400, "Only an order given to you (waiting) can be picked up");
      }
      if (o.type !== "delivery") throw new HttpError(400, "This is not a delivery order");
      if (o.status === "cancelled") throw new HttpError(400, "This order is cancelled");
      const st = o.delivery_status;
      const useRider = () => {
        const rid = b.rider_id !== undefined && b.rider_id !== null && b.rider_id !== "" ? Number(b.rider_id) : o.rider_id;
        const r = rid ? db.prepare("SELECT * FROM riders WHERE id = ? AND active = 1").get(rid) : null;
        if (!r) throw new HttpError(400, "Choose a rider first");
        return r;
      };
      if (action === "assign") {
        if (st === "out" || st === "delivered") throw new HttpError(400, "The order is already " + (st === "out" ? "out for delivery" : "delivered"));
        const r = useRider();
        if (o.rider_id && o.rider_id !== r.id) riderNews.push({ type: "rider_unassigned", rider_id: o.rider_id, order_id: id, order_no: o.order_no });   // Step 260: given to another rider
        db.prepare("UPDATE orders SET rider_id = ?, rider_name = ?, delivery_status = 'assigned', delivery_note = NULL, updated_at = ? WHERE id = ?").run(r.id, r.name, nowIso(), id);
        auth.audit(req.user, "delivery.assign", `#${o.order_no} -> ${r.name}`);
      } else if (action === "unassign") {
        if (st !== "assigned" && st !== "failed") throw new HttpError(400, "Only a waiting order can be unassigned");
        db.prepare("UPDATE orders SET rider_id = NULL, rider_name = NULL, delivery_status = NULL, delivery_note = NULL, updated_at = ? WHERE id = ?").run(nowIso(), id);
        if (o.rider_id) riderNews.push({ type: "rider_unassigned", rider_id: o.rider_id, order_id: id, order_no: o.order_no });   // Step 260
        auth.audit(req.user, "delivery.unassign", `#${o.order_no}`);
      } else if (action === "out") {
        if (st === "out" || st === "delivered") throw new HttpError(400, "The order is already " + (st === "out" ? "out for delivery" : "delivered"));
        if (!["ready", "served", "completed"].includes(o.status)) throw new HttpError(400, "The kitchen has not finished this order yet");
        const r = useRider();
        db.prepare("UPDATE orders SET rider_id = ?, rider_name = ?, delivery_status = 'out', out_at = ?, delivery_note = NULL, status = CASE WHEN status = 'ready' THEN 'served' ELSE status END, updated_at = ? WHERE id = ?")
          .run(r.id, r.name, nowIso(), nowIso(), id);
        auth.audit(req.user, "delivery.out", `#${o.order_no} with ${r.name}, to collect Rs ${due(o)}`);
      } else if (action === "delivered") {
        if (st !== "out") throw new HttpError(400, "The order is not out for delivery");
        db.prepare("UPDATE orders SET delivery_status = 'delivered', delivered_at = ?, updated_at = ? WHERE id = ?").run(nowIso(), nowIso(), id);
        // Step 268: paid in advance (before cooking) -> finished once it is delivered
        db.prepare("UPDATE orders SET status = 'completed' WHERE id = ? AND status = 'served' AND total > 0 AND paid >= total - 0.004").run(id);
        auth.audit(req.user, "delivery.delivered", `#${o.order_no} by ${o.rider_name}`);
      } else if (action === "failed") {
        if (st !== "out") throw new HttpError(400, "The order is not out for delivery");
        const note = String(b.note ?? "").trim();
        if (note.length < 2) throw new HttpError(400, "Write why it could not be delivered");
        db.prepare("UPDATE orders SET delivery_status = 'failed', delivery_note = ?, updated_at = ? WHERE id = ?").run(note.slice(0, 120), nowIso(), id);
        db.prepare("INSERT INTO delivery_failures (order_id, order_no, date, at, rider_name, reason, total, staff) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
          .run(id, o.order_no, today(), nowIso(), o.rider_name || null, note.replace(/\s+/g, " ").slice(0, 120), o.total || 0, req.user.name);   // Step 62
        auth.audit(req.user, "delivery.failed", `#${o.order_no} (${note})`);
      }
      if (action === "assign") { const n = db.prepare("SELECT * FROM orders WHERE id = ?").get(id); if (n.rider_id !== o.rider_id || st !== "assigned") riderNews.push(assignedNews(n)); }   // Step 260
      tracking.log(id, action, req.user.name, action === "failed" ? String(b.note ?? "").trim().slice(0, 120) : ["assign", "out"].includes(action) ? "rider " + (db.prepare("SELECT rider_name FROM orders WHERE id = ?").get(id) || {}).rider_name : null);   // Step 244
      return getOrder(id);
    })();
    res.json(order);
    broadcast("order_updated", order);
    for (const n of riderNews.splice(0)) events.push({ ...n, rider_only: true });   // Step 260: only after the change is saved
    // the cashier's phone hears when a rider is back with a problem or with cash to hand in (Android app, Step 23)
    if (action === "failed" || action === "delivered") {
      events.push({ type: action === "failed" ? "delivery_failed" : "delivery_delivered", order_id: id, order_no: order.order_no, rider_name: order.rider_name || null,
        due: action === "delivered" ? due(order) : 0, note: action === "failed" ? (order.delivery_note || "") : "" });
    }
  }

  // ---------- Step 243: the rider's own screen (role "rider") ----------
  // The rider login is tied to a rider (riders.staff_id): the first time, to an active rider with the same name, else a new rider is made.
  function myRider(user) {
    let r = db.prepare("SELECT * FROM riders WHERE staff_id = ? AND active = 1").get(user.id);
    if (r) return r;
    r = db.prepare("SELECT * FROM riders WHERE LOWER(name) = LOWER(?) AND active = 1 AND staff_id IS NULL ORDER BY id LIMIT 1").get(user.name);
    if (r) { db.prepare("UPDATE riders SET staff_id = ? WHERE id = ?").run(user.id, r.id); return { ...r, staff_id: user.id }; }
    const id = Number(db.prepare("INSERT INTO riders (name, phone, staff_id) VALUES (?, NULL, ?)").run(String(user.name).slice(0, 40), user.id).lastInsertRowid);
    auth.audit(user, "rider.add", `${user.name} (own login)`);
    return db.prepare("SELECT * FROM riders WHERE id = ?").get(id);
  }
  const forRider = (o) => ({ id: o.id, order_no: o.order_no, order_date: o.order_date, status: o.status, ready: ["ready", "served", "completed"].includes(o.status),
    delivery_status: o.delivery_status, customer_name: o.customer_name, phone: o.phone, address: o.address, delivery_zone: o.delivery_zone, note: o.note,
    customer_note: o.customer_note || "", delivery_note: o.delivery_note, total: o.total, paid: o.paid, due: due(o), out_at: o.out_at, delivered_at: o.delivered_at,
    items: (o.items || []).filter((i) => i.qty > 0).map((i) => ({ id: i.id, item_name: i.item_name, size: i.size, qty: i.qty, note: i.note, parent_id: i.parent_id, part: i.part, share: i.share })) });
  const riderOnly = (req) => { if (req.user.role !== "rider") throw new HttpError(403, "This screen is for rider logins"); return myRider(req.user); };
  // Step 260: the rider's phone waits here for his own news (same long wait as /api/events)
  app.get("/api/rider/events", R("rider"), wrap((req, res) => {
    const r = riderOnly(req);
    events.poll(req, res, (e) => e.rider_id === r.id && /^(rider_|order_ready$)/.test(e.type));
  }));
  app.get("/api/rider/me", R("rider"), wrap((req, res) => {
    const r = riderOnly(req);
    const rows = db.prepare(
      `SELECT id FROM orders WHERE rider_id = ? AND type = 'delivery' AND status != 'cancelled' AND
         (delivery_status IN ('assigned','out') OR (delivery_status = 'delivered' AND (total > paid OR order_date = ?)) OR (delivery_status = 'failed' AND order_date = ?))
       ORDER BY CASE delivery_status WHEN 'out' THEN 0 WHEN 'assigned' THEN 1 WHEN 'failed' THEN 2 ELSE 3 END, id`).all(r.id, today(), today());
    const orders = rows.map((x) => forRider(getOrder(x.id)));
    const toHand = orders.filter((o) => o.delivery_status === "delivered" && o.due > 0);
    let fuel = null; try { const f = require("./fuel").riderDay(r, today()); fuel = { trips: f.trips, due: f.due, paid: f.paid, left: f.left }; } catch {}   // Step 249
    res.json({ rider: { id: r.id, name: r.name }, fuel, orders, toCollect: r2(toHand.reduce((a, o) => a + o.due, 0)), toCollectCount: toHand.length,
      deliveredToday: orders.filter((o) => o.delivery_status === "delivered" && String(o.delivered_at || "").length && o.order_date === today()).length });
  }));
  // body: { action: "out" (picked up) | "delivered" | "failed", note? }
  app.post("/api/rider/orders/:id", R("rider"), wrap((req, res) => {
    const r = riderOnly(req), b = req.body || {};
    if (!["out", "delivered", "failed"].includes(b.action)) throw new HttpError(400, "action must be out, delivered or failed");
    deliveryAction(req, res, Number(req.params.id), b.action, { ...b, rider_id: r.id }, r.id);
  }));

  // ---------- cash handed in by a rider ----------
  // body: { counted, order_ids?, note? }. Every delivered order of the rider that still has money due is paid in cash.
  app.post("/api/riders/:id/settle", R("cashier"), wrap((req, res) => {
    const rid = Number(req.params.id), b = req.body || {};
    const rider = db.prepare("SELECT * FROM riders WHERE id = ?").get(rid);
    if (!rider) throw new HttpError(404, "Rider not found");
    const counted = Number(b.counted);
    if (!Number.isFinite(counted) || counted < 0 || String(b.counted ?? "").trim() === "") throw new HttpError(400, "Enter the cash the rider handed over (0 or more)");
    const day = db.prepare("SELECT closed FROM cash_days WHERE date = ?").get(today());
    if (day && day.closed) throw new HttpError(400, "Today's cash drawer is closed. A manager must reopen the day (Cash screen) first.");
    const result = db.transaction(() => {
      let list = db.prepare(
        `SELECT * FROM orders WHERE rider_id = ? AND delivery_status = 'delivered' AND status != 'cancelled' AND total > paid ORDER BY id`).all(rid);
      if (Array.isArray(b.order_ids)) { const want = new Set(b.order_ids.map(Number)); list = list.filter((o) => want.has(o.id)); }
      if (!list.length) throw new HttpError(400, "This rider has no delivered orders with cash to collect");
      const expected = r2(list.reduce((a, o) => a + due(o), 0));
      const ins = db.prepare("INSERT INTO payments (order_id, order_no, date, at, method, tendered, applied, staff) VALUES (?, ?, ?, ?, 'cash', ?, ?, ?)");
      for (const o of list) {
        const d = due(o);
        ins.run(o.id, o.order_no, today(), nowIso(), d, d, req.user.name);
        const methods = db.prepare("SELECT DISTINCT method FROM payments WHERE order_id = ?").all(o.id).map((r) => r.method);
        db.prepare("UPDATE orders SET paid = total, payment_method = ?, status = 'completed', updated_at = ? WHERE id = ?")
          .run(methods.length > 1 ? "split" : methods[0], nowIso(), o.id);
      }
      const diff = r2(counted - expected);
      db.prepare("INSERT INTO rider_settlements (rider_id, rider_name, date, at, expected, counted, difference, orders, note, staff) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(rid, rider.name, today(), nowIso(), expected, counted, diff, JSON.stringify(list.map((o) => o.order_no)), String(b.note ?? "").trim().slice(0, 120) || null, req.user.name);
      list.forEach((o) => tracking.log(o.id, "settled", req.user.name, `${rider.name} handed in the cash`));   // Step 244
      auth.audit(req.user, "rider.settle", `${rider.name}: orders ${list.map((o) => "#" + o.order_no).join(",")} expected Rs ${expected}, got Rs ${counted}, difference ${diff}`);
      return { expected, counted, difference: diff, orders: list.map((o) => o.id) };
    })();
    result.orders.forEach((id) => broadcast("order_updated", getOrder(id)));
    res.json({ expected: result.expected, counted: result.counted, difference: result.difference, orders: result.orders.length });
  }));

  app.get("/api/delivery/settlements", R("cashier"), wrap((req, res) => {
    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date)) ? req.query.date : today();
    const rows = db.prepare("SELECT * FROM rider_settlements WHERE date = ? ORDER BY id DESC").all(date);
    res.json(rows.map((r) => ({ ...r, orders: JSON.parse(r.orders) })));
  }));
};
