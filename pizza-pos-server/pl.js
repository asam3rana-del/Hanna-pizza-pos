// Step 255: Profit & Loss by day, week or month (manager).
// For each period: sales (orders not cancelled, by order date) minus refunds = net sales;
// minus ingredients USED (cost remembered on each order, Step 33) and ingredients thrown away (stock "waste", at today's cost) = gross profit;
// minus every expense written down (cash taken out of the drawer + paid outside the drawer, by category; salary, advances,
// petrol and bills are already written there) = profit.
// Ingredients are counted ONCE: when the shop has ingredient costs, buying stock ("Ingredients" category, supplier payments) is not an
// expense here (it becomes one when it is used); it is shown on its own as "Stock bought". A shop with no ingredient costs yet counts
// what it paid for ingredients instead (the screen says so).
// Month view also shows what is still to pay for each month (monthly bills not paid, salary still due) and the profit after that.
// Reads only.
const db = require("./db");
const money = (n) => Math.round(Number(n) * 100) / 100;
const pct = (a, b) => (b > 0 ? Math.round((a / b) * 1000) / 10 : null);
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const parse = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
const addDays = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return ymd(d); };
const DAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const monday = (s) => { const d = parse(s); return addDays(s, -((d.getDay() + 6) % 7)); };
const monthEnd = (m) => { const [y, mo] = m.split("-").map(Number); return ymd(new Date(y, mo, 0)); };
const INGREDIENTS = "Ingredients";

// which period a date falls in
function bucketOf(by, date) {
  if (by === "month") { const k = date.slice(0, 7), [y, m] = k.split("-").map(Number); return { key: k, label: `${MON[m - 1]} ${y}`, from: k + "-01", to: monthEnd(k) }; }
  if (by === "week") { const k = monday(date), e = addDays(k, 6), a = parse(k), b = parse(e); return { key: k, label: `${a.getDate()} ${MON[a.getMonth()]} – ${b.getDate()} ${MON[b.getMonth()]}`, from: k, to: e }; }
  return { key: date, label: `${DAY[parse(date).getDay()]} ${parse(date).getDate()} ${MON[parse(date).getMonth()]}`, from: date, to: date };
}

// default range for each view
function defaults(by, today) {
  if (by === "month") return { from: today.slice(0, 4) + "-01-01", to: today };
  if (by === "week") return { from: addDays(monday(today), -7 * 7), to: today };   // this week + 7 before
  return { from: today.slice(0, 8) + "01", to: today };   // this month so far
}

function tracked() {
  return !!db.prepare("SELECT 1 FROM ingredients WHERE cost > 0 UNION ALL SELECT 1 FROM order_usage WHERE cost IS NOT NULL LIMIT 1").get();
}

// everything per day in [from, to]
function perDay(from, to, categoryOf, NO_CATEGORY) {
  const days = new Map(), day = (d) => { let x = days.get(d); if (!x) days.set(d, (x = { orders: 0, sales: 0, discount: 0, fees: 0, refunds: 0, food: 0, waste: 0, cats: new Map() })); return x; };
  for (const r of db.prepare(`SELECT order_date d, COUNT(*) n, COALESCE(SUM(total),0) s, COALESCE(SUM(discount),0) disc, COALESCE(SUM(delivery_fee),0) fee
      FROM orders WHERE order_date BETWEEN ? AND ? AND status != 'cancelled' GROUP BY order_date`).all(from, to)) Object.assign(day(r.d), { orders: r.n, sales: r.s, discount: r.disc, fees: r.fee });
  for (const r of db.prepare(`SELECT r.date d, COALESCE(SUM(r.amount),0) v FROM refunds r JOIN orders o ON o.id = r.order_id
      WHERE r.date BETWEEN ? AND ? AND o.status != 'cancelled' GROUP BY r.date`).all(from, to)) day(r.d).refunds = r.v;
  for (const r of db.prepare(`SELECT o.order_date d, COALESCE(SUM(COALESCE(u.cost, u.qty * g.cost)),0) v FROM order_usage u
      JOIN orders o ON o.id = u.order_id JOIN ingredients g ON g.id = u.ingredient_id
      WHERE o.order_date BETWEEN ? AND ? AND o.status != 'cancelled' GROUP BY o.order_date`).all(from, to)) day(r.d).food = r.v;
  for (const r of db.prepare(`SELECT m.date d, COALESCE(SUM(ABS(m.delta) * g.cost),0) v FROM stock_moves m JOIN ingredients g ON g.id = m.ingredient_id
      WHERE m.kind = 'waste' AND m.date BETWEEN ? AND ? GROUP BY m.date`).all(from, to)) day(r.d).waste = r.v;
  const add = (d, c, v) => { const m = day(d).cats; m.set(c, (m.get(c) || 0) + v); };
  for (const r of db.prepare("SELECT date d, category c, amount v FROM cash_moves WHERE kind = 'out' AND date BETWEEN ? AND ?").all(from, to)) add(r.d, categoryOf(r.c) || NO_CATEGORY, r.v);
  for (const r of db.prepare("SELECT date d, category c, amount v FROM expenses WHERE date BETWEEN ? AND ?").all(from, to)) add(r.d, categoryOf(r.c) || "Other", r.v);
  return days;
}

