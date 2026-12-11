// Step 143: self-test of the AVERAGE COST of stock (cheap stock yesterday, dearer stock today) on a throw-away copy of the server code
// with its own empty database in a temp folder (your real pizza.db is never opened or changed).
// Run:  node test-avgcost.js      -> PASS/FAIL lines; exit code 1 if anything fails.
const fs = require("fs"), os = require("os"), path = require("path");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-avgcost-"));
for (const f of fs.readdirSync(__dirname)) if (f.endsWith(".js") && !f.startsWith("test-")) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
const realLog = console.log; console.log = () => {};
let db, mount;
try { db = require(path.join(tmp, "db.js")); mount = require(path.join(tmp, "stock.js")); }
finally { console.log = realLog; }

try {
  let D = "2026-10-08";
  class HttpError extends Error { constructor(s, m) { super(m); this.status = s; } }
  const h = {};
  const app = { get: (p, ...a) => { h["GET " + p] = a[a.length - 1]; }, post: (p, ...a) => { h["POST " + p] = a[a.length - 1]; }, put: (p, ...a) => { h["PUT " + p] = a[a.length - 1]; }, delete() {}, patch() {} };
  const stock = mount(app, { auth: { HttpError, audit() {}, getSetting: (k, d) => d }, R: () => (q, s, n) => n && n(), broadcast() {}, today: () => D, nowIso: () => D + "T10:00:00.000Z" });
  const call = (key, req) => { let out, code = 200; h[key]({ params: {}, query: {}, body: {}, user: { name: "T", role: "manager" }, ...req }, { json: (x) => { out = x; }, status(c) { code = c; return this; } }); return { out, code }; };
  const move = (id, body, role = "manager") => call("POST /api/stock/:id/move", { params: { id }, body, user: { name: "T", role } });
  const cost = (id) => db.prepare("SELECT cost FROM ingredients WHERE id = ?").get(id).cost;
  const qty = (id) => db.prepare("SELECT qty FROM ingredients WHERE id = ?").get(id).qty;

  const mk = (name, q, c) => Number(db.prepare("INSERT INTO ingredients (name, unit, qty, min_qty, cost) VALUES (?, 'kg', ?, 0, ?)").run(name, q, c).lastInsertRowid);
  const cheese = mk("Cheese", 0, 0);

  // day 1: 10 kg at Rs 900 (nothing on the shelf, no cost yet) -> cost = 900
  let r = move(cheese, { kind: "purchase", qty: 10, paid: 9000 });
  t("first purchase sets the cost to its price (900)", cost(cheese) === 900 && r.out.costChange.to === 900, [cost(cheese), r.out]);

  // sell 4 kg during the day, 6 kg left; an order uses stock at 900 (order_usage frozen by stock.sync is tested elsewhere)
  db.prepare("UPDATE ingredients SET qty = 6 WHERE id = ?").run(cheese);

  // day 2: price went up, 10 kg at Rs 1200. Average: (6*900 + 10*1200) / 16 = 1087.5
  D = "2026-10-09";
  r = move(cheese, { kind: "purchase", qty: 10, paid: 12000, supplier: "Ali Dairy" });
  t("dearer purchase is mixed with cheaper stock on the shelf: (6x900 + 10x1200) / 16 = 1087.5", cost(cheese) === 1087.5 && qty(cheese) === 16, [cost(cheese), qty(cheese)]);
  t("manager is told cost went 900 -> 1087.5, bought at 1200", r.out.costChange && r.out.costChange.from === 900 && r.out.costChange.to === 1087.5 && r.out.costChange.unitPrice === 1200, r.out);

  // old orders keep their own cost: an order line frozen at 900 stays (order_usage is never touched by a purchase)
  db.prepare("INSERT INTO orders (order_no, order_date, status, subtotal, total, created_at, updated_at) VALUES (1,'2026-10-08','completed',0,0,'x','x')").run();
  db.prepare("INSERT INTO order_usage (order_id, ingredient_id, qty, cost) VALUES (1, ?, 4, 3600)").run(cheese);
  move(cheese, { kind: "purchase", qty: 4, paid: 4000 });
  t("an earlier order's frozen cost (3600) is not changed by a later purchase", db.prepare("SELECT cost FROM order_usage WHERE order_id = 1").get().cost === 3600);

  // cheaper purchase lowers the average
  const dal = mk("Dal", 10, 200);
  move(dal, { kind: "purchase", qty: 10, paid: 1000 });   // 10 @ 200 + 10 @ 100 -> 150
  t("cheaper purchase lowers the average (10x200 + 10x100) / 20 = 150", cost(dal) === 150, cost(dal));

  // cashier writes a price: cost is averaged too, but cashier never sees cost
  const oil = mk("Oil", 5, 400);
  r = move(oil, { kind: "purchase", qty: 5, paid: 2500 }, "cashier");
  t("cashier's purchase with a price also averages (5x400 + 5x500) / 10 = 450", cost(oil) === 450, cost(oil));
  t("cashier's answer carries no cost", r.out.cost === undefined && r.out.costChange === undefined, r.out);
  // cashier cannot use 'set cost exactly'
  r = move(oil, { kind: "purchase", qty: 1, paid: 100, update_cost: true }, "cashier");
  t("cashier still cannot force the cost (403, nothing saved)", r.code === 403 && cost(oil) === 450 && qty(oil) === 10, [r.code, cost(oil), qty(oil)]);

  // no price written / free stock: cost untouched
  move(oil, { kind: "purchase", qty: 2 });
  move(oil, { kind: "purchase", qty: 2, paid: 0 });
  t("purchase without a price, or free stock, leaves the cost alone", cost(oil) === 450 && qty(oil) === 14, [cost(oil), qty(oil)]);

  // negative / empty shelf: new price alone
  const sug = mk("Sugar", -3, 100);
  move(sug, { kind: "purchase", qty: 10, paid: 1500 });
  t("shelf empty or below zero: cost = newest price (150), minus stock is not averaged", cost(sug) === 150, cost(sug));

  // manager 'set exactly' ignores the old stock
  const salt = mk("Salt", 10, 100);
  move(salt, { kind: "purchase", qty: 10, paid: 2000, update_cost: true, confirm_price: true });
  t("manager 'set cost exactly to this price' ignores old stock (200)", cost(salt) === 200, cost(salt));

  // waste / count do not change the cost
  move(salt, { kind: "waste", qty: 1, note: "spoiled" }); move(salt, { kind: "count", qty: 5 });
  t("waste and count leave the cost alone", cost(salt) === 200 && qty(salt) === 5, [cost(salt), qty(salt)]);

  // Step 145: a price far from the usual one needs a confirmation (typo guard)
  const tea = mk("Tea", 5, 100);
  r = move(tea, { kind: "purchase", qty: 5, paid: 5000 });   // Rs 1000 per kg instead of 100: a zero too many
  t("price 10x the usual is refused with code 'price' and nothing saved", r.code === 409 && r.out.code === "price" && cost(tea) === 100 && qty(tea) === 5 && /900% higher/.test(r.out.error), r);
  r = move(tea, { kind: "purchase", qty: 5, paid: 200 });    // Rs 40: less than half
  t("less than half the usual is refused too", r.code === 409 && r.out.code === "price" && qty(tea) === 5, r);
  r = move(tea, { kind: "purchase", qty: 5, paid: 700 });    // Rs 140: +40%, normal market move
  t("a 40% move is accepted without asking", r.code === 200 && qty(tea) === 10 && cost(tea) === 120, [r.code, cost(tea)]);
  r = move(tea, { kind: "purchase", qty: 5, paid: 5000, confirm_price: true });
  t("same price with confirm_price saved: (10x120 + 5x1000) / 15 = 413.3333", r.code === 200 && qty(tea) === 15 && cost(tea) === 413.3333, [r.code, cost(tea)]);
  r = move(tea, { kind: "purchase", qty: 1 });
  t("no price written: never asked", r.code === 200);

  // Step 147: undo the newest Received
  const gh = mk("Ghee", 10, 500);
  r = move(gh, { kind: "purchase", qty: 10, paid: 6000 });                    // avg (10x500 + 10x600) / 20 = 550
  const mv = db.prepare("SELECT id FROM stock_moves WHERE ingredient_id = ? ORDER BY id DESC LIMIT 1").get(gh).id;
  const listM = call("GET /api/stock/moves", { query: { ingredient: String(gh) } }).out;
  t("history marks only the newest purchase as undoable (manager)", cost(gh) === 550 && listM[0].undoable === true, listM[0]);
  const undo = (id, role = "manager") => call("POST /api/stock/moves/:moveId/undo", { params: { moveId: id }, user: { name: "T", role } });
  t("cashier history has no undo flag or cost info", call("GET /api/stock/moves", { query: { ingredient: String(gh) }, user: { name: "C", role: "cashier" } }).out[0].undoable === undefined);
  r = undo(mv);
  t("undo takes the quantity off and restores the cost (10, 500)", r.code === 200 && r.out.costRestored === true && qty(gh) === 10 && cost(gh) === 500 && !db.prepare("SELECT 1 FROM stock_moves WHERE id = ?").get(mv), [r.code, qty(gh), cost(gh)]);
  r = move(gh, { kind: "purchase", qty: 10, paid: 6000 }); const mv2 = db.prepare("SELECT id FROM stock_moves WHERE ingredient_id = ? ORDER BY id DESC LIMIT 1").get(gh).id;
  move(gh, { kind: "waste", qty: 1, note: "spilled" });
  r = undo(mv2);
  t("cannot undo once something else happened after it (409, nothing changed)", r.code === 409 && qty(gh) === 19 && cost(gh) === 550, [r.code, qty(gh), cost(gh)]);
  r = undo(db.prepare("SELECT id FROM stock_moves WHERE ingredient_id = ? AND kind = 'waste'").get(gh).id);
  t("a waste entry cannot be undone this way (404)", r.code === 404);
  db.prepare("DELETE FROM stock_moves WHERE ingredient_id = ? AND kind = 'waste'").run(gh); db.prepare("UPDATE ingredients SET qty = 20 WHERE id = ?").run(gh);
  db.prepare("UPDATE ingredients SET cost = 700 WHERE id = ?").run(gh);   // manager edited the cost by hand after the purchase
  r = undo(mv2);
  t("undo keeps a cost the manager changed by hand since (700), still takes the quantity off", r.code === 200 && r.out.costRestored === false && cost(gh) === 700 && qty(gh) === 10, [r.code, cost(gh), qty(gh)]);

  // small unit costs keep their decimals (g at 0.8667)
  const flour = mk("Flour", 1000, 0.8);
  move(flour, { kind: "purchase", qty: 500, paid: 500 });   // (1000*0.8 + 500*1) / 1500 = 0.8667
  t("cost per gram keeps 4 decimals (0.8667)", cost(flour) === 0.8667, cost(flour));

  // manager list: last price and change vs previous purchase
  const list = call("GET /api/stock", { user: { name: "T", role: "manager" } }).out;
  const ch = list.find((x) => x.name === "Cheese");
  t("manager list: avg cost, last price 1000 (4000/4), change vs the purchase before (1200 -> 1000 = -16.7%)", ch.cost === cost(cheese) && ch.lastPrice === 1000 && ch.priceChangePct === -16.7, ch);
  const cl = call("GET /api/stock", { user: { name: "C", role: "cashier" } }).out.find((x) => x.name === "Cheese");
  t("cashier list: no cost, no price info", cl.cost === undefined && cl.lastPrice === undefined && cl.priceChangePct === undefined, cl);

  // price history
  const ph = call("GET /api/stock/:id/prices", { params: { id: cheese } }).out;
  t("price history: newest first, price per unit, change % and avg cost after", ph.purchases.length === 3 && ph.purchases[0].price === 1000 && ph.purchases[1].price === 1200 && ph.purchases[1].changePct === 33.3 && ph.purchases[1].costAfter === 1087.5 && ph.purchases[2].changePct === null && ph.purchases[1].supplier === "Ali Dairy", ph);
  t("price history of unknown ingredient is 404", call("GET /api/stock/:id/prices", { params: { id: 9999 } }).code === 404);

  // editing an ingredient does not round the average away
  const e = call("PUT /api/stock/:id", { params: { id: flour }, body: { name: "Flour", unit: "kg", min_qty: 0, cost: 0.8667, active: true } });
  t("editing an ingredient keeps 4-decimal cost", e.code === 200 && cost(flour) === 0.8667, [e.code, cost(flour)]);
} catch (e) { t("test crashed", false, String(e && e.stack || e)); }
finally { try { db.close && db.close(); } catch {} fs.rmSync(tmp, { recursive: true, force: true }); }
console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
process.exit(fails ? 1 : 0);
