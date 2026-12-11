// Step 148: self-test of the supplier ledger (part payment, owed, paying back) on a throw-away copy of the code with its own empty database.
// Run:  node test-suppliers.js      -> PASS/FAIL lines; exit code 1 if anything fails.
const fs = require("fs"), os = require("os"), path = require("path");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-sup-"));
for (const f of fs.readdirSync(__dirname)) if (f.endsWith(".js") && !f.startsWith("test-")) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
const realLog = console.log; console.log = () => {};
let db, mount;
try { db = require(path.join(tmp, "db.js")); mount = require(path.join(tmp, "stock.js")); } finally { console.log = realLog; }
try {
  class HttpError extends Error { constructor(s, m) { super(m); this.status = s; } }
  const h = {};
  const app = { get: (p, ...a) => { h["GET " + p] = a[a.length - 1]; }, post: (p, ...a) => { h["POST " + p] = a[a.length - 1]; }, put() {}, delete() {}, patch() {} };
  mount(app, { auth: { HttpError, audit() {}, getSetting: (k, d) => d, setSetting() {} }, R: () => (q, s, n) => n && n(), broadcast() {}, today: () => "2026-10-09", nowIso: () => "2026-10-09T10:00:00Z" });
  const call = (key, req = {}) => { let out, code = 200, hdr; h[key]({ params: {}, query: {}, body: {}, user: { name: "T", role: "manager" }, ...req }, { json: (x) => { out = x; }, status(c) { code = c; return this; }, set(x) { hdr = x; return this; }, send(x) { out = x; } }); return { out, code, hdr }; };
  const mk = (n, q, c) => Number(db.prepare("INSERT INTO ingredients (name, unit, qty, min_qty, cost) VALUES (?, 'kg', ?, 0, ?)").run(n, q, c).lastInsertRowid);
  const buy = (id, body, role = "manager") => call("POST /api/stock/:id/move", { params: { id }, body: { kind: "purchase", ...body }, user: { name: "T", role } });
  const led = () => call("GET /api/stock/suppliers/ledger").out;
  const cheese = mk("Cheese", 0, 0), aata = mk("Aata", 0, 0);

  buy(cheese, { qty: 10, paid: 9000, supplier: "Ali Dairy", cash_paid: 4000 });
  let l = led(), a = l.suppliers.find((s) => s.supplier === "Ali Dairy");
  t("part payment: bought 9000, paid 4000, owed 5000", a.bought === 9000 && a.paid === 4000 && a.owed === 5000 && l.totalOwed === 5000, l);
  buy(aata, { qty: 20, paid: 3000, supplier: "ali dairy" });
  l = led(); a = l.suppliers.find((s) => s.supplier.toLowerCase() === "ali dairy");
  t("fully paid purchase adds to bought and paid, not to owed; capital letters of the name do not matter", l.suppliers.length === 1 && a.bought === 12000 && a.paid === 7000 && a.owed === 5000, l);
  buy(aata, { qty: 5, paid: 800, supplier: "Ali Dairy", cash_paid: 800 });
  t("paid now equal to the price = paid in full (no debt)", led().totalOwed === 5000);

  let r = buy(cheese, { qty: 1, paid: 900, cash_paid: 100 });
  t("part payment without a supplier name is refused and nothing saved", r.code === 400 && db.prepare("SELECT qty FROM ingredients WHERE id = ?").get(cheese).qty === 10, [r.code, r.out]);
  r = buy(cheese, { qty: 1, paid: 900, cash_paid: 1000, supplier: "X" });
  t("paid now more than the price is refused", r.code === 400);
  r = buy(cheese, { qty: 1, cash_paid: 100, supplier: "X" });
  t("paid now without a total price is refused", r.code === 400);
  r = call("POST /api/stock/:id/move", { params: { id: cheese }, body: { kind: "waste", qty: 1, note: "spill", cash_paid: 5 } });
  t("paid now on waste is refused", r.code === 400);

  r = call("POST /api/stock/suppliers/pay", { body: { supplier: "ali dairy", amount: 2000, note: "cash" } });
  t("paying 2000: owed 3000, payment listed", r.code === 200 && r.out.suppliers[0].owed === 3000 && r.out.suppliers[0].payments.length === 1 && r.out.suppliers[0].payments[0].amount === 2000, r.out);
  r = call("POST /api/stock/suppliers/pay", { body: { supplier: "Ali Dairy", amount: 3500 } });
  t("paying more than owed is refused", r.code === 400 && led().totalOwed === 3000, [r.code, r.out]);
  r = call("POST /api/stock/suppliers/pay", { body: { supplier: "Nobody", amount: 10 } });
  t("unknown supplier 404", r.code === 404);
  r = call("POST /api/stock/suppliers/pay", { body: { supplier: "Ali Dairy", amount: 0 } });
  t("zero or text amount refused", r.code === 400 && call("POST /api/stock/suppliers/pay", { body: { supplier: "Ali Dairy", amount: "x" } }).code === 400);
  call("POST /api/stock/suppliers/pay", { body: { supplier: "Ali Dairy", amount: 3000 } });
  a = led().suppliers[0];
  t("paid in full: owed 0, account clear", a.owed === 0 && led().totalOwed === 0, a);

  // another supplier, owed, listed first; undo of the purchase removes its debt
  buy(aata, { qty: 5, paid: 1000, supplier: "Bilal Traders", cash_paid: 0 });
  l = led();
  t("owing supplier is listed before a clear one", l.suppliers[0].supplier === "Bilal Traders" && l.suppliers[0].owed === 1000, l.suppliers.map((s) => s.supplier));
  const mv = db.prepare("SELECT id FROM stock_moves WHERE supplier = 'Bilal Traders'").get().id;
  r = call("POST /api/stock/moves/:moveId/undo", { params: { moveId: mv } });
  t("undoing that Received removes the debt", r.code === 200 && led().totalOwed === 0 && !led().suppliers.find((s) => s.supplier === "Bilal Traders"), led());

  // Step 149: money from the cash drawer
  const dc = () => db.prepare("SELECT COUNT(*) n, COALESCE(SUM(amount),0) s FROM cash_moves WHERE kind = 'out'").get();
  r = buy(cheese, { qty: 1, paid: 500, from_drawer: true, supplier: "Ali Dairy" });
  t("from drawer while the day is not open is refused, nothing saved", r.code === 400 && /not open/.test(r.out.error) && dc().n === 0 && db.prepare("SELECT qty FROM ingredients WHERE id = ?").get(cheese).qty === 10, [r.code, r.out, dc()]);
  db.prepare("INSERT INTO cash_days (date, opening_cash, opened_by, opened_at) VALUES ('2026-10-09', 1000, 'T', 'x')").run();
  r = buy(cheese, { qty: 1, paid: 500, from_drawer: true, supplier: "Ali Dairy" });
  t("from drawer: Cash out 500 written with the reason", r.code === 200 && dc().n === 1 && dc().s === 500 && /Stock: Cheese \(Ali Dairy\)/.test(db.prepare("SELECT reason FROM cash_moves").get().reason), [r.code, dc()]);
  r = buy(cheese, { qty: 1, paid: 900, cash_paid: 300, from_drawer: true, supplier: "Ali Dairy" });
  t("part payment from drawer: only the part handed over now (300) comes out", r.code === 200 && dc().n === 2 && dc().s === 800, dc());
  r = buy(cheese, { qty: 1, from_drawer: true });
  t("from drawer without a price is refused", r.code === 400 && dc().n === 2);
  const lastBuy = db.prepare("SELECT id FROM stock_moves WHERE kind = 'purchase' ORDER BY id DESC LIMIT 1").get().id;
  r = call("POST /api/stock/moves/:moveId/undo", { params: { moveId: lastBuy } });
  t("undo removes that Cash out too (open day)", r.code === 200 && r.out.drawerRemoved === true && dc().n === 1 && dc().s === 500, [r.out, dc()]);
  buy(aata, { qty: 5, paid: 1000, supplier: "Ali Dairy", cash_paid: 0 });   // 1000 owed again
  r = call("POST /api/stock/suppliers/pay", { body: { supplier: "Ali Dairy", amount: 100, from_drawer: true } });
  t("paying a supplier from the drawer writes Cash out 'Supplier: Ali Dairy'", r.code === 200 && dc().n === 2 && dc().s === 600 && db.prepare("SELECT reason FROM cash_moves ORDER BY id DESC LIMIT 1").get().reason === "Supplier: Ali Dairy", [r.code, dc()]);
  db.prepare("UPDATE cash_days SET closed = 1 WHERE date = '2026-10-09'").run();
  r = call("POST /api/stock/suppliers/pay", { body: { supplier: "Ali Dairy", amount: 50, from_drawer: true } });
  t("closed day: from drawer refused, payment not saved", r.code === 400 && /closed/.test(r.out.error) && dc().n === 2, [r.code, r.out]);
  r = call("POST /api/stock/suppliers/pay", { body: { supplier: "Ali Dairy", amount: 50 } });
  t("without the drawer a payment still works on a closed day", r.code === 200);
  const bb = db.prepare("SELECT id FROM stock_moves WHERE drawer_id IS NOT NULL ORDER BY id DESC LIMIT 1").get().id;
  r = call("POST /api/stock/moves/:moveId/undo", { params: { moveId: bb } });
  t("undo after the day closed keeps the Cash out and says so", r.code === 200 && r.out.drawerKept === true && dc().n === 2, [r.out, dc()]);

  // Step 150: statement of one supplier
  const wipe = () => { db.prepare("DELETE FROM stock_moves").run(); db.prepare("DELETE FROM supplier_payments").run(); db.prepare("DELETE FROM cash_moves").run(); };
  wipe();
  let seq = 0; const nowStub = () => "2026-10-0" + (1 + Math.floor(seq / 10)) + "T10:00:0" + (seq++ % 10) + "Z";
  const ins = (id, delta, paid, cash, sup, date) => db.prepare("INSERT INTO stock_moves (ingredient_id, at, date, delta, kind, staff, paid, supplier, cash_paid) VALUES (?, ?, ?, ?, 'purchase', 'T', ?, ?, ?)").run(id, nowStub(), date, delta, paid, sup, cash);
  ins(cheese, 10, 9000, 4000, "Ali Dairy", "2026-10-01");
  db.prepare("INSERT INTO supplier_payments (supplier, amount, date, at, staff, note) VALUES ('Ali Dairy', 2000, '2026-10-03', ?, 'T', 'cash')").run(nowStub());
  ins(aata, 20, 3000, null, "ali dairy", "2026-10-04");
  ins(aata, 5, 700, 0, "Ali Dairy", "2026-10-05");
  ins(aata, 5, null, null, "Ali Dairy", "2026-10-05");   // no price written: not in the statement (same as the ledger)
  ins(aata, 5, 100, 100, "Other Shop", "2026-10-05");
  const st = (q) => call("GET /api/stock/suppliers/statement", { query: q });
  r = st({ supplier: "ALI dairy" });
  t("statement: only that supplier, name matched without capitals, no-price purchase left out", r.code === 200 && r.out.lines.length === 4 && r.out.supplier === "Ali Dairy", r.out);
  t("statement: lines are in time order with the running balance (5000, 3000, 3000, 3700)", r.out.lines.map((l) => l.balance).join() === "5000,3000,3000,3700", r.out.lines);
  t("statement: purchase shows item and quantity, payment shows its note", /Cheese 10 kg/.test(r.out.lines[0].what) && r.out.lines[1].kind === "payment" && /cash/.test(r.out.lines[1].what), r.out.lines);
  t("statement: last balance equals owed in the ledger, totals match", r.out.lines[3].balance === r.out.owed && r.out.owed === led().suppliers.find((s) => s.supplier === "Ali Dairy").owed && r.out.bought === 12700 && r.out.paid === 9000, r.out);
  r = st({ supplier: "Nobody" });
  t("statement: unknown supplier 404; empty name 404", r.code === 404 && st({}).code === 404);
  r = st({ supplier: "ali dairy", format: "csv" });
  const rows = String(r.out).replace(/^\uFEFF/, "").trim().split("\r\n");
  t("statement CSV: header, 4 lines and a Total row (BOM for Excel)", r.code === 200 && String(r.out).charCodeAt(0) === 0xFEFF && rows.length === 6 && /^Date,Supplier,What/.test(rows[0]) && /^Total,Ali Dairy,,12700,9000,3700,/.test(rows[5]), rows);
  t("statement CSV: sent as an Excel-friendly file", /text\/csv/.test(r.hdr["Content-Type"]) && /attachment; filename="pizza-supplier_Ali-Dairy_2026-10-09\.csv"/.test(r.hdr["Content-Disposition"]), r.hdr);

  // Step 151: undo a wrong supplier payment
  db.prepare("UPDATE cash_days SET closed = 0 WHERE date = '2026-10-09'").run();
  const owedAli = () => led().suppliers.find((x) => x.supplier === "Ali Dairy").owed;
  const pay = (amount, from_drawer) => call("POST /api/stock/suppliers/pay", { body: { supplier: "Ali Dairy", amount, from_drawer } });
  const undoPay = (id) => call("POST /api/stock/suppliers/payments/:id/undo", { params: { id } });
  t("undo setup: Ali Dairy owes 3700 and the drawer has no Cash out", owedAli() === 3700 && dc().n === 0, [owedAli(), dc()]);
  pay(500, true);
  const pl = st({ supplier: "Ali Dairy" }).out.lines.filter((l) => l.kind === "payment");
  t("payment from the drawer: owed 3200, Cash out 500, payment line in the statement has an id", owedAli() === 3200 && dc().s === 500 && pl.length === 2 && pl.every((l) => Number.isInteger(l.id)), [owedAli(), dc(), pl]);
  r = undoPay(pl[pl.length - 1].id);
  t("undo of a drawer payment: owed back to 3700, Cash out gone, answer says so and holds the new ledger", r.code === 200 && r.out.drawerRemoved === true && r.out.drawerKept === false && dc().n === 0 && owedAli() === 3700 && r.out.totalOwed === led().totalOwed, [r.out, dc()]);
  r = undoPay(pl[pl.length - 1].id);
  t("undoing the same payment twice: 404 and nothing changes", r.code === 404 && owedAli() === 3700);
  t("undo of an unknown payment: 404", undoPay(99999).code === 404);
  pay(300, false);
  const p2 = st({ supplier: "Ali Dairy" }).out.lines.filter((l) => l.kind === "payment").pop();
  r = undoPay(p2.id);
  t("undo of a payment that did not use the drawer: owed back, no drawer change, drawer untouched", r.code === 200 && !r.out.drawerRemoved && !r.out.drawerKept && owedAli() === 3700 && dc().n === 0, r.out);
  pay(200, true);
  const p3 = st({ supplier: "Ali Dairy" }).out.lines.filter((l) => l.kind === "payment").pop();
  db.prepare("UPDATE cash_days SET closed = 1 WHERE date = '2026-10-09'").run();
  r = undoPay(p3.id);
  t("undo after the day closed: owed back, Cash out stays and the answer says so", r.code === 200 && r.out.drawerKept === true && dc().n === 1 && owedAli() === 3700, [r.out, dc()]);
  t("older payments are not touched by an undo (the first 2000 payment is still there)", st({ supplier: "Ali Dairy" }).out.lines.filter((l) => l.kind === "payment").length === 1);

  const cl = call("GET /api/stock/moves", { query: {}, user: { name: "C", role: "cashier" } }).out;
  t("cashier history shows no paid / cash_paid", cl.every((m) => m.paid === undefined && m.cash_paid === undefined));
} catch (e) { t("test crashed", false, String((e && e.stack) || e)); }
finally { try { db.close && db.close(); } catch {} fs.rmSync(tmp, { recursive: true, force: true }); }
console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
process.exit(fails ? 1 : 0);