function finish(b, isTracked) {
  const cats = [...b.cats.entries()];
  const stockBought = isTracked ? cats.filter(([c]) => c === INGREDIENTS).reduce((a, [, v]) => a + v, 0) : 0;
  const byCategory = {};
  for (const [c, v] of cats) if (!(isTracked && c === INGREDIENTS)) byCategory[c] = money((byCategory[c] || 0) + v);
  const expenses = money(Object.values(byCategory).reduce((a, v) => a + v, 0));
  const netSales = money(b.sales - b.refunds), food = isTracked ? money(b.food) : 0, waste = isTracked ? money(b.waste) : 0;
  const gross = money(netSales - food - waste), profit = money(gross - expenses);
  return { orders: b.orders, sales: money(b.sales), discount: money(b.discount), deliveryFees: money(b.fees), refunds: money(b.refunds), netSales,
    avgOrder: b.orders ? money(b.sales / b.orders) : 0, food, foodPct: pct(food, netSales), waste, gross, expenses, byCategory, stockBought: money(stockBought),
    profit, margin: pct(profit, netSales) };
}
const empty = () => ({ orders: 0, sales: 0, discount: 0, fees: 0, refunds: 0, food: 0, waste: 0, cats: new Map() });
function merge(into, d) {
  for (const k of ["orders", "sales", "discount", "fees", "refunds", "food", "waste"]) into[k] += d[k];
  for (const [c, v] of d.cats) into.cats.set(c, (into.cats.get(c) || 0) + v);
}

// what is still to pay for a month: monthly bills with no payment for it, salary still due
function owedFor(month, today) {
  if (month > today.slice(0, 7)) return null;
  // months before the shop's first order (before it used this POS) are not counted
  const first = db.prepare("SELECT MIN(order_date) d FROM orders").get().d;
  if (!first || month < first.slice(0, 7)) return null;
  const paid = db.prepare("SELECT 1 FROM expenses WHERE bill_id = ? AND bill_month = ? LIMIT 1");
  const bills = db.prepare("SELECT id, name, amount, created_at FROM monthly_bills WHERE active = 1").all()
    .filter((b) => { const w = new Date(b.created_at); return isNaN(w) || ymd(w).slice(0, 7) <= month; })
    .filter((b) => !paid.get(b.id, month)).map((b) => ({ name: b.name, amount: money(b.amount) }));
  let salary = [];
  try { const p = require("./staffpay").payroll; if (p) salary = p(month).staff.filter((s) => s.due > 0).map((s) => ({ name: s.name, amount: s.due })); } catch {}
  const total = money([...bills, ...salary].reduce((a, x) => a + x.amount, 0));
  return { bills, salary, total };
}

