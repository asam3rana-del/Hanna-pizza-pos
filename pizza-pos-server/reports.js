// Sales reports (manager) and cash drawer / day closing (cashier + manager).
const db = require("./db");
const customers = require("./customers");
const bills = require("./bills");

module.exports = function mount(app, { auth, R, businessDate, HttpError }) {
  const wrap = (fn) => (req, res) => {
    try { fn(req, res); }
    catch (e) { res.status(e.status || 500).json({ error: e.status ? e.message : "Server error" }); if (!e.status) console.error(e); }
  };
  const num = (v) => Number(v);
  const money = (n) => Math.round(Number(n) * 100) / 100;

  function validDate(s) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s))) return false;
    const [y, m, d] = s.split("-").map(Number), dt = new Date(y, m - 1, d);
    return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
  }
  function range(q) {
    const t = businessDate();
    const from = q.from || q.date || t, to = q.to || q.date || from;
    if (!validDate(from) || !validDate(to)) throw new HttpError(400, "Dates must look like 2026-10-03");
    if (from > to) throw new HttpError(400, "'From' date is after 'To' date");
    if ((new Date(to) - new Date(from)) / 86400000 > 366) throw new HttpError(400, "Choose a range of one year or less");
    return { from, to, today: t };
  }

  // ---------------- delivery speed (Step 52) ----------------
  // Minutes from the order being placed to the rider leaving ("wait") and from leaving to delivered ("ride").
  // Only delivered orders that have both times (orders delivered before Step 12 timestamps are skipped).
  const LATE_MIN = 45;
  function deliverySpeed(from, to) {
    const rows = db.prepare(
      `SELECT order_no, COALESCE(rider_name,'(no rider)') rider,
              ROUND((julianday(out_at) - julianday(created_at)) * 1440, 1) wait,
              ROUND((julianday(delivered_at) - julianday(out_at)) * 1440, 1) ride,
              ROUND((julianday(delivered_at) - julianday(created_at)) * 1440, 1) total
       FROM orders
       WHERE order_date BETWEEN ? AND ? AND status != 'cancelled' AND type = 'delivery' AND delivery_status = 'delivered'
         AND out_at IS NOT NULL AND delivered_at IS NOT NULL`).all(from, to)
      .filter((r) => r.wait >= 0 && r.ride >= 0);
    if (!rows.length) return { count: 0, lateMinutes: LATE_MIN };
    const avg = (a, k) => Math.round(a.reduce((x, r) => x + r[k], 0) / a.length);
    const riders = new Map();
    rows.forEach((r) => { const a = riders.get(r.rider) || []; a.push(r); riders.set(r.rider, a); });
    return {
      count: rows.length, lateMinutes: LATE_MIN,
      avgWait: avg(rows, "wait"), avgRide: avg(rows, "ride"), avgTotal: avg(rows, "total"),
      late: rows.filter((r) => r.total > LATE_MIN).length,
      byRider: [...riders.entries()].map(([rider, a]) => ({ rider, count: a.length, avgRide: avg(a, "ride"), avgTotal: avg(a, "total"), late: a.filter((r) => r.total > LATE_MIN).length }))
        .sort((x, y) => y.count - x.count),
      slowest: rows.slice().sort((a, b) => b.total - a.total).slice(0, 5)
        .map((r) => ({ order_no: r.order_no, rider: r.rider, wait: Math.round(r.wait), ride: Math.round(r.ride), total: Math.round(r.total) }))
    };
  }

  // ---------------- kitchen speed (Step 53) ----------------
  // Minutes from the order being placed to the kitchen's first "Ready". Orders from before Step 53 have no time and are skipped.
  const SLOW_KITCHEN_MIN = 20;
  function kitchenSpeed(from, to) {
    const rows = db.prepare(
      `SELECT order_no, type, ROUND((julianday(ready_at) - julianday(created_at)) * 1440, 1) mins
       FROM orders WHERE order_date BETWEEN ? AND ? AND status != 'cancelled' AND ready_at IS NOT NULL`).all(from, to)
      .filter((r) => r.mins >= 0);
    if (!rows.length) return { count: 0, slowMinutes: SLOW_KITCHEN_MIN };
    const avg = (a) => Math.round(a.reduce((x, r) => x + r.mins, 0) / a.length);
    const types = new Map();
    rows.forEach((r) => { const a = types.get(r.type) || []; a.push(r); types.set(r.type, a); });
    return {
      count: rows.length, slowMinutes: SLOW_KITCHEN_MIN, avg: avg(rows),
      slow: rows.filter((r) => r.mins > SLOW_KITCHEN_MIN).length,
      byType: [...types.entries()].map(([type, a]) => ({ type, count: a.length, avg: avg(a), slow: a.filter((r) => r.mins > SLOW_KITCHEN_MIN).length }))
        .sort((x, y) => y.count - x.count),
      slowest: rows.slice().sort((a, b) => b.mins - a.mins).slice(0, 5).map((r) => ({ order_no: r.order_no, type: r.type, mins: Math.round(r.mins) }))
    };
  }

  // ---------------- compare with the period just before (Step 55) ----------------
  // Same number of days, ending the day before `from`. Cancelled orders are not counted (same as the sales figures).
  function addDays(d, n) {
    const [y, m, dd] = d.split("-").map(Number), t = new Date(Date.UTC(y, m - 1, dd + n));
    return t.toISOString().slice(0, 10);
  }
  function previous(from, to) {
    const days = Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1;
    const pTo = addDays(from, -1), pFrom = addDays(from, -days);
    const t = db.prepare(
      "SELECT COUNT(*) orders, COALESCE(SUM(total),0) sales FROM orders WHERE order_date BETWEEN ? AND ? AND status != 'cancelled'").get(pFrom, pTo);
    return { from: pFrom, to: pTo, days, orders: t.orders, sales: money(t.sales), avgOrder: t.orders ? money(t.sales / t.orders) : 0 };
  }

  // ---------------- items that did not sell (Step 56) ----------------
  // Active menu items with no sale in the period (matched by name, cancelled orders ignored) and the 5 slowest sellers.
  // Only for periods of 7 days or more: for one day almost everything "did not sell".
  const MIN_DAYS_NOT_SOLD = 7;
  function slowItems(from, to) {
    const days = Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1;
    if (days < MIN_DAYS_NOT_SOLD) return { days, minDays: MIN_DAYS_NOT_SOLD, notSold: [], slowest: [] };
    const sold = db.prepare(
      `SELECT oi.item_name name, SUM(oi.qty) qty, COALESCE(SUM(oi.line_total),0) sales
       FROM order_items oi JOIN orders o ON o.id = oi.order_id
       WHERE o.order_date BETWEEN ? AND ? AND o.status != 'cancelled' GROUP BY oi.item_name`).all(from, to);
    const soldNames = new Set(sold.map((r) => r.name));
    const menu = db.prepare("SELECT name, category FROM menu_items WHERE active = 1 ORDER BY category, name").all();
    const active = new Set(menu.map((m) => m.name));
    const notSold = menu.filter((m) => !soldNames.has(m.name)).map((m) => ({ name: m.name, category: m.category }));
    const slowest = sold.filter((r) => active.has(r.name)).sort((a, b) => a.qty - b.qty || a.sales - b.sales).slice(0, 5)
      .map((r) => ({ name: r.name, qty: r.qty, sales: money(r.sales) }));
    return { days, minDays: MIN_DAYS_NOT_SOLD, notSold: notSold.slice(0, 40), notSoldCount: notSold.length, slowest: slowest };
  }

  // ---------------- weekday pattern (Step 57) ----------------
  // Average sales and orders for each day of the week, over days that had orders. Only for periods of 14 days or more
  // (so each weekday has at least two chances to show up).
  const MIN_DAYS_WEEKDAY = 14;
  function weekdays(from, to) {
    const days = Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1;
    if (days < MIN_DAYS_WEEKDAY) return { days, minDays: MIN_DAYS_WEEKDAY, rows: [] };
    const perDay = db.prepare(
      `SELECT order_date d, COUNT(*) orders, COALESCE(SUM(total),0) sales FROM orders
       WHERE order_date BETWEEN ? AND ? AND status != 'cancelled' GROUP BY order_date`).all(from, to);
    const acc = Array.from({ length: 7 }, (_, i) => ({ weekday: i, days: 0, orders: 0, sales: 0 }));
    perDay.forEach((r) => {
      const [y, m, d] = r.d.split("-").map(Number), w = new Date(Date.UTC(y, m - 1, d)).getUTCDay();   // 0 = Sunday
      acc[w].days++; acc[w].orders += r.orders; acc[w].sales += r.sales;
    });
    const rows = acc.filter((a) => a.days).map((a) => ({ weekday: a.weekday, days: a.days, avgSales: money(a.sales / a.days), avgOrders: Math.round(a.orders / a.days * 10) / 10 }));
    const best = rows.length ? Math.max(...rows.map((r) => r.avgSales)) : 0;
    return { days, minDays: MIN_DAYS_WEEKDAY, rows: rows.map((r) => ({ ...r, best: r.avgSales === best })) };
  }

  // ---------------- end-of-day summary for the manager (Step 58) ----------------
  function daySummary(date) {
    const x = summary(date, date);
    return { orders: x.orders, sales: x.sales, avgOrder: x.avgOrder, discount: x.discount, unpaid: x.unpaid,
      cancelled: x.cancelled.orders, refunds: x.refunds, byMethod: x.byMethod.map((m) => ({ method: m.method, amount: m.amount })) };
  }

  // ---------------- discounts by reason (Step 60) ----------------
  // Capital letters and extra spaces do not matter ("Staff" and "staff " are one reason). Orders with a discount but no reason are listed apart.
  function discountReasons(from, to) {
    const rows = db.prepare(
      `SELECT discount_reason r, discount d FROM orders
       WHERE order_date BETWEEN ? AND ? AND status != 'cancelled' AND discount > 0`).all(from, to);
    const map = new Map();
    rows.forEach((x) => {
      const key = x.r ? x.r.replace(/\s+/g, " ").trim().toLowerCase() : "";
      const cur = map.get(key) || { reason: x.r ? x.r.replace(/\s+/g, " ").trim() : "", orders: 0, amount: 0 };
      cur.orders++; cur.amount += x.d; map.set(key, cur);
    });
    const list = [...map.values()].map((c) => ({ ...c, amount: money(c.amount) })).sort((a, b) => b.amount - a.amount);
    return { orders: rows.length, amount: money(rows.reduce((a, x) => a + x.d, 0)), list };
  }

  // ---------------- cancelled orders by reason (Step 61) ----------------
  // Capital letters and extra spaces do not matter. Orders merged into another order (table join) are not real cancellations.
  function cancelReasons(from, to) {
    const rows = db.prepare(
      `SELECT cancel_reason r, total t FROM orders
       WHERE order_date BETWEEN ? AND ? AND status = 'cancelled' AND merged_into IS NULL`).all(from, to);
    const map = new Map();
    rows.forEach((x) => {
      const clean = x.r ? x.r.replace(/\s+/g, " ").trim() : "";
      const key = clean.toLowerCase();
      const cur = map.get(key) || { reason: clean, orders: 0, value: 0 };
      cur.orders++; cur.value += x.t; map.set(key, cur);
    });
    const list = [...map.values()].map((c) => ({ ...c, value: money(c.value) })).sort((a, b) => b.orders - a.orders || b.value - a.value);
    return { orders: rows.length, value: money(rows.reduce((a, x) => a + x.t, 0)), list };
  }

  // ---------------- deliveries that failed (Step 62) ----------------
  // Every "Not delivered" press counts (an order that failed twice counts twice). Capital letters and extra spaces do not matter in the reason.
  function failedDeliveries(from, to) {
    const rows = db.prepare(
      "SELECT reason, rider_name, total FROM delivery_failures WHERE date BETWEEN ? AND ?").all(from, to);
    const reasons = new Map(), riders = new Map();
    rows.forEach((x) => {
      const clean = x.reason.replace(/\s+/g, " ").trim(), k = clean.toLowerCase();
      const a = reasons.get(k) || { reason: clean, count: 0, value: 0 }; a.count++; a.value += x.total; reasons.set(k, a);
      const rn = x.rider_name || "(no rider)", b = riders.get(rn) || { rider: rn, count: 0 }; b.count++; riders.set(rn, b);
    });
    const byReason = [...reasons.values()].map((c) => ({ ...c, value: money(c.value) })).sort((a, b) => b.count - a.count || b.value - a.value);
    const byRider = [...riders.values()].sort((a, b) => b.count - a.count || a.rider.localeCompare(b.rider));
    return { count: rows.length, value: money(rows.reduce((a, x) => a + x.total, 0)), byReason, byRider };
  }

  // ---------------- orders not paid yet (Step 65) ----------------
  // Every order of the chosen dates that is not cancelled and has less paid than its total, oldest first (the "Not paid yet" card adds these up).
  function unpaidOrders(from, to) {
    const rows = db.prepare(
      `SELECT order_no, order_date d, type, table_no, customer_name, phone, total, paid, status FROM orders
       WHERE order_date BETWEEN ? AND ? AND status != 'cancelled' AND total > paid + 0.004
       ORDER BY order_date, order_no`).all(from, to);
    const list = rows.slice(0, 30).map((r) => ({ orderNo: r.order_no, date: r.d, type: r.type, table: r.table_no, customer: r.customer_name, phone: r.phone,
      total: money(r.total), paid: money(r.paid), owed: money(r.total - r.paid), status: r.status }));
    return { count: rows.length, amount: money(rows.reduce((a, x) => a + (x.total - x.paid), 0)), list, more: Math.max(0, rows.length - list.length) };
  }

  // ---------------- refunds by reason (Step 63) ----------------
  // Every refund counts (also refunds of orders cancelled later: the money really went back). Capital letters and extra spaces do not matter.
  function refundReasons(from, to) {
    const rows = db.prepare("SELECT reason, staff, amount FROM refunds WHERE date BETWEEN ? AND ?").all(from, to);
    const reasons = new Map(), staff = new Map();
    rows.forEach((x) => {
      const clean = (x.reason || "").replace(/\s+/g, " ").trim(), k = clean.toLowerCase();
      const a = reasons.get(k) || { reason: clean, count: 0, amount: 0 }; a.count++; a.amount += x.amount; reasons.set(k, a);
      const sn = x.staff || "(unknown)", b = staff.get(sn) || { staff: sn, count: 0, amount: 0 }; b.count++; b.amount += x.amount; staff.set(sn, b);
    });
    const byReason = [...reasons.values()].map((c) => ({ ...c, amount: money(c.amount) })).sort((a, b) => b.amount - a.amount || b.count - a.count);
    const byStaff = [...staff.values()].map((c) => ({ ...c, amount: money(c.amount) })).sort((a, b) => b.amount - a.amount || a.staff.localeCompare(b.staff));
    return { count: rows.length, amount: money(rows.reduce((a, x) => a + x.amount, 0)), byReason, byStaff };
  }

  // ---------------- sales summary ----------------
  function summary(from, to) {
    const live = "order_date BETWEEN ? AND ? AND status != 'cancelled'";
    const t = db.prepare(
      `SELECT COUNT(*) orders, COALESCE(SUM(subtotal),0) gross, COALESCE(SUM(discount),0) discount, COALESCE(SUM(delivery_fee),0) delivery_fees, COALESCE(SUM(total),0) sales,
              COALESCE(SUM(CASE WHEN total > paid THEN total - paid ELSE 0 END),0) unpaid
       FROM orders WHERE ${live}`).get(from, to);
    const c = db.prepare(
      "SELECT COUNT(*) orders, COALESCE(SUM(total),0) value FROM orders WHERE order_date BETWEEN ? AND ? AND status = 'cancelled' AND merged_into IS NULL").get(from, to);
    const paid = db.prepare(
      `SELECT method, COUNT(*) payments, COALESCE(SUM(applied),0) amount FROM payments
       WHERE date BETWEEN ? AND ? GROUP BY method`).all(from, to);
    // refunds hand money back, so "received" is net of them
    const refundRows = db.prepare(
      "SELECT method, COUNT(*) n, COALESCE(SUM(amount),0) amount FROM refunds WHERE date BETWEEN ? AND ? GROUP BY method").all(from, to);
    const refundsLive = db.prepare(
      `SELECT COALESCE(SUM(r.amount),0) v FROM refunds r JOIN orders o ON o.id = r.order_id
       WHERE r.date BETWEEN ? AND ? AND o.status != 'cancelled'`).get(from, to).v;
    const methods = new Map(paid.map((p) => [p.method, { ...p }]));
    refundRows.forEach((r) => { const m = methods.get(r.method) || { method: r.method, payments: 0, amount: 0 }; m.amount = money(m.amount - r.amount); methods.set(r.method, m); });
    const byMethod = [...methods.values()].sort((a, b) => b.amount - a.amount);
    const refunds = { count: refundRows.reduce((a, r) => a + r.n, 0), amount: money(refundRows.reduce((a, r) => a + r.amount, 0)) };
    const byType = db.prepare(
      `SELECT type, COUNT(*) orders, COALESCE(SUM(total),0) sales FROM orders WHERE ${live} GROUP BY type ORDER BY sales DESC`).all(from, to);
    const byStaff = db.prepare(
      `SELECT COALESCE(created_by,'(unknown)') staff, COUNT(*) orders, COALESCE(SUM(total),0) sales, COALESCE(SUM(discount),0) discount
       FROM orders WHERE ${live} GROUP BY COALESCE(created_by,'(unknown)') ORDER BY sales DESC`).all(from, to);
    const byDay = db.prepare(
      `SELECT order_date date, COUNT(*) orders, COALESCE(SUM(total),0) sales FROM orders WHERE ${live} GROUP BY order_date ORDER BY order_date`).all(from, to);
    const byHour = db.prepare(
      `SELECT CAST(strftime('%H', created_at, 'localtime') AS INTEGER) hour, COUNT(*) orders, COALESCE(SUM(total),0) sales
       FROM orders WHERE ${live} GROUP BY hour ORDER BY hour`).all(from, to);
    const topItems = db.prepare(
      `SELECT oi.item_name name, SUM(oi.qty) qty, COALESCE(SUM(oi.line_total),0) sales
       FROM order_items oi JOIN orders o ON o.id = oi.order_id
       WHERE o.order_date BETWEEN ? AND ? AND o.status != 'cancelled'
       GROUP BY oi.item_name ORDER BY qty DESC, sales DESC LIMIT 15`).all(from, to);
    const riderDiff = new Map(db.prepare(
      "SELECT rider_name rider, COALESCE(SUM(difference),0) difference FROM rider_settlements WHERE date BETWEEN ? AND ? GROUP BY rider_name").all(from, to).map((r) => [r.rider, r.difference]));
    const byRider = db.prepare(
      `SELECT COALESCE(rider_name,'(no rider)') rider, COUNT(*) deliveries, COALESCE(SUM(total),0) sales FROM orders
       WHERE ${live} AND type = 'delivery' AND delivery_status = 'delivered' GROUP BY rider_name ORDER BY deliveries DESC`).all(from, to)
      .map((r) => ({ ...r, difference: money(riderDiff.get(r.rider) || 0) }));
    const speed = deliverySpeed(from, to);
    const kitchen = kitchenSpeed(from, to);
    const received = byMethod.reduce((a, m) => a + m.amount, 0);
    return {
      from, to,
      orders: t.orders, gross: t.gross, discount: t.discount, delivery_fees: t.delivery_fees, sales: t.sales, unpaid: t.unpaid,
      refunds, netSales: money(t.sales - refundsLive),
      avgOrder: t.orders ? money(t.sales / t.orders) : 0,
      received, cancelled: { orders: c.orders, value: c.value },
      byMethod, byType, byStaff, byRider, byDay, byHour, topItems, speed, kitchen
    };
  }

  // ---------------- table bookings (Step 25) ----------------
  // Reservation dates are calendar dates, so they are matched on reservations.date directly.
  function bookings(from, to) {
    const today = businessDate();
    const rows = db.prepare("SELECT status, date, party, COUNT(*) n FROM reservations WHERE date BETWEEN ? AND ? GROUP BY status, date, party").all(from, to);
    const out = { total: 0, guests: 0, seated: 0, seatedGuests: 0, noShow: 0, noShowGuests: 0, cancelled: 0, waiting: 0, unmarked: 0, noShowRate: null, repeatNoShows: [], byDay: [] };
    const days = new Map();
    for (const r of rows) {
      const d = days.get(r.date) || { date: r.date, bookings: 0, seated: 0, noShow: 0, cancelled: 0 };
      d.bookings += r.n;
      out.total += r.n;
      if (r.status === "seated") { out.seated += r.n; out.seatedGuests += r.n * r.party; d.seated += r.n; }
      else if (r.status === "no_show") { out.noShow += r.n; out.noShowGuests += r.n * r.party; d.noShow += r.n; }
      else if (r.status === "cancelled") { out.cancelled += r.n; d.cancelled += r.n; }
      else if (r.status === "booked") { if (r.date < today) out.unmarked += r.n; else out.waiting += r.n; }
      if (r.status !== "cancelled") out.guests += r.n * r.party;
      days.set(r.date, d);
    }
    out.byDay = [...days.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
    // no-show rate only counts bookings whose outcome is known (seated or no-show)
    const decided = out.seated + out.noShow;
    out.noShowRate = decided ? Math.round((out.noShow / decided) * 1000) / 10 : null;
    // the same guest (matched by phone, else by name) missing twice or more in the period
    out.repeatNoShows = db.prepare(
      `SELECT MIN(name) name, MAX(NULLIF(phone,'')) phone, COUNT(*) times FROM reservations
       WHERE date BETWEEN ? AND ? AND status = 'no_show'
       GROUP BY COALESCE(NULLIF(TRIM(phone),''), LOWER(TRIM(name))) HAVING COUNT(*) >= 2 ORDER BY times DESC, name LIMIT 10`).all(from, to);
    return out;
  }

  // Step 27: delivery orders per delivery area (only when at least one order named an area)
  function deliveryAreas(from, to) {
    const rows = db.prepare(
      `SELECT COALESCE(delivery_zone, '(standard)') area, COUNT(*) orders, COALESCE(SUM(delivery_fee),0) fees, COALESCE(SUM(total),0) sales
       FROM orders WHERE order_date BETWEEN ? AND ? AND status != 'cancelled' AND type = 'delivery' GROUP BY delivery_zone ORDER BY orders DESC, area`).all(from, to);
    return rows.some((r) => r.area !== "(standard)") ? rows.map((r) => ({ ...r, fees: money(r.fees), sales: money(r.sales) })) : [];
  }

  // Step 31/33: estimated ingredient cost of the sales in the range = what each order used (order_usage), priced at the cost
  // of the moment the order was taken (Step 33). Orders from a time when no cost was entered use today's cost, as before.
  // Cancelled orders are not counted; null until at least one ingredient has a cost.
  function foodCost(from, to, sales) {
    if (!db.prepare("SELECT 1 FROM ingredients WHERE cost > 0 UNION ALL SELECT 1 FROM order_usage WHERE cost IS NOT NULL LIMIT 1").get()) return null;
    const rows = db.prepare(
      `SELECT g.name, g.unit, SUM(u.qty) qty, SUM(COALESCE(u.cost, u.qty * g.cost)) cost FROM order_usage u
       JOIN orders o ON o.id = u.order_id JOIN ingredients g ON g.id = u.ingredient_id
       WHERE o.order_date BETWEEN ? AND ? AND o.status != 'cancelled' GROUP BY g.id`).all(from, to);
    const lines = rows.map((r) => ({ name: r.name, unit: r.unit, qty: Math.round(r.qty * 1000) / 1000, cost: money(r.cost) })).filter((l) => l.cost > 0).sort((a, b) => b.cost - a.cost);
    const total = money(lines.reduce((a, l) => a + l.cost, 0));
    const missing = db.prepare("SELECT COUNT(DISTINCT u.ingredient_id) n FROM order_usage u JOIN orders o ON o.id = u.order_id JOIN ingredients g ON g.id = u.ingredient_id WHERE o.order_date BETWEEN ? AND ? AND o.status != 'cancelled' AND u.cost IS NULL AND g.cost <= 0").get(from, to).n;
    return { total, pct: sales > 0 ? Math.round((total / sales) * 1000) / 10 : null, withoutCost: missing, top: lines.slice(0, 8) };
  }

  // Step 32/34: estimated profit per menu item = what it sold for minus the ingredient cost of the pieces sold.
  // The cost of a piece is the one remembered when the order was taken (Step 34); lines without it (no recipe or no cost then)
  // use today's recipe and costs, and are left out when there is no recipe. Discounts and delivery charges are not spread over items.
  function itemProfit(from, to) {
    if (!db.prepare("SELECT 1 FROM ingredients WHERE cost > 0 UNION ALL SELECT 1 FROM order_items WHERE cost_each IS NOT NULL LIMIT 1").get()) return null;
    const unit = new Map();   // "item|size" -> cost of one piece today
    for (const r of db.prepare(
      `SELECT mi.name, rl.size, SUM(rl.qty * g.cost) c FROM recipe_lines rl JOIN menu_items mi ON mi.id = rl.item_id JOIN ingredients g ON g.id = rl.ingredient_id
       GROUP BY mi.id, rl.size ORDER BY mi.active ASC, mi.id DESC`).all()) unit.set(r.name + "|" + r.size, r.c);   // hidden / newer items first, so the active item with the lowest id is set last and wins (same pick as stock.js)
    const sold = db.prepare(
      `SELECT oi.item_name name, COALESCE(oi.size,'Regular') size, oi.cost_each each, SUM(oi.qty) qty, COALESCE(SUM(oi.line_total),0) sales
       FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.order_date BETWEEN ? AND ? AND o.status != 'cancelled' AND COALESCE(oi.part, 0) = 0
       GROUP BY oi.item_name, COALESCE(oi.size,'Regular'), oi.cost_each`).all(from, to);
    // Step 241: the parts of a deal (price 0) are not items of their own here: their cost goes on the deal line they belong to
    const partRows = db.prepare(
      `SELECT par.item_name deal, COALESCE(par.size,'Regular') dsize, oi.item_name name, COALESCE(oi.size,'Regular') size, oi.cost_each each, SUM(oi.qty) qty, MAX(COALESCE(oi.share, 1)) share
       FROM order_items oi JOIN order_items par ON par.id = oi.parent_id JOIN orders o ON o.id = oi.order_id
       WHERE oi.part = 1 AND o.order_date BETWEEN ? AND ? AND o.status != 'cancelled'
       GROUP BY par.item_name, COALESCE(par.size,'Regular'), oi.item_name, COALESCE(oi.size,'Regular'), oi.cost_each, COALESCE(oi.share, 1)`).all(from, to);
    const dealCost = new Map(), dealGap = new Set();
    for (const r of partRows) {
      const today = unit.get(r.name + "|" + r.size);
      const each = r.each !== null && r.each !== undefined ? r.each : today === undefined ? undefined : today * (r.share > 0 ? r.share : 1);   // Step 242: halves
      const k = r.deal + "|" + r.dsize;
      if (each === undefined) { dealGap.add(k); continue; }
      dealCost.set(k, (dealCost.get(k) || 0) + each * r.qty);
    }
    const items = new Map(), skipped = new Set(), pieces = new Map();
    for (const s of sold) {
      const k = s.name + "|" + s.size;
      if (dealCost.has(k) || dealGap.has(k)) {               // Step 241: a deal: its cost is what its parts cost
        if (dealGap.has(k)) skipped.add(k);
        const c = dealCost.get(k) || 0;
        const it = items.get(s.name) || { name: s.name, qty: 0, sales: 0, cost: 0 };
        it.qty += s.qty; it.sales += s.sales; it.cost += c; items.set(s.name, it);
        const pc = pieces.get(k) || { name: s.name, size: s.size, qty: 0, sales: 0, cost: 0 };
        pc.qty += s.qty; pc.sales += s.sales; pc.cost += c; pieces.set(k, pc);
        dealCost.delete(k); dealGap.delete(k);                 // the same deal can come in several rows (cost_each groups): count its parts once
        continue;
      }
      const each = s.each !== null && s.each !== undefined ? s.each : unit.get(k);
      if (each === undefined) { skipped.add(k); continue; }
      const it = items.get(s.name) || { name: s.name, qty: 0, sales: 0, cost: 0 };
      it.qty += s.qty; it.sales += s.sales; it.cost += each * s.qty; items.set(s.name, it);
      const pc = pieces.get(k) || { name: s.name, size: s.size, qty: 0, sales: 0, cost: 0 };   // Step 142: the same, per size
      pc.qty += s.qty; pc.sales += s.sales; pc.cost += each * s.qty; pieces.set(k, pc);
    }
    const noRecipe = skipped.size;
    const list = [...items.values()].map((i) => ({ name: i.name, qty: i.qty, sales: money(i.sales), cost: money(i.cost), profit: money(i.sales - i.cost),
      margin: i.sales > 0 ? Math.round(((i.sales - i.cost) / i.sales) * 1000) / 10 : null })).sort((a, b) => b.profit - a.profit);
    const sales = list.reduce((a, i) => a + i.sales, 0), cost = list.reduce((a, i) => a + i.cost, 0);
    // Step 142: per piece = what ONE piece sold for on average, what its ingredients cost, and what is left (profit each); sizes kept apart
    const perPiece = [...pieces.values()].filter((p) => p.qty > 0).map((p) => ({ name: p.name, size: p.size, qty: p.qty,
      price: money(p.sales / p.qty), costEach: money(p.cost / p.qty), profitEach: money((p.sales - p.cost) / p.qty), profit: money(p.sales - p.cost),
      margin: p.sales > 0 ? Math.round(((p.sales - p.cost) / p.sales) * 1000) / 10 : null })).sort((a, b) => b.profit - a.profit);
    return { items: list, perPiece, sales: money(sales), cost: money(cost), profit: money(sales - cost), margin: sales > 0 ? Math.round(((sales - cost) / sales) * 1000) / 10 : null, withoutRecipe: noRecipe };
  }

  // Step 142: how much of EVERY ingredient the sales in the range used (also ingredients that have no cost entered), what it cost
  // (at the cost remembered when the order was taken, else today's cost), and how much is left in the shop now. Cancelled orders not counted.
  function stockUsed(from, to) {
    const rows = db.prepare(
      `SELECT g.name, g.unit, g.qty remaining, g.min_qty minQty, SUM(u.qty) used, SUM(COALESCE(u.cost, u.qty * g.cost)) cost FROM order_usage u
       JOIN orders o ON o.id = u.order_id JOIN ingredients g ON g.id = u.ingredient_id
       WHERE o.order_date BETWEEN ? AND ? AND o.status != 'cancelled' GROUP BY g.id`).all(from, to);
    const list = rows.filter((r) => r.used > 0).map((r) => ({ name: r.name, unit: r.unit, used: Math.round(r.used * 1000) / 1000, cost: money(r.cost || 0),
      left: Math.round(r.remaining * 1000) / 1000, low: r.remaining <= r.minQty && r.minQty > 0 })).sort((a, b) => b.cost - a.cost || a.name.localeCompare(b.name));
    return list.length ? { items: list, cost: money(list.reduce((a, l) => a + l.cost, 0)) } : null;
  }

  // Step 30: cash taken out of / put into the drawer (gas, rider fuel...), grouped by the reason written
  // Step 156: the list of expense categories offered on the Cash drawer screen (cash out must have one of these)
  const EXPENSE_CATEGORIES = ["Ingredients", "Gas", "Fuel", "Salary", "Rent", "Electricity", "Repair", "Cleaning", "Other"];
  const NO_CATEGORY = "No category";
  const categoryOf = (c) => EXPENSE_CATEGORIES.find((x) => x.toLowerCase() === String(c || "").trim().toLowerCase()) || null;

  function cashMoves(from, to) {
    const rows = db.prepare("SELECT date, kind, amount, reason, category FROM cash_moves WHERE date BETWEEN ? AND ? ORDER BY date, id").all(from, to);
    if (!rows.length) return null;
    const out = { in: 0, out: 0, byReason: [], byDay: [], byCategory: [] };
    const reasons = new Map(), days = new Map(), cats = new Map();
    for (const r of rows) {
      const k = r.kind === "in" ? "in" : "out", key = k + "|" + r.reason.trim().toLowerCase();
      out[k] += r.amount;
      if (k === "out") { const c = categoryOf(r.category) || NO_CATEGORY, cg = cats.get(c) || { category: c, count: 0, amount: 0 }; cg.count++; cg.amount += r.amount; cats.set(c, cg); }
      const g = reasons.get(key) || { kind: k, reason: r.reason.trim(), count: 0, amount: 0 };
      g.count++; g.amount += r.amount; reasons.set(key, g);
      const d = days.get(r.date) || { date: r.date, in: 0, out: 0 };
      d[k] += r.amount; days.set(r.date, d);
    }
    out.in = money(out.in); out.out = money(out.out); out.net = money(out.in - out.out);
    out.byReason = [...reasons.values()].map((g) => ({ ...g, amount: money(g.amount) })).sort((a, b) => (a.kind === b.kind ? b.amount - a.amount : a.kind === "out" ? -1 : 1));
    out.byDay = [...days.values()].map((d) => ({ ...d, in: money(d.in), out: money(d.out) }));
    out.byCategory = [...cats.values()].map((g) => ({ ...g, amount: money(g.amount), pct: out.out > 0 ? Math.round((g.amount / out.out) * 1000) / 10 : 0 }))
      .sort((a, b) => (a.category === NO_CATEGORY) - (b.category === NO_CATEGORY) || b.amount - a.amount);   // biggest first, "No category" last
    return out;
  }

  // Step 36: what was paid for the ingredients received in the range (stock "Received" with a price written)
  function purchases(from, to) {
    const t = db.prepare("SELECT COUNT(*) n, COALESCE(SUM(paid),0) total, SUM(CASE WHEN paid IS NULL THEN 1 ELSE 0 END) unpriced FROM stock_moves WHERE kind = 'purchase' AND date BETWEEN ? AND ?").get(from, to);
    if (!t.n) return null;
    const by = db.prepare("SELECT g.name, g.unit, SUM(m.delta) qty, SUM(m.paid) paid FROM stock_moves m JOIN ingredients g ON g.id = m.ingredient_id WHERE m.kind = 'purchase' AND m.paid IS NOT NULL AND m.date BETWEEN ? AND ? GROUP BY g.id ORDER BY paid DESC LIMIT 10").all(from, to);
    const sup = new Map();   // same name in any capital letters / extra spaces = one supplier
    for (const r of db.prepare("SELECT supplier, paid FROM stock_moves WHERE kind = 'purchase' AND date BETWEEN ? AND ? ORDER BY id").all(from, to)) {
      const name = (r.supplier || "").trim(), k = name.toLowerCase();
      const g = sup.get(k) || { name: name || "(no supplier written)", count: 0, paid: 0 };
      g.count++; g.paid += r.paid || 0; if (name) g.name = name; sup.set(k, g);   // latest spelling wins
    }
    const bySupplier = [...sup.values()].some((g) => g.name !== "(no supplier written)") ? [...sup.values()].map((g) => ({ ...g, paid: money(g.paid) })).sort((a, b) => b.paid - a.paid) : [];
    return { count: t.n, total: money(t.total), unpriced: t.unpriced || 0, bySupplier, top: by.map((r) => ({ name: r.name, unit: r.unit, qty: Math.round(r.qty * 1000) / 1000, paid: money(r.paid) })) };
  }

  // Step 157: expenses paid from outside the drawer (bank, Easypaisa, owner's pocket). Counted in the bottom line; the drawer is not touched.
  const EXPENSE_METHODS = { bank: "Bank", easypaisa: "Easypaisa/JazzCash", owner: "Owner's pocket", other: "Other" };
  function otherExpenses(from, to) {
    const rows = db.prepare("SELECT id, date, amount, category, reason, method, staff FROM expenses WHERE date BETWEEN ? AND ? ORDER BY date DESC, id DESC").all(from, to);
    if (!rows.length) return null;
    const cats = new Map();
    for (const r of rows) { const c = categoryOf(r.category) || "Other", g = cats.get(c) || { category: c, count: 0, amount: 0 }; g.count++; g.amount += r.amount; cats.set(c, g); }
    return { total: money(rows.reduce((a, r) => a + r.amount, 0)), count: rows.length, byCategory: [...cats.values()].map((g) => ({ ...g, amount: money(g.amount) })), rows };
  }

  // Step 35: rough bottom line = sales - ingredient cost - cash taken out of the drawer (gas, rider fuel...).
  // Only an estimate: no rent, salaries or bills unless they were paid from the drawer; money taken out for buying ingredients is counted twice
  // (once as cash out, once as ingredients used), so the screen says so. null until there is a cost or a cash-out to subtract.
  function bottomLine(sales, fc, cm, ox) {
    const food = fc ? fc.total : 0, drawer = cm ? cm.out : 0, other = ox ? ox.total : 0, spent = drawer + other;
    if (!fc && !(spent > 0)) return null;
    const profit = money(sales - food - spent);
    // one category list for both kinds of expense (drawer cash out + paid outside the drawer), biggest first, "No category" last
    const cats = new Map();
    for (const g of [...(cm ? cm.byCategory : []), ...(ox ? ox.byCategory : [])]) { const c = cats.get(g.category) || { category: g.category, count: 0, amount: 0 }; c.count += g.count; c.amount += g.amount; cats.set(g.category, c); }
    const byCategory = [...cats.values()].map((g) => ({ ...g, amount: money(g.amount), pct: spent > 0 ? Math.round((g.amount / spent) * 1000) / 10 : 0 }))
      .sort((a, b) => (a.category === NO_CATEGORY) - (b.category === NO_CATEGORY) || b.amount - a.amount);
    return { sales: money(sales), food: money(food), expenses: money(spent), drawerExpenses: money(drawer), otherExpenses: money(other), profit, margin: sales > 0 ? Math.round((profit / sales) * 1000) / 10 : null,
      noFoodCost: !fc, noExpenses: !(spent > 0), byCategory };
  }

  require("./pl").mount(app, { R, wrap, HttpError, businessDate, validDate, categoryOf, NO_CATEGORY });   // Step 255: Profit & Loss by day / week / month

  app.get("/api/reports/summary", R("manager"), wrap((req, res) => {
    const r = range(req.query);
    const s = summary(r.from, r.to);
    const cm = cashMoves(r.from, r.to), fc = foodCost(r.from, r.to, s.sales - s.delivery_fees);
    res.json({ today: r.today, ...s, previous: previous(r.from, r.to), slowItems: slowItems(r.from, r.to), weekdays: weekdays(r.from, r.to), discountReasons: discountReasons(r.from, r.to), cancelReasons: cancelReasons(r.from, r.to), failedDeliveries: failedDeliveries(r.from, r.to), refundReasons: refundReasons(r.from, r.to), unpaidOrders: unpaidOrders(r.from, r.to), reservations: bookings(r.from, r.to), byArea: deliveryAreas(r.from, r.to), cashMoves: cm,
      foodCost: fc, itemProfit: itemProfit(r.from, r.to), stockUsed: stockUsed(r.from, r.to), bottomLine: bottomLine(s.sales, fc, cm, otherExpenses(r.from, r.to)), otherExpenses: otherExpenses(r.from, r.to), purchases: purchases(r.from, r.to),
      customers: customers.report(r.from, r.to) });
  }));
  app.get("/api/reports/daily", R("manager"), wrap((req, res) => {   // kept for older callers
    const r = range(req.query);
    res.json({ today: r.today, date: r.from, ...summary(r.from, r.from) });
  }));

  // ---------------- Step 157: expenses paid outside the drawer (manager) ----------------
  app.get("/api/expenses", R("manager"), wrap((req, res) => {
    const r = range(req.query);
    res.json({ today: r.today, categories: EXPENSE_CATEGORIES, methods: EXPENSE_METHODS, ...(otherExpenses(r.from, r.to) || { total: 0, count: 0, byCategory: [], rows: [] }) });
  }));
  app.post("/api/expenses", R("manager"), wrap((req, res) => {
    const today = businessDate(), date = String(req.body?.date || today), amount = num(req.body?.amount), reason = String(req.body?.reason ?? "").trim();
    const category = categoryOf(req.body?.category), method = String(req.body?.method || "").toLowerCase();
    if (!validDate(date)) throw new HttpError(400, "Date must look like 2026-10-03");
    if (date > today) throw new HttpError(400, "The date cannot be in the future");
    if (!(amount > 0)) throw new HttpError(400, "Amount must be more than 0");
    if (!category) throw new HttpError(400, "Choose what this expense was for (Rent, Salary...)");
    if (!Object.prototype.hasOwnProperty.call(EXPENSE_METHODS, method)) throw new HttpError(400, "Choose how it was paid (Bank, Easypaisa, Owner's pocket, Other)");
    if (reason.length < 2) throw new HttpError(400, "Write the reason (for example: shop rent October)");
    const id = Number(db.prepare("INSERT INTO expenses (date, at, amount, category, reason, method, staff) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(date, new Date().toISOString(), money(amount), category, reason.slice(0, 80), method, req.user.name).lastInsertRowid);
    auth.audit(req.user, "expense.add", `Rs ${amount} ${category}: ${reason} (${method}, ${date})`);
    res.status(201).json({ ok: true, id });
  }));
  app.delete("/api/expenses/:id", R("manager"), wrap((req, res) => {
    const row = db.prepare("SELECT * FROM expenses WHERE id = ?").get(req.params.id);
    if (!row) throw new HttpError(404, "Expense not found");
    db.prepare("DELETE FROM expenses WHERE id = ?").run(row.id);
    auth.audit(req.user, "expense.delete", `Rs ${row.amount} ${row.category}: ${row.reason} (${row.date})`);
    res.json({ ok: true });
  }));

  // ---------------- Step 158: monthly bills (manager) ----------------
  function billFields(b, old) {
    const o = old || {}, has = (k) => b[k] !== undefined;
    const name = String(has("name") ? b.name : o.name ?? "").trim(), amount = num(has("amount") ? b.amount : o.amount), due = num(has("due_day") ? b.due_day : o.due_day);
    const category = categoryOf(has("category") ? b.category : o.category), method = String(has("method") ? b.method : o.method || "").toLowerCase();
    if (name.length < 2) throw new HttpError(400, "Write the bill's name (for example: Shop rent)");
    if (!(amount > 0)) throw new HttpError(400, "Amount must be more than 0");
    if (!Number.isInteger(due) || due < 1 || due > 31) throw new HttpError(400, "Due day must be a number from 1 to 31");
    if (!category) throw new HttpError(400, "Choose what this bill is for (Rent, Salary...)");
    if (!Object.prototype.hasOwnProperty.call(EXPENSE_METHODS, method)) throw new HttpError(400, "Choose how it is usually paid (Bank, Easypaisa, Owner's pocket, Other)");
    return { name: name.slice(0, 50), amount: money(amount), due_day: due, category, method };
  }
  const sameName = (name, exceptId) => db.prepare("SELECT id FROM monthly_bills WHERE active = 1 AND lower(name) = lower(?) AND id != ?").get(name, exceptId || 0);
  app.get("/api/bills", R("manager"), wrap((req, res) => {
    res.json({ categories: EXPENSE_CATEGORIES, methods: EXPENSE_METHODS, ...bills.list(businessDate()) });
  }));
  app.post("/api/bills", R("manager"), wrap((req, res) => {
    const f = billFields(req.body || {});
    if (sameName(f.name)) throw new HttpError(409, "A bill with this name already exists");
    const id = Number(db.prepare("INSERT INTO monthly_bills (name, amount, category, method, due_day, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(f.name, f.amount, f.category, f.method, f.due_day, new Date().toISOString()).lastInsertRowid);
    auth.audit(req.user, "bill.add", `${f.name}: Rs ${f.amount} on day ${f.due_day} (${f.category}, ${f.method})`);
    res.status(201).json({ ok: true, id });
  }));
  app.put("/api/bills/:id", R("manager"), wrap((req, res) => {
    const row = db.prepare("SELECT * FROM monthly_bills WHERE id = ? AND active = 1").get(req.params.id);
    if (!row) throw new HttpError(404, "Bill not found");
    const f = billFields(req.body || {}, row);
    if (sameName(f.name, row.id)) throw new HttpError(409, "A bill with this name already exists");
    db.prepare("UPDATE monthly_bills SET name = ?, amount = ?, category = ?, method = ?, due_day = ? WHERE id = ?").run(f.name, f.amount, f.category, f.method, f.due_day, row.id);
    auth.audit(req.user, "bill.edit", `${row.name} -> ${f.name}: Rs ${f.amount} on day ${f.due_day}`);
    res.json({ ok: true });
  }));
  app.delete("/api/bills/:id", R("manager"), wrap((req, res) => {   // stops the reminder; expenses already paid stay in Reports
    const row = db.prepare("SELECT * FROM monthly_bills WHERE id = ? AND active = 1").get(req.params.id);
    if (!row) throw new HttpError(404, "Bill not found");
    db.prepare("UPDATE monthly_bills SET active = 0 WHERE id = ?").run(row.id);
    auth.audit(req.user, "bill.remove", `${row.name} (Rs ${row.amount})`);
    res.json({ ok: true });
  }));
  app.post("/api/bills/:id/pay", R("manager"), wrap((req, res) => {   // writes today's expense for this month's bill; amount may differ (electricity changes)
    const row = db.prepare("SELECT * FROM monthly_bills WHERE id = ? AND active = 1").get(req.params.id);
    if (!row) throw new HttpError(404, "Bill not found");
    const today = businessDate(), thisMonth = today.slice(0, 7);
    // Step 159 (rebuilt): optional month (YYYY-MM) to pay an earlier month's bill; default this month; at most 6 months back
    const askMonth = req.body && req.body.month !== undefined && req.body.month !== null && req.body.month !== "" ? String(req.body.month) : thisMonth;
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(askMonth) || askMonth > thisMonth || askMonth < bills.monthBack(thisMonth, bills.EARLIER_MONTHS)) throw new HttpError(400, "Month must be this month or one of the last 6 months (YYYY-MM)");
    const month = askMonth;
    const amount = req.body && req.body.amount !== undefined && req.body.amount !== "" ? num(req.body.amount) : row.amount;
    if (!(amount > 0)) throw new HttpError(400, "Amount must be more than 0");
    if (db.prepare("SELECT 1 FROM expenses WHERE bill_id = ? AND bill_month = ?").get(row.id, month)) throw new HttpError(409, `${row.name} is already paid for ${bills.monthLabel(month)}`);
    const id = Number(db.prepare("INSERT INTO expenses (date, at, amount, category, reason, method, staff, bill_id, bill_month) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(today, new Date().toISOString(), money(amount), row.category, `${row.name} ${bills.monthLabel(month)}`.slice(0, 80), row.method, req.user.name, row.id, month).lastInsertRowid);
    auth.audit(req.user, "bill.pay", `${row.name} ${bills.monthLabel(month)}: Rs ${money(amount)} (${row.method})`);
    res.status(201).json({ ok: true, expense_id: id });
  }));

  // ---------------- cash drawer / day closing ----------------
  function cashState(date) {
    const row = db.prepare("SELECT * FROM cash_days WHERE date = ?").get(date) || null;
    const moves = db.prepare("SELECT id, at, kind, amount, reason, staff, category FROM cash_moves WHERE date = ? ORDER BY id").all(date);
    const cashSales = db.prepare("SELECT COALESCE(SUM(applied),0) v FROM payments WHERE date = ? AND method = 'cash'").get(date).v;
    const cashRefunds = db.prepare("SELECT COALESCE(SUM(amount),0) v FROM refunds WHERE date = ? AND method = 'cash'").get(date).v;
    const cashIn = moves.filter((m) => m.kind === "in").reduce((a, m) => a + m.amount, 0);
    const cashOut = moves.filter((m) => m.kind === "out").reduce((a, m) => a + m.amount, 0);
    const openOrders = db.prepare("SELECT COUNT(*) c FROM orders WHERE order_date = ? AND status IN ('new','preparing','ready')").get(date).c;
    const other = db.prepare(
      `SELECT method, SUM(amount) amount FROM (
         SELECT method, applied amount FROM payments WHERE date = ? AND method != 'cash'
         UNION ALL SELECT method, -amount FROM refunds WHERE date = ? AND method != 'cash') GROUP BY method`).all(date, date);
    const expected = row ? money(row.opening_cash + cashSales + cashIn - cashOut - cashRefunds) : null;
    return { date, row, moves, cashSales: money(cashSales), cashIn: money(cashIn), cashOut: money(cashOut), cashRefunds: money(cashRefunds), expected, openOrders, other };
  }

  app.get("/api/cash/today", R("cashier"), wrap((req, res) => {
    const st = cashState(businessDate());
    const mgr = req.user.role === "manager";
    const row = st.row && !st.row.closed && !mgr ? { ...st.row, expected_cash: null } : st.row;   // blind count for cashiers
    res.json({
      date: st.date, row, moves: st.moves, openOrders: st.openOrders, categories: EXPENSE_CATEGORIES,
      summary: mgr && st.row && st.row.closed ? daySummary(st.date) : null,   // Step 58: for the WhatsApp summary, manager only (sales figures)
      figures: mgr || (st.row && st.row.closed) ? { cashSales: st.cashSales, cashIn: st.cashIn, cashOut: st.cashOut, cashRefunds: st.cashRefunds, expected: st.expected, other: st.other } : null
    });
  }));

  app.post("/api/cash/open", R("cashier"), wrap((req, res) => {
    const date = businessDate(), opening = num(req.body?.opening_cash);
    if (!Number.isFinite(opening) || opening < 0 || String(req.body?.opening_cash).trim() === "") throw new HttpError(400, "Enter the opening cash (0 or more)");
    const row = db.prepare("SELECT closed FROM cash_days WHERE date = ?").get(date);
    if (row) throw new HttpError(400, row.closed ? "Today is already closed. A manager can reopen it." : "Today is already open");
    db.prepare("INSERT INTO cash_days (date, opening_cash, opened_by, opened_at) VALUES (?, ?, ?, ?)").run(date, opening, req.user.name, new Date().toISOString());
    auth.audit(req.user, "cash.open", `opening Rs ${opening}`);
    res.status(201).json({ ok: true });
  }));

  app.post("/api/cash/move", R("cashier"), wrap((req, res) => {
    const date = businessDate(), kind = req.body?.kind, amount = num(req.body?.amount), reason = String(req.body?.reason ?? "").trim();
    const category = kind === "out" ? categoryOf(req.body?.category) : null;   // Step 156: every cash out needs a category; cash in has none
    const row = db.prepare("SELECT closed FROM cash_days WHERE date = ?").get(date);
    if (!row) throw new HttpError(400, "Open the day first");
    if (row.closed) throw new HttpError(400, "Today is already closed");
    if (!["in", "out"].includes(kind)) throw new HttpError(400, "kind must be in or out");
    if (!(amount > 0)) throw new HttpError(400, "Amount must be more than 0");
    if (kind === "out" && !category) throw new HttpError(400, "Choose what this expense was for (Gas, Rent, Salary...)");
    if (reason.length < 2) throw new HttpError(400, "Write the reason (for example: gas cylinder, rider fuel)");
    db.prepare("INSERT INTO cash_moves (date, at, kind, amount, reason, staff, category) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(date, new Date().toISOString(), kind, amount, reason.slice(0, 80), req.user.name, category);
    auth.audit(req.user, "cash." + kind, `Rs ${amount} ${category ? category + ": " : ""}${reason}`);
    res.status(201).json({ ok: true });
  }));

  app.post("/api/cash/close", R("cashier"), wrap((req, res) => {
    const date = businessDate(), counted = num(req.body?.counted_cash);
    const st = cashState(date);
    if (!st.row) throw new HttpError(400, "Open the day first");
    if (st.row.closed) throw new HttpError(400, "Today is already closed");
    if (!Number.isFinite(counted) || counted < 0 || String(req.body?.counted_cash).trim() === "") throw new HttpError(400, "Enter the cash you counted (0 or more)");
    if (st.openOrders > 0 && !req.body?.force) {
      return res.status(409).json({ error: `${st.openOrders} order(s) are still in the kitchen (new, preparing or ready). Close anyway?`, openOrders: st.openOrders });
    }
    const diff = money(counted - st.expected);
    const snap = summary(date, date);
    delete snap.byHour; delete snap.byStaff; delete snap.byRider; delete snap.speed; delete snap.kitchen;
    db.prepare(`UPDATE cash_days SET closed = 1, expected_cash = ?, counted_cash = ?, difference = ?, note = ?, closed_by = ?, closed_at = ?, snapshot = ? WHERE date = ?`)
      .run(st.expected, counted, diff, String(req.body?.note ?? "").trim().slice(0, 200) || null, req.user.name, new Date().toISOString(), JSON.stringify(snap), date);
    auth.audit(req.user, "cash.close", `expected ${st.expected}, counted ${counted}, difference ${diff}`);
    res.json({ expected: st.expected, counted, difference: diff });
  }));

  app.post("/api/cash/reopen", R("manager"), wrap((req, res) => {
    const date = businessDate();
    const row = db.prepare("SELECT closed FROM cash_days WHERE date = ?").get(date);
    if (!row || !row.closed) throw new HttpError(400, "Today is not closed");
    db.prepare("UPDATE cash_days SET closed = 0 WHERE date = ?").run(date);
    auth.audit(req.user, "cash.reopen", date);
    res.json({ ok: true });
  }));

  app.get("/api/cash/history", R("manager"), wrap((req, res) => {
    const limit = Math.min(120, Math.max(1, parseInt(req.query.limit, 10) || 30));
    res.json(db.prepare(
      `SELECT date, opening_cash, expected_cash, counted_cash, difference, note, closed_by, closed_at, opened_by, closed
       FROM cash_days ORDER BY date DESC LIMIT ?`).all(limit));
  }));

  // ---------------- Step 246: Z report (day closed) / X report (day still open) ----------------
  // Everything about one business day on one page / slip: drawer, sales, money by method, by type, by staff, items, riders,
  // expenses, what is still open. Z = the day is closed (numbered: Z #N = the Nth closed day); X = a look in the middle of the day.
  function zreport(date) {
    const st = cashState(date), s = summary(date, date);
    const zNo = st.row && st.row.closed ? db.prepare("SELECT COUNT(*) n FROM cash_days WHERE closed = 1 AND date <= ?").get(date).n : null;
    const unpaidRows = db.prepare("SELECT order_no, total - paid due FROM orders WHERE order_date = ? AND status != 'cancelled' AND total > paid + 0.005 ORDER BY order_no").all(date);
    const items = db.prepare(
      `SELECT oi.item_name name, SUM(oi.qty) qty, COALESCE(SUM(oi.line_total),0) sales FROM order_items oi JOIN orders o ON o.id = oi.order_id
       WHERE o.order_date = ? AND o.status != 'cancelled' AND COALESCE(oi.part, 0) = 0 GROUP BY oi.item_name ORDER BY sales DESC, qty DESC`).all(date);
    const discounts = db.prepare("SELECT COUNT(*) n FROM orders WHERE order_date = ? AND status != 'cancelled' AND discount > 0").get(date).n;
    const riderOut = db.prepare(
      `SELECT COALESCE(rider_name,'?') rider, COUNT(*) n, COALESCE(SUM(total - paid),0) due FROM orders
       WHERE order_date = ? AND type = 'delivery' AND status != 'cancelled' AND delivery_status = 'delivered' AND total > paid GROUP BY rider_name`).all(date);
    const settled = db.prepare("SELECT rider_name rider, COALESCE(SUM(counted),0) counted, COALESCE(SUM(difference),0) difference FROM rider_settlements WHERE date = ? GROUP BY rider_name").all(date);
    const ox = otherExpenses(date, date);
    const r = st.row || {};
    return {
      kind: r.closed ? "Z" : "X", zNo, date, printedAt: new Date().toISOString(),
      drawer: st.row ? {
        openedBy: r.opened_by || null, openedAt: r.opened_at || null, opening: money(r.opening_cash || 0),
        cashSales: st.cashSales, cashIn: st.cashIn, cashOut: st.cashOut, cashRefunds: st.cashRefunds,
        expected: r.closed ? money(r.expected_cash) : st.expected, counted: r.closed ? money(r.counted_cash) : null, difference: r.closed ? money(r.difference) : null,
        closedBy: r.closed_by || null, closedAt: r.closed ? r.closed_at : null, note: r.note || null,
        moves: st.moves.map((m) => ({ kind: m.kind, amount: money(m.amount), reason: m.reason, category: m.category || null, staff: m.staff || null })),
      } : null,
      sales: { orders: s.orders, gross: money(s.gross), discount: money(s.discount), discountOrders: discounts, deliveryFees: money(s.delivery_fees), sales: money(s.sales),
        refunds: s.refunds, netSales: s.netSales, avgOrder: s.avgOrder, cancelled: s.cancelled, unpaid: money(s.unpaid), unpaidOrders: unpaidRows.map((u) => ({ no: u.order_no, due: money(u.due) })) },
      byMethod: s.byMethod.map((m) => ({ method: m.method, amount: money(m.amount) })), received: money(s.received),
      byType: s.byType.map((t) => ({ type: t.type, orders: t.orders, sales: money(t.sales) })),
      byStaff: s.byStaff.map((x) => ({ staff: x.staff, orders: x.orders, sales: money(x.sales), discount: money(x.discount) })),
      items: items.map((i) => ({ name: i.name, qty: i.qty, sales: money(i.sales) })),
      riders: { delivered: s.byRider.map((x) => ({ rider: x.rider, deliveries: x.deliveries })), notHandedIn: riderOut.map((x) => ({ rider: x.rider, orders: x.n, due: money(x.due) })), settled: settled.map((x) => ({ rider: x.rider, counted: money(x.counted), difference: money(x.difference) })) },
      expensesOutside: ox ? { total: ox.total, rows: ox.rows.map((e) => ({ amount: e.amount, category: e.category, reason: e.reason })) } : { total: 0, rows: [] },
      openOrders: st.openOrders,
      fuel: (() => { try { const f = require("./fuel").day(date); return { due: f.due, paid: f.paid, left: f.left, riders: f.riders.map((x) => ({ rider: x.rider, trips: x.trips, due: x.due, paid: x.paid, left: x.left })) }; } catch { return null; } })(),   // Step 249
    };
  }
  // Cashier: today's report only after the day is closed (the count stays blind before that). Manager: any day, also X (open day).
  app.get("/api/cash/zreport", R("cashier"), wrap((req, res) => {
    const date = req.query.date ? String(req.query.date) : businessDate();
    if (!validDate(date)) throw new HttpError(400, "Date must be YYYY-MM-DD");
    const row = db.prepare("SELECT closed FROM cash_days WHERE date = ?").get(date);
    if (req.user.role !== "manager") {
      if (date !== businessDate()) throw new HttpError(403, "Only the manager can see other days");
      if (!row || !row.closed) throw new HttpError(403, "The report is ready after the day is closed");
    }
    res.json(zreport(date));
  }));

  return { range, wrap, zreport };   // exports.js (CSV download) uses the same date-range rules; Step 246: server.js prints the Z report
};
