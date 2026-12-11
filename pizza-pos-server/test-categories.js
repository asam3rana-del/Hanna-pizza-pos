// Step 156: self-test of expense categories (Cash drawer cash out -> Reports bottom line -> CSV) on a throw-away copy with its own empty database.
// Run:  node test-categories.js      -> PASS/FAIL lines; exit code 1 if anything fails.
const fs = require("fs"), os = require("os"), path = require("path");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-cat-"));
for (const f of fs.readdirSync(__dirname)) if (f.endsWith(".js") && !f.startsWith("test-")) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
const realLog = console.log; console.log = () => {};
let db, mount;
try { db = require(path.join(tmp, "db.js")); mount = require(path.join(tmp, "reports.js")); } finally { console.log = realLog; }
try {
  class HttpError extends Error { constructor(s, m) { super(m); this.status = s; } }
  const h = {};
  const app = { get: (p, ...a) => { h["GET " + p] = a[a.length - 1]; }, post: (p, ...a) => { h["POST " + p] = a[a.length - 1]; }, put() {}, delete() {}, patch() {} };
  mount(app, { auth: { HttpError, audit() {} }, R: () => (q, s, n) => n && n(), businessDate: () => "2026-10-09", HttpError });
  const call = (key, req = {}) => { let out, code = 200; h[key]({ params: {}, query: {}, body: {}, user: { name: "T", role: "manager" }, ...req }, { json: (x) => { out = x; }, status(c) { code = c; return this; } }); return { out, code }; };
  const move = (body) => call("POST /api/cash/move", { body });

  call("POST /api/cash/open", { body: { opening_cash: 1000 } });
  let r = move({ kind: "out", amount: 500, reason: "gas cylinder" });
  t("cash out without a category is refused and nothing saved", r.code === 400 && db.prepare("SELECT COUNT(*) n FROM cash_moves").get().n === 0, r);
  r = move({ kind: "out", amount: 500, reason: "gas cylinder", category: "Nonsense" });
  t("a category not in the list is refused", r.code === 400);
  r = move({ kind: "out", amount: 500, reason: "gas cylinder", category: "gas" });
  t("capital letters of the category do not matter; saved as Gas", r.code === 201 && db.prepare("SELECT category FROM cash_moves").get().category === "Gas", r);
  move({ kind: "out", amount: 300, reason: "rider petrol", category: "Fuel" });
  move({ kind: "out", amount: 200, reason: "more gas", category: "Gas" });
  r = move({ kind: "in", amount: 100, reason: "change from bank", category: "Rent" });
  t("cash in needs no category and keeps none", r.code === 201 && db.prepare("SELECT category FROM cash_moves WHERE kind = 'in'").get().category === null, r);
  db.prepare("INSERT INTO cash_moves (date, at, kind, amount, reason, staff) VALUES ('2026-10-09', '2026-10-09T09:00:00Z', 'out', 50, 'old one', 'T')").run();   // written before Step 156

  const today = call("GET /api/cash/today").out;
  t("cash screen gets the category list and each move's category", today.categories.includes("Gas") && today.categories.includes("Other") && today.moves.some((m) => m.category === "Fuel"), today.categories);

  const s = call("GET /api/reports/summary", { query: { from: "2026-10-09", to: "2026-10-09" } }).out;
  const bc = s.cashMoves.byCategory;
  t("by category: Gas 700 (2 times) first, then Fuel 300, old rows under No category last", bc.length === 3 && bc[0].category === "Gas" && bc[0].amount === 700 && bc[0].count === 2 && bc[1].category === "Fuel" && bc[2].category === "No category" && bc[2].amount === 50, bc);
  t("percent of all expenses (700 of 1050 = 66.7%)", bc[0].pct === 66.7, bc[0]);
  t("cash in is not counted as an expense", s.cashMoves.out === 1050 && s.cashMoves.in === 100, s.cashMoves);
  t("bottom line carries the same categories", s.bottomLine && s.bottomLine.expenses === 1050 && s.bottomLine.byCategory.length === 3, s.bottomLine);

  const ex = require(path.join(tmp, "exports.js")), src = fs.readFileSync(path.join(tmp, "exports.js"), "utf8");
  t("CSV 'Cash in/out' has a Category column", /"Staff", "Category"\]/.test(src) && /r\.category \|\| "No category"/.test(src));

  // purchases paid from the drawer are tagged Ingredients (stock.js)
  const stockSrc = fs.readFileSync(path.join(tmp, "stock.js"), "utf8");
  t("stock purchases / supplier payments from the drawer are written as Ingredients", /INSERT INTO cash_moves \(date, at, kind, amount, reason, staff, category\)[^)]*'Ingredients'/.test(stockSrc));

  const cash = fs.readFileSync(path.join(__dirname, "public", "cash.html"), "utf8"), rep = fs.readFileSync(path.join(__dirname, "public", "reports.html"), "utf8");
  const vm = require("vm");
  for (const [n, html] of [["cash.html", cash], ["reports.html", rep]]) [...html.matchAll(/<script(?![^>]*src)[^>]*>([\s\S]*?)<\/script>/g)].forEach((m) => { try { new vm.Script(m[1]); t(n + " script parses", true); } catch (e) { t(n + " script parses", false, e.message); } });
  t("cash screen sends the category and shows it only for cash out", /category: \$\("cat"\)\.value/.test(cash) && /catBox/.test(cash));
  t("Reports shows 'Expenses by category' under the bottom line", /Expenses by category/.test(rep) && /byCategory/.test(rep));
} catch (e) { t("test ran without crashing", false, e.stack); }
console.log(fails ? "\n" + fails + " check(s) FAILED" : "\nAll checks passed");
process.exit(fails ? 1 : 0);
