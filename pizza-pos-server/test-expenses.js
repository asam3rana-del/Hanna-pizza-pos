// Step 157: self-test of expenses paid outside the drawer (add / list / delete, bottom line, CSV) on a throw-away copy with its own empty database.
// Run:  node test-expenses.js      -> PASS/FAIL lines; exit code 1 if anything fails.
const fs = require("fs"), os = require("os"), path = require("path"), vm = require("vm");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-exp-"));
for (const f of fs.readdirSync(__dirname)) if (f.endsWith(".js") && !f.startsWith("test-")) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
const realLog = console.log; console.log = () => {};
let db, mount;
try { db = require(path.join(tmp, "db.js")); mount = require(path.join(tmp, "reports.js")); } finally { console.log = realLog; }
try {
  class HttpError extends Error { constructor(s, m) { super(m); this.status = s; } }
  const h = {};
  const reg = (v) => (p, ...a) => { h[v + " " + p] = a[a.length - 1]; };
  const app = { get: reg("GET"), post: reg("POST"), delete: reg("DELETE"), put() {}, patch() {} };
  const audits = [];
  mount(app, { auth: { HttpError, audit: (u, k) => audits.push(k) }, R: () => (q, s, n) => n && n(), businessDate: () => "2026-10-09", HttpError });
  const call = (key, req = {}) => { let out, code = 200; h[key]({ params: {}, query: {}, body: {}, user: { name: "T", role: "manager" }, ...req }, { json: (x) => { out = x; }, status(c) { code = c; return this; } }); return { out, code }; };
  const add = (b) => call("POST /api/expenses", { body: b });
  const good = { amount: 40000, category: "rent", method: "bank", reason: "Shop rent October" };

  t("missing amount / category / how paid / reason are each refused", [{ ...good, amount: 0 }, { ...good, category: "" }, { ...good, method: "" }, { ...good, reason: "" }, { ...good, category: "Nonsense" }, { ...good, method: "cheque" }].every((b) => add(b).code === 400) && db.prepare("SELECT COUNT(*) n FROM expenses").get().n === 0);
  t("a future date and a bad date are refused", add({ ...good, date: "2026-10-10" }).code === 400 && add({ ...good, date: "10/09/2026" }).code === 400);
  let r = add(good);
  t("saved: today's date by default, category as in the list, id returned", r.code === 201 && r.out.id > 0 && db.prepare("SELECT date, category, method FROM expenses").get().date === "2026-10-09" && db.prepare("SELECT category FROM expenses").get().category === "Rent", r);
  add({ amount: 3000, category: "Electricity", method: "easypaisa", reason: "bill", date: "2026-10-05" });
  add({ amount: 9999, category: "Salary", method: "owner", reason: "old month", date: "2026-08-01" });

  const lst = call("GET /api/expenses", { query: { from: "2026-10-01", to: "2026-10-09" } }).out;
  t("list for the range: 2 rows, total 43000, newest date first, categories and methods given", lst.count === 2 && lst.total === 43000 && lst.rows[0].date === "2026-10-09" && lst.categories.includes("Rent") && lst.methods.bank === "Bank", lst);
  t("an empty range gives an empty list, not an error", call("GET /api/expenses", { query: { from: "2026-01-01", to: "2026-01-02" } }).out.rows.length === 0);

  // drawer cash out of 500 (Gas) + 43000 outside = one bottom line
  call("POST /api/cash/open", { body: { opening_cash: 1000 } });
  call("POST /api/cash/move", { body: { kind: "out", amount: 500, reason: "gas", category: "Gas" } });
  const s = call("GET /api/reports/summary", { query: { from: "2026-10-01", to: "2026-10-09" } }).out, b = s.bottomLine;
  t("bottom line: expenses 43500 = drawer 500 + outside 43000 (Left over = sales - 43500)", b && b.expenses === 43500 && b.drawerExpenses === 500 && b.otherExpenses === 43000 && b.profit === -43500, b);
  t("one category list for both: Rent 40000 first (92%), Electricity, Gas", b.byCategory.map((c) => c.category).join() === "Rent,Electricity,Gas" && b.byCategory[0].amount === 40000 && b.byCategory[0].pct === 92, b.byCategory);
  t("other months are not in the range", s.otherExpenses.total === 43000);
  const only = call("GET /api/reports/summary", { query: { from: "2026-08-01", to: "2026-08-31" } }).out.bottomLine;
  t("a month with only outside expenses still shows a bottom line", only && only.expenses === 9999 && only.drawerExpenses === 0, only);

  r = call("DELETE /api/expenses/:id", { params: { id: 999 } });
  t("deleting an unknown expense is 404", r.code === 404);
  const id = db.prepare("SELECT id FROM expenses WHERE amount = 3000").get().id;
  r = call("DELETE /api/expenses/:id", { params: { id } });
  t("delete works and is written to the activity log", r.code === 200 && db.prepare("SELECT COUNT(*) n FROM expenses").get().n === 2 && audits.includes("expense.delete") && audits.includes("expense.add"));

  const ex = fs.readFileSync(path.join(tmp, "exports.js"), "utf8");
  t("CSV 'Other expenses' (kind=expenses) exists with Paid by column", /expenses: \{/.test(ex) && /"Paid by"/.test(ex) && /cashmoves, expenses, customers/.test(ex));
  const cash = fs.readFileSync(path.join(__dirname, "public", "cash.html"), "utf8"), rep = fs.readFileSync(path.join(__dirname, "public", "reports.html"), "utf8");
  for (const [n, html] of [["cash.html", cash], ["reports.html", rep]]) [...html.matchAll(/<script(?![^>]*src)[^>]*>([\s\S]*?)<\/script>/g)].forEach((m) => { try { new vm.Script(m[1]); t(n + " script parses", true); } catch (e) { t(n + " script parses", false, e.message); } });
  t("Cash drawer: manager-only expenses card, add and delete wired", /Expenses outside the drawer/.test(cash) && /if\(mgr\) h \+= (billsHtml\(\) \+ )?expensesHtml/.test(cash) && /doExpense/.test(cash) && /data-xdel/.test(cash));
  t("Reports: 'Paid outside drawer' card and the CSV link", /Paid outside drawer/.test(rep) && /data-k="expenses"/.test(rep));
} catch (e) { t("test ran without crashing", false, e.stack); }
console.log(fails ? "\n" + fails + " check(s) FAILED" : "\nAll checks passed");
process.exit(fails ? 1 : 0);
