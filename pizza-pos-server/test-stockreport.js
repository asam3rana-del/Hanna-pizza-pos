// Step 142: self-test of the Reports "Stock used" and "Per piece" numbers on a throw-away copy of the server code with its own empty
// database in a temp folder (your real pizza.db is never opened or changed).
// Run:  node test-stockreport.js      -> PASS/FAIL lines; exit code 1 if anything fails.
const fs = require("fs"), os = require("os"), path = require("path");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-stockreport-"));
for (const f of fs.readdirSync(__dirname)) if (f.endsWith(".js") && !f.startsWith("test-")) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
const realLog = console.log; console.log = () => {};          // db.js prints a line when it falls back to node:sqlite
let db, mount;
try { db = require(path.join(tmp, "db.js")); mount = require(path.join(tmp, "reports.js")); }
finally { console.log = realLog; }

try {
  const D = "2026-10-09", now = D + "T12:00:00.000Z";
  const ing = (name, unit, qty, min, cost) => db.prepare("INSERT INTO ingredients (name, unit, qty, min_qty, cost) VALUES (?,?,?,?,?)").run(name, unit, qty, min, cost);
  ing("Cheese", "g", 800, 1000, 1.2); ing("Aata", "g", 20000, 0, 0.1); ing("Cola", "pcs", 10, 0, 0);
  const id = (n) => db.prepare("SELECT id FROM ingredients WHERE name = ?").get(n).id;
  const item = (name) => Number(db.prepare("INSERT INTO menu_items (name, category) VALUES (?, 'Pizza')").run(name).lastInsertRowid);
  const faj = item("Fajita"), cola = item("Cola");
  const rl = (it, size, ingName, q) => db.prepare("INSERT INTO recipe_lines (item_id, size, ingredient_id, qty) VALUES (?,?,?,?)").run(it, size, id(ingName), q);
  rl(faj, "Large", "Cheese", 200); rl(faj, "Large", "Aata", 300); rl(faj, "Small", "Cheese", 100); rl(faj, "Small", "Aata", 150); rl(cola, "Regular", "Cola", 1);
  let no = 0;
  const order = (status, lines, usage) => {
    const oid = Number(db.prepare("INSERT INTO orders (order_no, order_date, status, subtotal, total, created_at, updated_at) VALUES (?,?,?,?,?,?,?)").run(++no, D, status, 0, 0, now, now).lastInsertRowid);
    for (const [n, size, qty, price, each] of lines) db.prepare("INSERT INTO order_items (order_id, item_name, size, qty, unit_price, line_total, cost_each) VALUES (?,?,?,?,?,?,?)").run(oid, n, size, qty, price, price * qty, each);
    for (const [n, q, cost] of usage) db.prepare("INSERT INTO order_usage (order_id, ingredient_id, qty, cost) VALUES (?,?,?,?)").run(oid, id(n), q, cost);
  };
  order("completed", [["Fajita", "Large", 2, 1400, 270], ["Fajita", "Small", 1, 700, 135]], [["Cheese", 500, 600], ["Aata", 750, 75]]);
  order("completed", [["Cola", "Regular", 1, 100, null]], [["Cola", 1, null]]);
  order("cancelled", [["Fajita", "Large", 5, 1400, 270]], [["Cheese", 1000, 1200], ["Aata", 1500, 150]]);

  let out = null, code = 200;
  const handlers = {};
  const app = { get: (p, ...h) => { handlers[p] = h[h.length - 1]; }, post() {}, put() {}, patch() {}, delete() {} };
  class HttpError extends Error { constructor(s, m) { super(m); this.status = s; } }
  mount(app, { auth: { HttpError, audit() {} }, R: () => (q, s, n) => n && n(), businessDate: () => D, HttpError });
  handlers["/api/reports/summary"]({ query: { from: D, to: D }, user: { name: "T", role: "manager" } }, { json: (x) => { out = x; }, status(c) { code = c; return this; } });
  t("summary answers", out && code === 200, code);

  const su = out && out.stockUsed;
  t("stock used: every ingredient the sales used (also the one with no cost)", su && su.items.map((i) => i.name).join() === "Cheese,Aata,Cola", su && su.items);
  const ch = su && su.items[0];
  t("stock used: Cheese 500 g used (cancelled order's 1000 g not counted), cost 600", ch && ch.used === 500 && ch.cost === 600 && ch.unit === "g", ch);
  t("stock used: left in the shop now and low-stock flag", ch && ch.left === 800 && ch.low === true && su.items[1].left === 20000 && su.items[1].low === false, su && su.items);
  t("stock used: ingredient without a cost still shows its quantity (cost 0)", su && su.items[2].used === 1 && su.items[2].cost === 0, su && su.items[2]);
  t("stock used: total cost 675", su && su.cost === 675, su && su.cost);

  const pp = out && out.itemProfit && out.itemProfit.perPiece;
  const large = pp && pp.find((p) => p.name === "Fajita" && p.size === "Large"), small = pp && pp.find((p) => p.name === "Fajita" && p.size === "Small");
  t("per piece: Large sold 2 at 1400, cost 270 each, profit 1130 each, total 2260", large && large.qty === 2 && large.price === 1400 && large.costEach === 270 && large.profitEach === 1130 && large.profit === 2260, large);
  t("per piece: margin per size (1130 / 1400 = 80.7%)", large && large.margin === 80.7, large);
  t("per piece: Small kept apart from Large (1 sold, 135 cost, 565 profit)", small && small.qty === 1 && small.costEach === 135 && small.profitEach === 565, small);
  t("per piece: cancelled order's 5 Large not counted", large && large.qty === 2, large);
  t("per piece: best total profit first", pp && pp[0].profit >= pp[pp.length - 1].profit, pp && pp.map((p) => p.profit));
  t("old Profit by item still there and equal to the per piece sum", out.itemProfit.items.length === 2 && Math.abs(out.itemProfit.profit - pp.reduce((a, p) => a + p.profit, 0)) < 0.01, out.itemProfit);

  out = null; handlers["/api/reports/summary"]({ query: { from: "2026-01-01", to: "2026-01-01" }, user: {} }, { json: (x) => { out = x; }, status(c) { code = c; return this; } });
  t("empty day: no stock used, no per piece rows, no crash", out && out.stockUsed === null && (!out.itemProfit || out.itemProfit.perPiece.length === 0), out && { s: out.stockUsed, p: out.itemProfit });
} catch (e) { t("report code runs", false, e.stack); }
try { db.close && db.close(); } catch (e) {}
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
console.log(fails ? "\n" + fails + " check(s) FAILED" : "\nAll checks passed");
process.exit(fails ? 1 : 0);
