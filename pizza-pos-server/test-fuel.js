// Step 249: self-test of the rider's petrol allowance (REAL server.js, throw-away copy, empty database).
// Rule: Rs 50 a delivery, DHA Rs 80, Rs 100 a working day, failed trips count.
//   Bilal: 3 delivered (one in DHA) + 1 failed = 50 + 50 + 80 + 50 + 100 = 330.   Kamran: 1 delivered = 50 + 100 = 150.
// Run:  node test-fuel.js      -> PASS/FAIL lines; exit code 1 if anything fails.
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
(async () => {
  let kit;
  try {
    kit = require("./testkit-server");
    const { call, login, tmp } = kit;
    const db = require(require("path").join(tmp, "db.js"));
    const mgr = await login("Owner", "135790"), cas = await login("Sara", "2468", "cashier"), bil = await login("Bilal", "3344", "rider"), kam = await login("Kamran", "5566", "rider");
    db.prepare("INSERT INTO settings (key, value) VALUES ('deliveryZones', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify([{ name: "DHA", fee: 150 }, { name: "Town", fee: 100 }]));
    const B = (await call("GET", "/api/rider/me", null, bil)).body.rider.id, K = (await call("GET", "/api/rider/me", null, kam)).body.rider.id;

    t("only the manager sets the rule; bad numbers refused", (await call("PUT", "/api/fuel/rule", { perDelivery: 50 }, cas)).code === 403 && (await call("PUT", "/api/fuel/rule", { perDelivery: -5 }, mgr)).code === 400);
    let r = await call("PUT", "/api/fuel/rule", { perDelivery: 50, daily: 100, countFailed: true, zones: { DHA: 80, Town: "" } }, mgr);
    t("rule saved: 50 / delivery, DHA 80, 100 / day, failed trips count (empty area amount = normal rate)", r.code === 200 && r.body.zones.DHA === 80 && !("Town" in r.body.zones));

    const deliver = async (riderTok, riderId, zone, fail) => {
      const o = (await call("POST", "/api/orders", { type: "delivery", phone: "03001234567", address: "House 5", delivery_zone: zone || "", items: [{ name: "Fries", size: "Regular", qty: 1 }] }, cas)).body;
      await call("PATCH", `/api/orders/${o.id}/status`, { status: "ready" }, mgr);
      await call("PATCH", `/api/orders/${o.id}/delivery`, { action: "assign", rider_id: riderId }, cas);
      await call("POST", `/api/rider/orders/${o.id}`, { action: "out" }, riderTok);
      await call("POST", `/api/rider/orders/${o.id}`, fail ? { action: "failed", note: "not home" } : { action: "delivered" }, riderTok);
      return o;
    };
    await deliver(bil, B); await deliver(bil, B); await deliver(bil, B, "DHA"); await deliver(bil, B, null, true); await deliver(kam, K);
    let f = (await call("GET", "/api/fuel", null, cas)).body;
    const fb = f.riders.find((x) => x.rider === "Bilal"), fk = f.riders.find((x) => x.rider === "Kamran");
    t("Bilal: 3 delivered + 1 failed = 4 trips, Rs 330", fb.delivered === 3 && fb.failed === 1 && fb.trips === 4 && fb.due === 330, fb);
    t("Kamran: 1 trip, Rs 150; day total 480", fk.due === 150 && f.due === 480, { fk, due: f.due });
    t("rider sees his own petrol on his screen", (await call("GET", "/api/rider/me", null, bil)).body.fuel.due === 330);

    t("paying from the drawer needs an open day", (await call("POST", "/api/fuel/pay", { rider_id: B }, cas)).code === 400);
    await call("POST", "/api/cash/open", { opening_cash: 5000 }, cas);
    t("a different amount needs a reason", (await call("POST", "/api/fuel/pay", { rider_id: B, amount: 300 }, cas)).code === 400);
    t("cashier can not pay from outside the drawer", (await call("POST", "/api/fuel/pay", { rider_id: B, from_drawer: false, method: "bank" }, cas)).code === 403);
    r = await call("POST", "/api/fuel/pay", { rider_id: B }, cas);
    t("cashier pays Bilal Rs 330 from the drawer = Cash out 'Fuel'", r.code === 201 && r.body.amount === 330 && db.prepare("SELECT category, amount FROM cash_moves WHERE kind = 'out'").get().category === "Fuel");
    t("paying him again today asks first (409)", (await call("POST", "/api/fuel/pay", { rider_id: B, amount: 50, note: "extra trip" }, cas)).code === 409);
    t("rider's screen: paid, nothing left", (await call("GET", "/api/rider/me", null, bil)).body.fuel.left === 0);
    await deliver(bil, B);
    t("one more delivery after paying: Rs 50 left", (await call("GET", "/api/rider/me", null, bil)).body.fuel.left === 50);
    r = await call("POST", "/api/fuel/pay", { rider_id: B, again: true }, cas);
    t("pay the rest with 'again'", r.code === 201 && r.body.amount === 50);
    r = await call("POST", "/api/fuel/pay", { rider_id: K, from_drawer: false, method: "easypaisa" }, mgr);
    t("manager pays Kamran by Easypaisa = an expense 'Fuel'", r.code === 201 && db.prepare("SELECT category, method FROM expenses").get().method === "easypaisa");

    // drawer expected includes the petrol cash out
    const x = (await call("GET", "/api/cash/zreport", null, mgr)).body;
    t("X/Z report: petrol section and the drawer's cash out", x.fuel && x.fuel.paid === 530 && x.fuel.left === 0 && x.drawer.cashOut === 380, { fuel: x.fuel, out: x.drawer.cashOut });
    t("undo is manager only; undo removes the cash out", (await call("DELETE", "/api/fuel/pay/1", null, cas)).code === 403 && (await call("DELETE", "/api/fuel/pay/1", null, mgr)).code === 200 && db.prepare("SELECT COALESCE(SUM(amount),0) v FROM cash_moves WHERE category = 'Fuel'").get().v === 50);
    t("cashier can not look at other days", (await call("GET", "/api/fuel?date=2026-01-01", null, cas)).code === 403);
    await call("PUT", "/api/fuel/rule", { countFailed: false, daily: 0 }, mgr);
    f = (await call("GET", "/api/fuel", null, mgr)).body;
    t("rule change: failed trip no longer counts, no daily amount (Bilal 4 delivered: 50+50+80+50 = 230)", f.riders.find((y) => y.rider === "Bilal").due === 230, f.riders);
  } catch (e) { t("test ran without crashing", false, String(e && e.stack || e)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  try { require("fs").rmSync(kit.tmp, { recursive: true, force: true }); } catch {}
  process.exit(fails ? 1 : 0);
})();
