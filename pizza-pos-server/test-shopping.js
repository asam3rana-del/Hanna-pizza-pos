// Step 146: self-test of the Stock > Buy list on a throw-away copy of the code with its own empty database.
// Run:  node test-shopping.js      -> PASS/FAIL lines; exit code 1 if anything fails.
const fs = require("fs"), os = require("os"), path = require("path");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-shop-"));
for (const f of fs.readdirSync(__dirname)) if (f.endsWith(".js") && !f.startsWith("test-")) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
const realLog = console.log; console.log = () => {};
let db, mount;
try { db = require(path.join(tmp, "db.js")); mount = require(path.join(tmp, "stock.js")); } finally { console.log = realLog; }
try {
  class HttpError extends Error { constructor(s, m) { super(m); this.status = s; } }
  const h = {};
  const app = { get: (p, ...a) => { h["GET " + p] = a[a.length - 1]; }, post() {}, put() {}, delete() {}, patch() {} };
  mount(app, { auth: { HttpError, audit() {}, getSetting: (k, d) => d, setSetting() {} }, R: () => (q, s, n) => n && n(), broadcast() {}, today: () => "2026-10-09", nowIso: () => "2026-10-09T10:00:00Z" });
  const call = (query, role = "manager") => { let out, code = 200; h["GET /api/stock/shopping"]({ query, user: { name: "T", role } }, { json: (x) => { out = x; }, status(c) { code = c; return this; } }); return { out, code }; };
  const ing = (n, u, q, min, cost) => Number(db.prepare("INSERT INTO ingredients (name, unit, qty, min_qty, cost) VALUES (?,?,?,?,?)").run(n, u, q, min, cost).lastInsertRowid);
  const sale = (id, date, q) => db.prepare("INSERT INTO stock_moves (ingredient_id, at, date, delta, kind) VALUES (?,?,?,?, 'sale')").run(id, date + "T10:00:00Z", date, -q);
  const cheese = ing("Cheese", "g", 1500, 0, 1), aata = ing("Aata", "g", 20000, 0, 0.1), cola = ing("Cola", "pcs", 0, 6, 60), salt = ing("Salt", "kg", 5, 0, 50), oil = ing("Oil", "L", 8, 2, 400);
  // Cheese: 1000 g a day for the last 4 days (history is 4 days old -> span 4 days)
  for (const d of ["2026-10-05", "2026-10-06", "2026-10-07", "2026-10-08"]) { sale(cheese, d, 1000); sale(aata, d, 500); }
  sale(cheese, "2026-10-09", 99999);   // today is not counted (day not finished)
  db.prepare("INSERT INTO stock_moves (ingredient_id, at, date, delta, kind, supplier, paid) VALUES (?, 'x', '2026-10-01', 5000, 'purchase', 'Ali Dairy', 5000)").run(cheese);

  let r = call({ days: "3" });
  const by = (n) => r.out.items.find((i) => i.name === n);
  t("history is 4 days -> based on 4 days", r.out.basedOnDays === 4 && r.out.days === 3, r.out);
  t("Cheese: 1000 g/day, 1500 g left = 1.5 days, buy 3 days = 3000 - 1500 = 1500 g", by("Cheese").perDay === 1000 && by("Cheese").daysLeft === 1.5 && by("Cheese").buy === 1500 && by("Cheese").status === "soon", by("Cheese"));
  t("manager sees supplier and estimated cost (1500 g x Rs 1 = 1500)", by("Cheese").supplier === "Ali Dairy" && by("Cheese").estCost === 1500, by("Cheese"));
  t("Aata is fine (20000 g covers 3 days of 500) and is not listed", !by("Aata"));
  t("Cola empty with alert 6: listed as out, buy at least twice the alert (12)", by("Cola") && by("Cola").status === "out" && by("Cola").buy === 12, by("Cola"));
  t("Salt and Oil (no use, above alert) are not listed", !by("Salt") && !by("Oil"));
  t("sorted by days left, empty/unknown first", r.out.items[0].name === "Cola" && r.out.items[1].name === "Cheese", r.out.items.map((i) => i.name));
  t("estimated total = 1500 + 12 x 60 = 2220", r.out.estTotal === 2220, r.out.estTotal);
  r = call({ days: "7" });
  t("7 days: cheese needs 7000 - 1500 = 5500 g", by("Cheese").buy === 5500, by("Cheese"));
  r = call({ days: "abc" });
  t("bad days falls back to 3", r.out.days === 3);
  r = call({ days: "500" });
  t("days capped at 30", r.out.days === 30);
  r = call({ days: "3" }, "cashier");
  t("cashier: list without cost, supplier or total", r.code === 200 && by("Cheese").estCost === undefined && by("Cheese").supplier === undefined && r.out.estTotal === undefined, by("Cheese"));
  db.prepare("UPDATE ingredients SET qty = 20 WHERE id = ?").run(oil);
  r = call({ days: "3" });
  t("oil at 20 L (alert 2) not listed; hidden ingredients never listed", !by("Oil"));
  db.prepare("UPDATE ingredients SET active = 0 WHERE id = ?").run(cola);
  r = call({ days: "3" });
  t("hidden ingredient not listed", !by("Cola"));
} catch (e) { t("test crashed", false, String((e && e.stack) || e)); }
finally { try { db.close && db.close(); } catch {} fs.rmSync(tmp, { recursive: true, force: true }); }
console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
process.exit(fails ? 1 : 0);