function report(by, from, to, today, categoryOf, NO_CATEGORY) {
  const isTracked = tracked();
  // whole periods: a week / month view starts on its first day so the first row is complete
  const start = bucketOf(by, from).from, end = to;
  const days = perDay(start, end, categoryOf, NO_CATEGORY);
  const buckets = new Map();
  for (let d = start; d <= end; d = addDays(d, 1)) {
    const k = bucketOf(by, d); let b = buckets.get(k.key);
    if (!b) buckets.set(k.key, (b = { ...k, to: k.to > end ? end : k.to, raw: empty(), open: 0 }));
    const x = days.get(d); if (x) { merge(b.raw, x); if (x.orders) b.open++; }
  }
  const all = empty(), rows = [];
  for (const b of buckets.values()) {
    merge(all, b.raw);
    const r = { key: b.key, label: b.label, from: b.from, to: b.to, daysOpen: b.open, partial: by !== "day" && b.to < bucketOf(by, b.from).to, ...finish(b.raw, isTracked) };
    if (by === "month") { r.owed = owedFor(b.key, today); if (r.owed) r.profitAfterOwed = money(r.profit - r.owed.total); }
    rows.push(r);
  }
  const totals = finish(all, isTracked);
  totals.daysOpen = rows.reduce((a, r) => a + r.daysOpen, 0);
  totals.profitPerOpenDay = totals.daysOpen ? money(totals.profit / totals.daysOpen) : 0;
  if (by === "month") { totals.owed = money(rows.reduce((a, r) => a + (r.owed ? r.owed.total : 0), 0)); totals.profitAfterOwed = money(totals.profit - totals.owed); }
  // the same length of time just before, for comparison
  const len = Math.round((parse(end) - parse(start)) / 86400000) + 1, pTo = addDays(start, -1), pFrom = addDays(start, -len);
  const prev = empty(); for (const x of perDay(pFrom, pTo, categoryOf, NO_CATEGORY).values()) merge(prev, x);
  const p = finish(prev, isTracked);
  const change = (a, b) => (b ? Math.round(((a - b) / Math.abs(b)) * 1000) / 10 : null);
  const previous = { from: pFrom, to: pTo, netSales: p.netSales, profit: p.profit, expenses: p.expenses, orders: p.orders,
    salesChange: change(totals.netSales, p.netSales), profitChange: change(totals.profit, p.profit) };
  const withSales = rows.filter((r) => r.orders);
  const best = withSales.length ? withSales.reduce((a, r) => (r.profit > a.profit ? r : a)) : null, worst = withSales.length > 1 ? withSales.reduce((a, r) => (r.profit < a.profit ? r : a)) : null;
  const categories = [...new Set(rows.flatMap((r) => Object.keys(r.byCategory)))].sort((a, b) => (a === NO_CATEGORY) - (b === NO_CATEGORY) || (totals.byCategory[b] || 0) - (totals.byCategory[a] || 0));
  return { by, from: start, to: end, today, tracked: isTracked, rows, totals, categories, previous,
    best: best && { label: best.label, profit: best.profit }, worst: worst && { label: worst.label, profit: worst.profit },
    noCategory: (totals.byCategory[NO_CATEGORY] || 0) > 0 };
}

function mount(app, { R, wrap, HttpError, businessDate, validDate, categoryOf, NO_CATEGORY }) {
  app.get("/api/reports/pl", R("manager"), wrap((req, res) => {
    const by = String(req.query.by || "day");
    if (!["day", "week", "month"].includes(by)) throw new HttpError(400, "by must be day, week or month");
    const today = businessDate(), d = defaults(by, today);
    const from = String(req.query.from || d.from), to = String(req.query.to || d.to);
    if (!validDate(from) || !validDate(to)) throw new HttpError(400, "Dates must look like 2026-10-03");
    if (from > to) throw new HttpError(400, "'From' date is after 'To' date");
    if ((parse(to) - parse(bucketOf(by, from).from)) / 86400000 > 400) throw new HttpError(400, "Choose about one year or less");
    res.json(report(by, from, to, today, categoryOf, NO_CATEGORY));
  }));
}
module.exports = { mount, report, bucketOf };
