// Step 246: self-test of the Z report / X report (on the REAL server.js, throw-away copy, empty database, a fake printer on this PC).
// Run:  node test-zreport.js      -> PASS/FAIL lines; exit code 1 if anything fails.
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
(async () => {
  let kit, srv;
  try {
    kit = require("./testkit-server");
    const { call, login, tmp } = kit;
    const db = require(require("path").join(tmp, "db.js"));
    const printer = require(require("path").join(tmp, "printer.js"));
    const mgr = await login("Owner", "135790"), cas = await login("Sara", "2468", "cashier"), bil = await login("Bilal", "3344", "rider");
    // a fake receipt printer
    let got = Buffer.alloc(0);
    srv = require("net").createServer((s) => s.on("data", (d) => { got = Buffer.concat([got, d]); }));
    await new Promise((r) => srv.listen(0, "127.0.0.1", r));
    printer.save({ receipt: { ip: "127.0.0.1", port: srv.address().port }, shopName: "Roma Pizza", autoKitchen: false });

    t("before opening: X report says the drawer was not opened", (await call("GET", "/api/cash/zreport", null, mgr)).body.drawer === null);
    await call("POST", "/api/cash/open", { opening_cash: 1000 }, cas);
    const order = async (body) => (await call("POST", "/api/orders", { type: "takeaway", items: [{ name: "Fajita", size: "Large", qty: 1 }], ...body }, cas)).body;
    const pay = (o, amount, method) => call("POST", `/api/orders/${o.id}/pay`, { amount, method }, cas);
    const a = await order({}), b = await order({ discount: 100 }), c = await order({}), d = await order({}), e = await order({});
    await pay(a, a.total, "cash"); await pay(b, b.total, "card"); await pay(c, c.total, "cash");
    await call("PATCH", `/api/orders/${d.id}/status`, { status: "cancelled", reason: "Customer left" }, cas);   // e stays unpaid
    await call("POST", "/api/cash/move", { kind: "out", amount: 300, reason: "gas cylinder", category: "Gas" }, cas);
    await call("POST", "/api/cash/move", { kind: "in", amount: 200, reason: "change from bank" }, cas);
    await call("POST", `/api/orders/${c.id}/refund`, { amount: 500, method: "cash", reason: "Cold pizza", manager_pin: "135790" }, cas);
    // a delivery the rider has not handed in yet
    const me = (await call("GET", "/api/rider/me", null, bil)).body;
    const dl = (await call("POST", "/api/orders", { type: "delivery", phone: "03001234567", address: "House 5", items: [{ name: "Fries", size: "Regular", qty: 1 }] }, cas)).body;
    await call("PATCH", `/api/orders/${dl.id}/status`, { status: "ready" }, mgr);
    await call("PATCH", `/api/orders/${dl.id}/delivery`, { action: "assign", rider_id: me.rider.id }, cas);
    await call("POST", `/api/rider/orders/${dl.id}`, { action: "out" }, bil);
    await call("POST", `/api/rider/orders/${dl.id}`, { action: "delivered" }, bil);
    const P = a.total;   // Fajita Large price

    t("cashier can NOT see the report before closing (blind count stays blind)", (await call("GET", "/api/cash/zreport", null, cas)).code === 403);
    let x = (await call("GET", "/api/cash/zreport", null, mgr)).body;
    t("manager's X report during the day", x.kind === "X" && x.zNo === null && x.drawer.counted === null);
    const refundOk = x.sales.refunds.amount === 500;
    const expected = 1000 + 2 * P - 300 + 200 - (refundOk ? 500 : 0);
    t("X: expected cash = opening + cash sales + in - out - cash refunds", x.drawer.expected === expected, { got: x.drawer.expected, want: expected, refunds: x.sales.refunds });
    t("refund in the report (manager PIN approved)", refundOk, x.sales.refunds);

    let r = await call("POST", "/api/cash/close", { counted_cash: expected - 50, force: true }, cas);
    t("cashier closes the day 50 short", r.code === 200 && r.body.difference === -50, r.body);
    const z = (await call("GET", "/api/cash/zreport", null, cas)).body;
    t("after closing the cashier gets today's Z report; it is Z #1", z.kind === "Z" && z.zNo === 1);
    t("sales: 5 live orders (one cancelled not counted), discount 100 on 1 order, delivery counted", z.sales.orders === 5 && z.sales.discount === 100 && z.sales.discountOrders === 1 && z.sales.cancelled.orders === 1, z.sales);
    t("sales total = 4 pizzas - 100 + fries", z.sales.sales === 4 * P - 100 + dl.total);
    t("not paid yet: the open pizza + the rider's order", z.sales.unpaidOrders.length === 2 && z.sales.unpaid === P + dl.total, z.sales.unpaidOrders);
    t("money by method: cash (minus the cash refund) and card", z.byMethod.find((m) => m.method === "cash").amount === 2 * P - 500 && z.byMethod.find((m) => m.method === "card").amount === P - 100, z.byMethod);
    t("drawer: counted, SHORT 50, closed by Sara, the gas cash-out with its category", z.drawer.counted === expected - 50 && z.drawer.difference === -50 && z.drawer.closedBy === "Sara" && z.drawer.moves.some((m) => m.kind === "out" && m.category === "Gas" && m.amount === 300));
    t("rider's cash NOT handed in is listed", z.riders.notHandedIn.length === 1 && z.riders.notHandedIn[0].rider === "Bilal" && z.riders.notHandedIn[0].due === dl.total, z.riders);
    t("items list, by type, by staff", z.items.some((i) => i.name === "Fajita" && i.qty === 4) && z.byType.some((t2) => t2.type === "delivery") && z.byStaff[0].staff === "Sara");
    t("cashier can not see other days; bad date refused", (await call("GET", "/api/cash/zreport?date=2026-01-01", null, cas)).code === 403 && (await call("GET", "/api/cash/zreport?date=2026-13-40", null, mgr)).code === 400);

    r = await call("POST", "/api/cash/zreport/print", {}, cas);
    await new Promise((res) => setTimeout(res, 300));
    const txt = got.toString("latin1");
    t("printed on the bill printer: Z REPORT, shop name, Z #1, SHORT Rs 50, rider not handed in, signature line", r.code === 200 && /Z REPORT/.test(txt) && /Roma Pizza/.test(txt) && /Z #1/.test(txt) && /SHORT\s+Rs 50/.test(txt) && /Bilal NOT handed in/.test(txt) && /Signature/.test(txt), { code: r.code, body: r.body, txt: txt.slice(0, 200) });
    t("every printed line fits the paper width (42)", txt.replace(/[\x00-\x1f]{1,4}/g, "\n").split("\n").every((l) => l.length <= 42 + 4));
    t("print is in the activity log", !!db.prepare("SELECT 1 FROM audit_log WHERE action = 'cash.zprint'").get());
    printer.save({ receipt: { ip: "127.0.0.1", port: 1 } });
    r = await call("POST", "/api/cash/zreport/print", {}, cas);
    t("printer off: clear error, nothing breaks", r.code === 400 && /printer/i.test(r.body.error), r.body);
    t("waiter / rider can not get the report", (await call("GET", "/api/cash/zreport", null, bil)).code === 403);
  } catch (e) { t("test ran without crashing", false, String(e && e.stack || e)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  try { srv && srv.close(); require("fs").rmSync(kit.tmp, { recursive: true, force: true }); } catch {}
  process.exit(fails ? 1 : 0);
})();
