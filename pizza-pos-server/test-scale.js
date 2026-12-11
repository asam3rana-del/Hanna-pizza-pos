// Step 261: a shop after months of orders stays fast and correct.
// (1) the lookups done all day use an index (SQLite's query plan, so the result does not depend on how fast this computer is);
// (2) the faster "who are the customers" count for Reports gives exactly what the old full read gave, for many date ranges.
// Run:  node test-scale.js
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra).slice(0, 500) : "")); if (!ok) fails++; };
(async () => {
  try {
    const { call, login, tmp } = require("./testkit-server");
    const path = require("path"), db = require(path.join(tmp, "db.js")), customers = require(path.join(tmp, "customers.js"));
    const mgr = await login("Owner", "135790"), cas = await login("Sara", "2468", "cashier");
    const plan = (sql) => db.prepare("EXPLAIN QUERY PLAN " + sql).all().map((r) => r.detail).join(" | ");
    const uses = (sql, idx) => plan(sql).includes(idx);
    t("payments of an order: by index", uses("SELECT method, SUM(applied) FROM payments WHERE order_id = 1 GROUP BY method", "idx_payments_order"), plan("SELECT * FROM payments WHERE order_id = 1"));
    t("refunds of an order: by index", uses("SELECT SUM(amount) FROM refunds WHERE order_id = 1", "idx_refunds_order"));
    t("extras / parts under a line: by index", uses("SELECT * FROM order_items WHERE parent_id = 1", "idx_items_parent"));
    t("a rider's orders of a day: by index", uses("SELECT * FROM orders WHERE rider_id = 1 AND order_date = '2026-01-01'", "idx_orders_rider"));
    t("stock moves of an order: by index", uses("SELECT * FROM stock_moves WHERE order_id = 1", "idx_smoves_order"));
    t("customers' first orders (Reports): read from the index only", /COVERING INDEX idx_orders_phone/.test(plan(`SELECT phone, MIN(order_date) f FROM orders WHERE order_date < '2026-01-01' AND status != 'cancelled' AND phone IS NOT NULL AND TRIM(phone) != '' GROUP BY phone`)),
      plan(`SELECT phone, MIN(order_date) f FROM orders WHERE order_date < '2026-01-01' AND status != 'cancelled' AND phone IS NOT NULL AND TRIM(phone) != '' GROUP BY phone`));
    t("an old shop gets the indexes when it starts (all in sqlite_master)", require(path.join(tmp, "indexes.js")).WANT.every(([n, tb]) => !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(tb) || db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name=?").get(n)));

    // orders over 60 days, the same phones written in different ways, some cancelled, some without a phone
    const phones = ["0300-1234567", "+92 300 1234567", "03001234567", "0311 7654321", "0321-1112223", "", null, "12345"];
    const ids = [];
    for (let i = 0; i < 40; i++) {
      const o = (await call("POST", "/api/orders", { type: "takeaway", phone: phones[i % phones.length] || undefined, customer_name: i % 5 ? "Cust " + (i % 3) : "", items: [{ name: "Fries", qty: 1 + (i % 3) }] }, cas)).body;
      ids.push(o.id);
    }
    const day = (n) => { const d = new Date(2026, 0, 1); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
    ids.forEach((id, i) => db.prepare("UPDATE orders SET order_date = ?, status = ? WHERE id = ?").run(day((i * 7) % 60), i % 9 === 4 ? "cancelled" : "completed", id));
    // the old way (Step 40): read every order up to 'to'
    const keyOf = (p) => { const d = String(p || "").replace(/\D/g, ""); return d.length >= 7 ? d.slice(-10) : null; };
    const oldList = (from, to) => {
      const by = new Map();
      for (const o of db.prepare("SELECT order_date, id, customer_name, phone, total, paid FROM orders WHERE status != 'cancelled' AND phone IS NOT NULL AND TRIM(phone) != '' AND order_date <= ? ORDER BY order_date, id").all(to)) {
        const k = keyOf(o.phone); if (!k) continue;
        let c = by.get(k); if (!c) by.set(k, (c = { phone: "", name: "", orders: 0, spent: 0, first: o.order_date, last: null, before: false }));
        if (o.order_date < from) { c.before = true; continue; }
        c.orders++; c.spent += o.total; c.last = o.order_date; if (o.customer_name && o.customer_name.trim()) c.name = o.customer_name.trim(); c.phone = o.phone.trim();
      }
      return [...by.values()].filter((c) => c.orders > 0).map((c) => [c.phone, c.name, c.orders, Math.round(c.spent * 100) / 100, c.first, c.last, c.before].join("|")).sort();
    };
    const newList = (from, to) => customers.list(from, to).map((c) => [c.phone, c.name, c.orders, c.spent, c.first, c.last, c.before].join("|")).sort();
    let bad = null;
    for (const [a, b] of [[day(0), day(59)], [day(10), day(10)], [day(14), day(30)], [day(35), day(59)], [day(59), day(59)], ["0000-01-01", "9999-12-31"], [day(1), day(6)]])
      if (JSON.stringify(oldList(a, b)) !== JSON.stringify(newList(a, b))) { bad = { a, b, old: oldList(a, b), now: newList(a, b) }; break; }
    t("Reports customers (who came back, first order, spent) same as before, for 7 different periods", !bad && newList(day(0), day(59)).length >= 3, bad);
    const repR = await call("GET", `/api/reports/summary?from=${day(35)}&to=${day(59)}`, null, mgr), rep = repR.body.customers; if (!rep) console.log("summary:", repR.code, Object.keys(repR.body));
    t("Reports screen: returning customers counted", rep && rep.cameBack >= 1, { rep, keys: rep ? undefined : "none" });
  } catch (e) { t("test ran without crashing", false, String(e && e.stack || e)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  process.exit(fails ? 1 : 0);
})();
