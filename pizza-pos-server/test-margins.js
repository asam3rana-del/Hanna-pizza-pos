// Step 144: self-test of the menu price check (Stock > Margins) on a throw-away copy of the code with its own empty database.
// Run:  node test-margins.js      -> PASS/FAIL lines; exit code 1 if anything fails.
const fs = require("fs"), os = require("os"), path = require("path");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-margins-"));
for (const f of fs.readdirSync(__dirname)) if (f.endsWith(".js") && !f.startsWith("test-")) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
const realLog = console.log; console.log = () => {};
let db, mount;
try { db = require(path.join(tmp, "db.js")); mount = require(path.join(tmp, "stock.js")); } finally { console.log = realLog; }
try {
  class HttpError extends Error { constructor(s, m) { super(m); this.status = s; } }
  const settings = {}, h = {};
  const app = { get: (p, ...a) => { h["GET " + p] = a[a.length - 1]; }, post: (p, ...a) => { h["POST " + p] = a[a.length - 1]; }, put: (p, ...a) => { h["PUT " + p] = a[a.length - 1]; }, delete() {}, patch() {} };
  mount(app, { auth: { HttpError, audit() {}, getSetting: (k, d) => settings[k] ?? d, setSetting: (k, v) => { settings[k] = v; } }, R: () => (q, s, n) => n && n(), broadcast() {}, today: () => "2026-10-09", nowIso: () => "2026-10-09T10:00:00Z" });
  const call = (key, req = {}) => { let out, code = 200; h[key]({ params: {}, query: {}, body: {}, user: { name: "T", role: "manager" }, ...req }, { json: (x) => { out = x; }, status(c) { code = c; return this; } }); return { out, code }; };
  db.prepare("DELETE FROM menu_items").run();
  const ing = (n, c) => Number(db.prepare("INSERT INTO ingredients (name, unit, qty, min_qty, cost) VALUES (?, 'g', 1000, 0, ?)").run(n, c).lastInsertRowid);
  const cheese = ing("Cheese", 1), aata = ing("Aata", 0.5), nocost = ing("Spice", 0);
  const item = (n, active = 1) => Number(db.prepare("INSERT INTO menu_items (name, category, active) VALUES (?, 'Pizza', ?)").run(n, active).lastInsertRowid);
  const price = (i, s, p) => db.prepare("INSERT INTO menu_prices (item_id, size, price) VALUES (?, ?, ?)").run(i, s, p);
  const rl = (i, s, g, q) => db.prepare("INSERT INTO recipe_lines (item_id, size, ingredient_id, qty) VALUES (?, ?, ?, ?)").run(i, s, g, q);
  const faj = item("Fajita"), tikka = item("Tikka"), hid = item("Hidden", 0), plain = item("NoRecipe");
  price(faj, "Large", 1000); rl(faj, "Large", cheese, 200); rl(faj, "Large", aata, 300);   // cost 350 -> margin 65%
  price(faj, "Small", 400); rl(faj, "Small", cheese, 200);                                // cost 200 -> margin 50% (= target, ok)
  price(tikka, "Large", 700); rl(tikka, "Large", cheese, 300); rl(tikka, "Large", aata, 400); rl(tikka, "Large", nocost, 5);   // cost 500 -> 28.6%
  price(hid, "Large", 100); rl(hid, "Large", cheese, 90); price(plain, "Large", 100);

  let r = call("GET /api/stock/margins").out;
  t("only active items with a recipe are listed (3 pieces)", r.items.length === 3 && r.target === 50, r.items.map((x) => x.item + x.size));
  const x = (n, s) => r.items.find((i) => i.item === n && i.size === s);
  t("Fajita Large: cost 350, profit 650, margin 65%, not low", x("Fajita", "Large").cost === 350 && x("Fajita", "Large").profit === 650 && x("Fajita", "Large").margin === 65 && !x("Fajita", "Large").low, x("Fajita", "Large"));
  t("margin exactly at target is not flagged", x("Fajita", "Small").margin === 50 && !x("Fajita", "Small").low);
  t("Tikka Large: margin 28.6%, low, suggested price = 500 / 0.5 = Rs 1000", x("Tikka", "Large").margin === 28.6 && x("Tikka", "Large").low && x("Tikka", "Large").suggested === 1000, x("Tikka", "Large"));
  t("ingredient without cost is counted", x("Tikka", "Large").missingCost === 1);
  t("low pieces first, lowCount 1", r.items[0].item === "Tikka" && r.lowCount === 1, r.items.map((i) => i.item));

  // cost moved since last sale: Fajita Large was sold when it cost 280 -> now 350 = +25%
  db.prepare("INSERT INTO orders (order_no, order_date, status, subtotal, total, created_at, updated_at) VALUES (1,'2026-10-08','completed',0,0,'x','x')").run();
  db.prepare("INSERT INTO order_items (order_id, item_name, size, qty, unit_price, line_total, cost_each) VALUES (1,'Fajita','Large',1,1000,1000,280)").run();
  r = call("GET /api/stock/margins").out;
  t("cost change since last sale shown (280 -> 350 = +25%)", x("Fajita", "Large") && r.items.find((i) => i.item === "Fajita" && i.size === "Large").costChangePct === 25, r.items);

  // cheese gets dearer: Fajita Small turns low
  db.prepare("UPDATE ingredients SET cost = 1.5 WHERE id = ?").run(cheese);
  r = call("GET /api/stock/margins").out;
  const fs2 = r.items.find((i) => i.item === "Fajita" && i.size === "Small");
  t("cheese dearer (1 -> 1.5): Fajita Small cost 300, margin 25%, low, suggested 600", fs2.cost === 300 && fs2.margin === 25 && fs2.low && fs2.suggested === 600, fs2);

  // target
  r = call("PUT /api/stock/margins/target", { body: { pct: 30 } });
  t("target 30%: saved, Fajita Small (25%) still low, Tikka (28.6% after cheese 1.5: cost 650 -> 7%) low", r.out.target === 30 && settings.targetMarginPct === "30" && r.out.lowCount >= 2, r.out);
  t("target outside 1-90 is refused and nothing saved", call("PUT /api/stock/margins/target", { body: { pct: 95 } }).code === 400 && call("PUT /api/stock/margins/target", { body: { pct: "x" } }).code === 400 && settings.targetMarginPct === "30");
} catch (e) { t("test crashed", false, String((e && e.stack) || e)); }
finally { try { db.close && db.close(); } catch {} fs.rmSync(tmp, { recursive: true, force: true }); }
console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
process.exit(fails ? 1 : 0);
