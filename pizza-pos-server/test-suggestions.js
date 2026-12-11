// Step 153: self-test of the Reports suggestions (/api/reports/suggestions) on a throw-away copy of the code with its own empty database.
// Run:  node test-suggestions.js      -> PASS/FAIL lines; exit code 1 if anything fails.
process.env.TZ = "UTC";
const fs = require("fs"), os = require("os"), path = require("path");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-sug-"));
for (const f of fs.readdirSync(__dirname)) if (f.endsWith(".js") && !f.startsWith("test-")) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
const realLog = console.log; console.log = () => {};
let db, mount;
try { db = require(path.join(tmp, "db.js")); mount = require(path.join(tmp, "stock.js")); } finally { console.log = realLog; }
try {
  class HttpError extends Error { constructor(s, m) { super(m); this.status = s; } }
  const h = {};
  const app = { get: (p, ...a) => { h["GET " + p] = a[a.length - 1]; }, post() {}, put() {}, delete() {}, patch() {} };
  mount(app, { auth: { HttpError, audit() {}, getSetting: (k, d) => d, setSetting() {} }, R: () => (q, s, n) => n && n(), broadcast() {}, today: () => "2026-10-09", nowIso: () => "2026-10-09T10:00:00Z" });
  const get = () => { let out, code = 200; h["GET /api/reports/suggestions"]({ params: {}, query: {}, body: {}, user: { name: "M", role: "manager" } }, { json: (x) => { out = x; }, status(c) { code = c; return this; } }); return { out, code }; };
  const has = (re) => get().out.suggestions.some((s) => re.test(s.text));

  // 1. empty shop: no orders at all -> says so, never crashes
  let r = get();
  t("empty shop: answers 200 with a note that there are no orders yet", r.code === 200 && r.out.suggestions.some((s) => /koi order nahi/.test(s.text)), r.out);
  t("empty shop: the all-good line comes first", r.out.suggestions[0].level === "ok", r.out);

  // 2. stock
  const mk = (n, q, min, cost) => Number(db.prepare("INSERT INTO ingredients (name, unit, qty, min_qty, cost) VALUES (?, 'g', ?, ?, ?)").run(n, q, min, cost).lastInsertRowid);
  const cheese = mk("Cheese", 0, 500, 1), aata = mk("Aata", 100, 500, 0.1), salt = mk("Salt", 9000, 100, 0.01);
  r = get();
  t("stock: out and low ingredients named, bad level, link to the stock page", r.out.suggestions[0].level === "bad" && /Khatam: Cheese/.test(r.out.suggestions[0].text) && /Kam: Aata/.test(r.out.suggestions[0].text) && !/Salt/.test(r.out.suggestions[0].text) && r.out.suggestions[0].link === "/stock.html", r.out.suggestions[0]);
  t("stock: the 'nothing wrong' line is gone", !r.out.suggestions.some((s) => s.level === "ok"));
  db.prepare("UPDATE ingredients SET qty = 9000").run();
  t("stock fixed: the stock suggestion disappears", !has(/Khatam|Kam:/));

  // 3. supplier udhaar
  db.prepare("INSERT INTO stock_moves (ingredient_id, at, date, delta, kind, staff, paid, supplier, cash_paid) VALUES (?, '2026-10-08T10:00:00Z', '2026-10-08', 10, 'purchase', 'M', 9000, 'Ali Dairy', 4000)").run(cheese);
  t("supplier owed: total and name shown", has(/Suppliers ka baqi Rs 5,000: Ali Dairy Rs 5,000/));

  // 4. margins: item with recipe, price 100, cost 80 -> margin 20% < 50% target
  const item = Number(db.prepare("INSERT INTO menu_items (name, category, active) VALUES ('Fajita', 'Pizza', 1)").run().lastInsertRowid);
  db.prepare("INSERT INTO menu_prices (item_id, size, price) VALUES (?, 'Regular', 100)").run(item);
  db.prepare("INSERT INTO recipe_lines (item_id, size, ingredient_id, qty) VALUES (?, 'Regular', ?, 80)").run(item, salt);
  db.prepare("UPDATE ingredients SET cost = 1 WHERE id = ?").run(salt);
  r = get();
  t("margin: item below target named with the suggested price (80 / (1-0.5) -> Rs 160)", r.out.suggestions.some((s) => s.level === "bad" && /Fajita Regular \(20%\)/.test(s.text) && /Rs 160/.test(s.text)), r.out.suggestions);
  db.prepare("UPDATE ingredients SET cost = 0.2 WHERE id = ?").run(salt);
  t("margin fixed: that suggestion disappears", !has(/munafa target/));

  // 5. unpaid orders of earlier days, drawer left open
  const order = (date, hour, total, paid, status = "completed", no = 1) => Number(db.prepare("INSERT INTO orders (order_no, order_date, type, status, subtotal, discount, total, paid, created_at, updated_at) VALUES (?, ?, 'dine-in', ?, ?, 0, ?, ?, ?, ?)").run(no, date, status, total, total, paid, `${date}T${String(hour).padStart(2, "0")}:10:00Z`, `${date}T${String(hour).padStart(2, "0")}:10:00Z`).lastInsertRowid);
  const line = (oid, name, qty) => db.prepare("INSERT INTO order_items (order_id, item_name, size, qty, unit_price, line_total) VALUES (?, ?, 'Regular', ?, 100, ?)").run(oid, name, qty, qty * 100);
  order("2026-10-05", 20, 500, 200);
  order("2026-10-09", 20, 700, 0, "new");   // today: not counted as old
  t("unpaid: only earlier days counted (1 order, Rs 300)", has(/1 purane order ke Rs 300/), get().out.suggestions);
  db.prepare("INSERT INTO cash_days (date, opening_cash, opened_by, opened_at, closed) VALUES ('2026-10-07', 100, 'M', 'x', 0)").run();
  t("drawer: an earlier day left open is named", has(/2026-10-07 ka cash drawer band nahi hua/));
  db.prepare("UPDATE cash_days SET closed = 1").run();
  t("drawer closed: suggestion disappears", !has(/cash drawer band nahi/));

  // 6. sales trend: previous 7 days (Sep 25 - Oct 1) 10 x 1000, last 7 days (Oct 2 - Oct 8) 10 x 500 -> -50%
  let no = 10;
  for (let i = 0; i < 10; i++) order("2026-09-28", 20, 1000, 1000, "completed", no++);
  for (let i = 0; i < 10; i++) order("2026-10-03", 20, 500, 500, "completed", no++);
  t("sales trend: a drop is reported with both amounts (10 x 500 + the old Rs 500 order = 5,500 against 10,000 = 45%)", has(/bikri 45% kam \(Rs 5,500 vs Rs 10,000\)/), get().out.suggestions.map((s) => s.text));
  db.prepare("UPDATE orders SET total = 2000, paid = 2000 WHERE order_date = '2026-10-03'").run();
  t("sales trend: a big rise is reported as good news (ok level)", get().out.suggestions.some((s) => s.level === "ok" && /barhi/.test(s.text)));

  // 7. 14-day window: best seller, items nobody orders, busiest hour (needs enough orders)
  db.prepare("UPDATE menu_items SET active = 0 WHERE name != 'Fajita'").run();   // the sample menu of a new database is not part of this test
  db.prepare("INSERT INTO menu_items (name, category, active) VALUES ('Lasagna', 'Pizza', 1)").run();
  for (const row of db.prepare("SELECT id FROM orders WHERE order_date = '2026-10-03'").all()) line(row.id, "Fajita", 2);
  for (let i = 0; i < 12; i++) order("2026-10-04", 13, 400, 400, "completed", no++);   // 12 more orders at 1 pm
  r = get();
  t("best seller named with its quantity", r.out.suggestions.some((s) => s.level === "info" && /Sab se zyada bikne wali: Fajita \(20 piece/.test(s.text)), r.out.suggestions.map((s) => s.text));
  t("an item that nobody ordered in 14 days is named; one that sold is not", has(/ek bhi nahi bike: Lasagna\./), r.out.suggestions.map((s) => s.text));
  t("busiest hour is the one with the most orders (8 pm: 20 + 10 + 1 + 1 orders)", has(/rush 8 pm/), r.out.suggestions.map((s) => s.text));

  // 8. cancel rate
  for (let i = 0; i < 12; i++) order("2026-10-06", 15, 300, 0, "cancelled", no++);
  t("many cancels: reported with the percentage", has(/12 order cancel hue/), get().out.suggestions.map((s) => s.text));

  // 9. ordering and the cap
  r = get();
  const rank = { bad: 0, warn: 1, info: 2, ok: 3 };
  t("suggestions are sorted bad, warn, info, ok and never more than 8", r.out.suggestions.length <= 8 && r.out.suggestions.every((s, i, a) => i === 0 || rank[a[i - 1].level] <= rank[s.level]), r.out.suggestions.map((s) => s.level));
} catch (e) { t("test crashed", false, String((e && e.stack) || e)); }
finally { try { db.close && db.close(); } catch {} fs.rmSync(tmp, { recursive: true, force: true }); }
console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
process.exit(fails ? 1 : 0);
