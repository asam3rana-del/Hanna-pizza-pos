// Step 255: self-test of Profit & Loss by day / week / month (real server.js, throw-away copy).
// Known numbers are written straight into the database on fixed days, so every figure can be checked by hand.
// Run:  node test-pl.js
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
(async () => {
  try {
    const kit = require("./testkit-server"), { call, login, tmp } = kit;
    const db = require(require("path").join(tmp, "db.js"));
    const mgr = await login("Owner", "135790"), cas = await login("Sara", "2468", "cashier");
    const mk = async () => (await call("POST", "/api/orders", { type: "takeaway", items: [{ name: "Fajita", size: "Large", qty: 1 }] }, cas)).body;
    const o = []; for (let i = 0; i < 5; i++) o.push(await mk());
    db.exec("DELETE FROM order_usage; DELETE FROM stock_moves; DELETE FROM cash_moves; DELETE FROM expenses; DELETE FROM refunds; DELETE FROM monthly_bills");
    const setO = (x, date, total, status) => db.prepare("UPDATE orders SET order_date = ?, total = ?, subtotal = ?, discount = 0, delivery_fee = 0, status = ? WHERE id = ?").run(date, total, total, status || "new", x.id);
    setO(o[0], "2026-10-05", 1000); setO(o[1], "2026-10-07", 2000); setO(o[2], "2026-10-14", 1500); setO(o[3], "2026-11-02", 3000);
    setO(o[4], "2026-10-05", 5000, "cancelled");
    const ing = Number(db.prepare("INSERT INTO ingredients (name, unit, qty, cost) VALUES ('TestCheese', 'kg', 10, 50)").run().lastInsertRowid);
    const use = (x, cost) => db.prepare("INSERT INTO order_usage (order_id, ingredient_id, qty, cost) VALUES (?, ?, 1, ?)").run(x.id, ing, cost);
    use(o[0], 300); use(o[1], 500); use(o[2], 400); use(o[3], 900); use(o[4], 999);
    const at = "2026-10-05T10:00:00Z";
    db.prepare("INSERT INTO stock_moves (ingredient_id, at, date, delta, kind, note) VALUES (?, ?, '2026-10-07', -2, 'waste', 'spoiled')").run(ing, at);   // 2 kg x 50
    const cash = (date, kind, amount, cat) => db.prepare("INSERT INTO cash_moves (date, at, kind, amount, reason, category) VALUES (?, ?, ?, ?, 'x', ?)").run(date, at, kind, amount, cat);
    cash("2026-10-05", "out", 100, "Gas"); cash("2026-10-05", "out", 400, "Ingredients"); cash("2026-10-07", "in", 500, null); cash("2026-10-07", "out", 50, null);
    const bill = Number(db.prepare("INSERT INTO monthly_bills (name, amount, category, method, due_day, created_at) VALUES ('Shop rent', 2000, 'Rent', 'bank', 5, '2026-09-01T00:00:00Z')").run().lastInsertRowid);
    db.prepare("INSERT INTO expenses (date, at, amount, category, reason, method, bill_id, bill_month) VALUES ('2026-10-05', ?, 2000, 'Rent', 'rent Oct', 'bank', ?, '2026-10')").run(at, bill);
    db.prepare("INSERT INTO expenses (date, at, amount, category, reason, method) VALUES ('2026-10-14', ?, 1000, 'Salary', 'Salary', 'cash')").run(at);
    db.prepare("INSERT INTO refunds (order_id, date, at, method, amount, reason) VALUES (?, '2026-10-05', ?, 'cash', 200, 'cold')").run(o[0].id, at);
    db.prepare("INSERT INTO refunds (order_id, date, at, method, amount, reason) VALUES (?, '2026-10-05', ?, 'cash', 700, 'x')").run(o[4].id, at);   // on a cancelled order: not counted

    const get = async (q, tok) => call("GET", "/api/reports/pl?" + q, null, tok || mgr);
    t("cashier can not see it", (await get("by=day", cas)).code === 403);
    t("bad view / bad date / from after to / too long refused", (await get("by=year")).code === 400 && (await get("by=day&from=2026-13-01&to=2026-10-01")).code === 400
      && (await get("by=day&from=2026-10-09&to=2026-10-01")).code === 400 && (await get("by=day&from=2024-01-01&to=2026-10-01")).code === 400);

    let r = (await get("by=day&from=2026-10-05&to=2026-10-07")).body;
    const [a, b, c] = r.rows;
    t("daily: one row per day, empty day included", r.rows.length === 3 && r.rows.map((x) => x.key).join() === "2026-10-05,2026-10-06,2026-10-07" && !b.orders && b.profit === 0, r.rows.map((x) => x.key));
    t("ingredient costs entered -> tracked", r.tracked === true);
    t("5 Oct: sales 1000 - refund 200 (cancelled order and its refund left out) = 800", a.orders === 1 && a.sales === 1000 && a.refunds === 200 && a.netSales === 800, a);
    t("5 Oct: ingredients USED 300 (cancelled order's 999 left out)", a.food === 300 && a.gross === 500, a);
    t("5 Oct: expenses = gas 100 + rent 2000; buying ingredients 400 NOT an expense (shown as stock bought)", a.expenses === 2100 && a.byCategory.Gas === 100 && a.byCategory.Rent === 2000 && !a.byCategory.Ingredients && a.stockBought === 400, a);
    t("5 Oct: loss 1600, margin -200%", a.profit === -1600 && a.margin === -200, a);
    t("7 Oct: waste 2 kg x 50 = 100; cash put IN is not income; cash out with no category counted", c.waste === 100 && c.gross === 1400 && c.expenses === 50 && c.byCategory["No category"] === 50 && c.profit === 1350, c);
    t("totals add up", r.totals.netSales === 2800 && r.totals.food === 800 && r.totals.waste === 100 && r.totals.expenses === 2150 && r.totals.profit === -250 && r.totals.stockBought === 400 && r.totals.daysOpen === 2, r.totals);
    t("rows sum to the total", r.rows.reduce((s, x) => s + x.profit, 0) === r.totals.profit && r.rows.reduce((s, x) => s + x.netSales, 0) === r.totals.netSales);
    t("warns about cash out with no category; best and weakest day", r.noCategory === true && r.best.label.includes("7") && r.worst.profit === -1600, { best: r.best, worst: r.worst });
    t("compared with the 3 days before (nothing then)", r.previous.from === "2026-10-02" && r.previous.to === "2026-10-04" && r.previous.netSales === 0 && r.previous.profitChange === null, r.previous);

    r = (await get("by=week&from=2026-10-07&to=2026-10-14")).body;
    t("weekly: starts on Monday 5 Oct, two weeks, second one 'so far'", r.from === "2026-10-05" && r.rows.length === 2 && r.rows[0].key === "2026-10-05" && r.rows[1].key === "2026-10-12" && r.rows[1].partial && !r.rows[0].partial, r.rows.map((x) => [x.key, x.to, x.partial]));
    t("weekly figures: week 1 = -250, week 2 = 1500 - 400 - salary 1000 = 100", r.rows[0].profit === -250 && r.rows[1].profit === 100 && r.totals.profit === -150, r.rows.map((x) => x.profit));
    t("weekly: compared with the 10 days before, sales change worked out", r.previous.to === "2026-10-04" && r.previous.salesChange === null);

    r = (await get("by=month&from=2026-10-01&to=2026-11-30")).body;
    const [oct, nov] = r.rows;
    t("monthly: Oct and Nov", r.rows.length === 2 && oct.key === "2026-10" && nov.key === "2026-11" && oct.label === "Oct 2026", r.rows.map((x) => x.label));
    t("Oct profit -150, Nov 3000 - 900 = 2100", oct.profit === -150 && nov.profit === 2100, [oct.profit, nov.profit]);
    t("Oct rent was paid -> nothing still to pay; Nov rent not paid -> 2000 still to pay, 100 after that", oct.owed && oct.owed.total === 0 && nov.owed.total === 2000 && nov.owed.bills[0].name === "Shop rent" && nov.profitAfterOwed === 100, [oct.owed, nov.owed]);
    t("month totals: profit 1950, still to pay 2000, after that -50", r.totals.profit === 1950 && r.totals.owed === 2000 && r.totals.profitAfterOwed === -50, r.totals);
    t("categories listed biggest first, 'No category' last", r.categories[0] === "Rent" && r.categories[r.categories.length - 1] === "No category", r.categories);
    r = (await get("by=month&from=2026-09-01&to=2026-09-30")).body;
    t("a month before the shop's first order: no bills 'still to pay'", r.rows[0].owed === null, r.rows[0].owed);
    const nextYear = Number(r.today.slice(0, 4)) + 1;   // always in the future, whatever today is
    r = (await get(`by=month&from=${nextYear}-03-01&to=${nextYear}-03-31`)).body;
    t("a month that has not come yet: nothing 'still to pay' worked out", r.rows[0].owed === null);

    // salary still due shows up for the month
    const sara = db.prepare("SELECT id FROM staff WHERE name = 'Sara'").get().id;
    db.prepare("INSERT INTO staff_pay (staff_id, type, amount, deduct) VALUES (?, 'month', 31000, 0)").run(sara);
    r = (await get("by=month&from=2026-10-01&to=2026-10-31")).body;
    t("Oct: Sara's salary 31000 not paid -> still to pay", r.rows[0].owed.salary.some((s) => s.name === "Sara" && s.amount === 31000) && r.rows[0].owed.total === 31000, r.rows[0].owed);

    // a shop with no ingredient costs: what was PAID for ingredients counts instead
    db.exec("UPDATE ingredients SET cost = 0; UPDATE order_usage SET cost = NULL");
    r = (await get("by=day&from=2026-10-05&to=2026-10-05")).body;
    t("no ingredient costs: not tracked, ingredients bought 400 counted as an expense, no 'used' cost", r.tracked === false && r.rows[0].food === 0 && r.rows[0].byCategory.Ingredients === 400 && r.rows[0].expenses === 2500 && r.rows[0].profit === 800 - 2500, r.rows[0]);
    t("defaults: daily = this month so far, monthly = this year", (await get("by=day")).body.from.endsWith("-01") && (await get("by=month")).body.from.endsWith("-01-01"));
  } catch (e) { t("test ran without crashing", false, String(e && e.stack || e)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  process.exit(fails ? 1 : 0);
})();
