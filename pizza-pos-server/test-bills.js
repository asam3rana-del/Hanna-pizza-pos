// Step 158 + 159: self-test of monthly bills (add / edit / remove / pay, late and due status, month change, Reports link, suggestion) on a throw-away copy with its own empty database.
// Run:  node test-bills.js      -> PASS/FAIL lines; exit code 1 if anything fails.
process.env.TZ = "UTC";
const fs = require("fs"), os = require("os"), path = require("path"), vm = require("vm");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-bill-"));
for (const f of fs.readdirSync(__dirname)) if (f.endsWith(".js") && !f.startsWith("test-")) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
const realLog = console.log; console.log = () => {};
let db, mountReports, mountStock, bills;
try { db = require(path.join(tmp, "db.js")); bills = require(path.join(tmp, "bills.js")); mountReports = require(path.join(tmp, "reports.js")); mountStock = require(path.join(tmp, "stock.js")); } finally { console.log = realLog; }
const pending = [];
try {
  class HttpError extends Error { constructor(s, m) { super(m); this.status = s; } }
  const h = {};
  const reg = (v) => (p, ...a) => { h[v + " " + p] = a[a.length - 1]; };
  const app = { get: reg("GET"), post: reg("POST"), delete: reg("DELETE"), put: reg("PUT"), patch() {} };
  const audits = [];
  let TODAY = "2026-10-09";
  const auth = { HttpError, audit: (u, k) => audits.push(k), getSetting: (k, d) => d, setSetting() {} };
  mountReports(app, { auth, R: () => (q, s, n) => n && n(), businessDate: () => TODAY, HttpError });
  mountStock(app, { auth, R: () => (q, s, n) => n && n(), broadcast() {}, today: () => TODAY, nowIso: () => TODAY + "T10:00:00Z" });
  const call = (key, req = {}) => { let out, code = 200; h[key]({ params: {}, query: {}, body: {}, user: { name: "T", role: "manager" }, ...req }, { json: (x) => { out = x; }, status(c) { code = c; return this; } }); return { out, code }; };
  const add = (b) => call("POST /api/bills", { body: b });
  const list = () => call("GET /api/bills").out;
  const byName = (n) => list().rows.find((r) => r.name === n);
  const good = { name: "Shop rent", amount: 40000, due_day: 5, category: "rent", method: "bank" };

  t("bad name / amount / day / category / method are each refused", [{ ...good, name: "" }, { ...good, amount: 0 }, { ...good, due_day: 0 }, { ...good, due_day: 32 }, { ...good, due_day: 2.5 }, { ...good, category: "x" }, { ...good, method: "cheque" }].every((b) => add(b).code === 400) && db.prepare("SELECT COUNT(*) n FROM monthly_bills").get().n === 0);
  t("empty list answers fine", list().rows.length === 0 && list().unpaidTotal === 0);
  let r = add(good);
  t("saved (201), category normalised, same name (any case) refused with 409", r.code === 201 && db.prepare("SELECT category FROM monthly_bills").get().category === "Rent" && add({ ...good, name: "SHOP RENT" }).code === 409);
  add({ name: "Electricity", amount: 8000, due_day: 12, category: "Electricity", method: "easypaisa" });
  add({ name: "Cook salary", amount: 30000, due_day: 31, category: "Salary", method: "bank" });

  // today = 9 Oct: rent (5th) is late by 4 days, electricity in 3 days, salary due 31st
  let l = list();
  t("statuses on 9 Oct: Rent late 4 days, Electricity in 3 days, Salary in 22 days; worst first", l.rows[0].name === "Shop rent" && l.rows[0].status === "late" && l.rows[0].days === 4 && byName("Electricity").status === "upcoming" && byName("Electricity").days === 3 && byName("Cook salary").days === 22 && l.lateCount === 1 && l.unpaidTotal === 78000, l);
  t("month label and due date are right", l.monthLabel === "Oct 2026" && byName("Cook salary").due_date === "2026-10-31");
  TODAY = "2026-10-05"; t("due on the day itself is 'due' (today)", byName("Shop rent").status === "due" && list().dueCount === 1); TODAY = "2026-10-09";
  t("due day 31 in a 30-day month means the 30th; in February the 28th", bills.dueDate("2026-11", 31) === "2026-11-30" && bills.dueDate("2026-02", 31) === "2026-02-28" && bills.dueDate("2028-02", 30) === "2028-02-29");

  const sug = () => call("GET /api/reports/suggestions").out.suggestions;
  t("suggestion: the late bill is named with its days", sug().some((s) => s.level === "warn" && /Shop rent Rs 40,000 \(4 din late\)/.test(s.text) && s.link === "/cash.html"), sug());

  // pay
  r = call("POST /api/bills/:id/pay", { params: { id: byName("Shop rent").id } });
  const exp = db.prepare("SELECT * FROM expenses").get();
  t("pay: one expense today with the bill's category/method, reason with month, linked to the bill", r.code === 201 && exp.amount === 40000 && exp.date === "2026-10-09" && exp.category === "Rent" && exp.method === "bank" && exp.reason === "Shop rent Oct 2026" && exp.bill_id && exp.bill_month === "2026-10", exp);
  t("pay twice in the same month is refused (409), still one expense", call("POST /api/bills/:id/pay", { params: { id: exp.bill_id } }).code === 409 && db.prepare("SELECT COUNT(*) n FROM expenses").get().n === 1);
  t("paid bill shows Paid with date and amount; unpaid total drops; goes last", byName("Shop rent").status === "paid" && byName("Shop rent").paid_on === "2026-10-09" && list().rows[2].name === "Shop rent" && list().unpaidTotal === 38000 && list().lateCount === 0);
  t("suggestion for the late bill is gone (only the 3-day-away electricity is mentioned)", !sug().some((s) => /din late/.test(s.text)) && sug().some((s) => s.level === "info" && /Electricity Rs 8,000 \(3 din mein\)/.test(s.text)), sug());
  // a different amount (electricity varies)
  r = call("POST /api/bills/:id/pay", { params: { id: byName("Electricity").id }, body: { amount: 9250 } });
  t("pay with another amount uses it; bad amount refused", r.code === 201 && byName("Electricity").paid_amount === 9250 && call("POST /api/bills/:id/pay", { params: { id: byName("Cook salary").id }, body: { amount: -5 } }).code === 400);
  const sum = call("GET /api/reports/summary", { query: { from: "2026-10-01", to: "2026-10-09" } }).out;
  t("Reports count both payments as 'paid outside the drawer' (49250)", sum.bottomLine && sum.bottomLine.otherExpenses === 49250 && sum.bottomLine.byCategory.some((c) => c.category === "Rent" && c.amount === 40000), sum.bottomLine);

  // deleting the expense makes the bill unpaid again
  call("DELETE /api/expenses/:id", { params: { id: exp.id } });
  t("deleting the expense makes the bill unpaid again", byName("Shop rent").status === "late" && db.prepare("SELECT COUNT(*) n FROM expenses").get().n === 1);

  // next month: paid status does not carry over
  TODAY = "2026-11-02";
  t("next month: all three are unpaid again (Nov 2026), none late yet", list().monthLabel === "Nov 2026" && list().rows.every((x) => x.status !== "paid" && x.status !== "late") && byName("Cook salary").due_date === "2026-11-30");
  r = call("POST /api/bills/:id/pay", { params: { id: byName("Electricity").id } });
  t("paying in November works again and is marked 2026-11", r.code === 201 && db.prepare("SELECT bill_month m FROM expenses ORDER BY id DESC").get().m === "2026-11");
  TODAY = "2026-10-09";

  // edit / remove
  const id = byName("Cook salary").id;
  t("edit amount only (keeps the other fields); bad edit refused; unknown id 404", call("PUT /api/bills/:id", { params: { id }, body: { amount: 32000 } }).code === 200 && byName("Cook salary").amount === 32000 && byName("Cook salary").due_day === 31 && call("PUT /api/bills/:id", { params: { id }, body: { due_day: 40 } }).code === 400 && call("PUT /api/bills/:id", { params: { id: 999 }, body: { amount: 1 } }).code === 404);
  t("editing to another bill's name is refused (409)", call("PUT /api/bills/:id", { params: { id }, body: { name: "shop rent" } }).code === 409);
  r = call("DELETE /api/bills/:id", { params: { id } });
  t("remove stops the reminder; row kept (inactive); second remove is 404; a removed name can be used again", r.code === 200 && !byName("Cook salary") && call("DELETE /api/bills/:id", { params: { id } }).code === 404 && add({ name: "Cook salary", amount: 1, due_day: 1, category: "Salary", method: "bank" }).code === 201);
  t("removing a bill leaves its paid expenses in Reports (Oct and Nov electricity)", db.prepare("SELECT COUNT(*) n FROM expenses").get().n === 2);
  t("everything is written to the activity log", ["bill.add", "bill.edit", "bill.remove", "bill.pay"].every((k) => audits.includes(k)));

  // Step 159 (rebuilt): unpaid bills of earlier months stay in the list
  TODAY = "2026-10-09";
  add({ name: "Internet", amount: 1500, due_day: 10, category: "Other", method: "bank" });
  const net = db.prepare("SELECT id FROM monthly_bills WHERE name = 'Internet'").get().id;
  db.prepare("UPDATE monthly_bills SET created_at = '2026-07-15T10:00:00.000Z' WHERE id = ?").run(net);
  const nets = () => list().rows.filter((x) => x.id === net);
  l = list();
  t("159: written 15 Jul, so Aug and Sep are late (not Jul, its due day was before the bill was written)", nets().filter((x) => x.earlier).map((x) => x.month).sort().join() === "2026-08,2026-09", nets());
  const sep = () => nets().find((x) => x.month === "2026-09");
  t("159: earlier lines are red late with days from their own due date, month label, on top", sep() && sep().status === "late" && sep().days === 29 && sep().monthLabel === "Sep 2026" && nets().find((x) => x.month === "2026-08").days === 60 && l.rows[0].earlier === true, l.rows.slice(0, 3));
  t("159: this month's Internet line is still there (in 1 day), not earlier", nets().some((x) => !x.earlier && x.month === "2026-10" && x.status === "upcoming" && x.days === 1));
  t("159: earlierCount / earlierTotal at the top, and in the unpaid total", l.earlierCount === 2 && l.earlierTotal === 3000 && l.unpaidTotal >= 3000, { c: l.earlierCount, t: l.earlierTotal });
  t("159: suggestion names the month", sug().some((s) => s.level === "warn" && /Internet Sep 2026 Rs 1,500 \(29 din late\)/.test(s.text)), sug());
  t("159: a bad month is refused (400): wrong shape, future, more than 6 months back", ["2026-13", "2026-11", "2026-03", "Oct", 202609].every((m) => call("POST /api/bills/:id/pay", { params: { id: net }, body: { month: m } }).code === 400));
  r = call("POST /api/bills/:id/pay", { params: { id: net }, body: { month: "2026-09" } });
  const se = db.prepare("SELECT * FROM expenses WHERE bill_id = ? AND bill_month = '2026-09'").get(net);
  t("159: Pay with month pays that month: expense today, bill_month 2026-09, reason with the month", r.code === 201 && se && se.date === "2026-10-09" && se.reason === "Internet Sep 2026" && se.amount === 1500, se);
  t("159: the Sep line is gone, Aug stays; paying Sep again is 409", !sep() && nets().some((x) => x.month === "2026-08") && call("POST /api/bills/:id/pay", { params: { id: net }, body: { month: "2026-09" } }).code === 409);
  t("159: paying Sep did not pay October", nets().some((x) => x.month === "2026-10" && x.status !== "paid"));
  call("DELETE /api/expenses/:id", { params: { id: se.id } });
  t("159: deleting that expense brings the Sep line back", !!sep());
  db.prepare("UPDATE monthly_bills SET created_at = '2025-01-01T10:00:00.000Z' WHERE id = ?").run(net);
  t("159: at most 6 earlier months are looked at", nets().filter((x) => x.earlier).length === 6 && nets().filter((x) => x.earlier).map((x) => x.month).sort()[0] === "2026-04");
  let chk = null; { const realLog2 = console.log; console.log = () => {}; try { chk = require(path.join(tmp, "check.js")); } finally { console.log = realLog2; } }
  const runC = () => new Promise((res) => chk.run({ today: TODAY }).then(res, () => res(null)));
  pending.push(runC().then((cr) => { const bl = cr && cr.checks.find((x) => x.id === "bills"); t("159: Shop check bills line names the earlier month and is a Problem (over 30 days late)", bl && bl.status === "bad" && /Internet Apr 2026 \d+ days late/.test(bl.detail), bl); }));
  db.prepare("UPDATE monthly_bills SET active = 0 WHERE id = ?").run(net);
  t("159: a removed bill shows no earlier lines", nets().length === 0);
  pending.push(Promise.resolve().then(() => db.prepare("UPDATE monthly_bills SET active = 1 WHERE id = ?").run(net)));

  const cash = fs.readFileSync(path.join(__dirname, "public", "cash.html"), "utf8");
  [...cash.matchAll(/<script(?![^>]*src)[^>]*>([\s\S]*?)<\/script>/g)].forEach((m) => { try { new vm.Script(m[1]); t("cash.html script parses", true); } catch (e) { t("cash.html script parses", false, e.message); } });
  t("159: cash.html sends the month on Pay and shows earlier months", /data-bmonth/.test(cash) && /month: x\.month/.test(cash) && /earlierCount/.test(cash));
  t("Cash drawer: manager-only Monthly bills card with Pay / change / remove / add wired", /Monthly bills/.test(cash) && /if\(mgr\) h \+= billsHtml\(\)/.test(cash) && /data-bpay/.test(cash) && /data-bedit/.test(cash) && /data-bdel/.test(cash) && /doBill/.test(cash));
} catch (e) { t("test ran without crashing", false, e.stack); }
Promise.all(pending).catch((e) => t("test ran without crashing", false, e.stack)).then(() => {
  console.log(fails ? "\n" + fails + " check(s) FAILED" : "\nAll checks passed");
  process.exit(fails ? 1 : 0);
});
