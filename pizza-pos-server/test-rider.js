// Step 243: self-test of the rider (delivery boy) login (on the REAL server.js, throw-away copy, empty database).
// Run:  node test-rider.js      -> PASS/FAIL lines; exit code 1 if anything fails.
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
(async () => {
  let kit;
  try {
    kit = require("./testkit-server");
    const { call, login, tmp } = kit;
    const db = require(require("path").join(tmp, "db.js"));
    const mgr = await login("Owner", "1357"), cas = await login("Sara", "2468", "cashier");
    await call("POST", "/api/riders", { name: "Bilal", phone: "0300" }, mgr);   // an older rider without a login
    const bil = await login("Bilal", "3344", "rider"), kam = await login("Kamran", "5566", "rider");
    t("manager can make rider logins", !!(bil && kam));
    const me = (tok) => call("GET", "/api/rider/me", null, tok);
    let r = await me(bil);
    t("rider screen: Bilal is tied to the existing rider Bilal (no second Bilal made)", r.code === 200 && r.body.rider.name === "Bilal" && db.prepare("SELECT COUNT(*) n FROM riders WHERE name = 'Bilal'").get().n === 1, r.body);
    r = await me(kam);
    t("Kamran had no rider record: one is made for his login", r.code === 200 && r.body.rider.name === "Kamran" && r.body.orders.length === 0);
    const bilId = db.prepare("SELECT id FROM riders WHERE name = 'Bilal'").get().id, kamId = db.prepare("SELECT id FROM riders WHERE name = 'Kamran'").get().id;
    t("cashier sees both riders in the list", (await call("GET", "/api/riders", null, cas)).body.length === 2);

    // the wall
    t("rider can NOT read the order list, one order, the menu, reports, or change an order's status", (await call("GET", "/api/orders", null, bil)).code === 403 && (await call("GET", "/api/orders/1", null, bil)).code === 403 &&
      (await call("GET", "/api/menu", null, bil)).code === 403 && (await call("GET", "/api/reports/summary", null, bil)).code === 403 && (await call("PATCH", "/api/orders/1/status", { status: "completed" }, bil)).code === 403);
    t("rider can NOT place an order or use the delivery board", (await call("POST", "/api/orders", { type: "takeaway", items: [{ name: "Fries", qty: 1 }] }, bil)).code === 403 && (await call("GET", "/api/delivery/orders", null, bil)).code === 403);
    t("rider can still read who he is and log out", (await call("GET", "/api/auth/me", null, bil)).code === 200);
    t("the rider screen is only for rider logins (cashier gets 403)", (await me(cas)).code === 403);

    // two delivery orders
    const mk = async () => (await call("POST", "/api/orders", { type: "delivery", phone: "03001234567", address: "House 5, Street 2", customer_name: "Ahmad", items: [{ name: "Fries", size: "Regular", qty: 2 }] }, cas)).body;
    const o1 = await mk(), o2 = await mk(), o3 = await mk();
    const ready = (o) => call("PATCH", `/api/orders/${o.id}/status`, { status: "ready" }, mgr);
    await ready(o1); await ready(o2);
    await call("PATCH", `/api/orders/${o1.id}/delivery`, { action: "assign", rider_id: bilId }, cas);
    await call("PATCH", `/api/orders/${o2.id}/delivery`, { action: "assign", rider_id: kamId }, cas);
    await call("PATCH", `/api/orders/${o3.id}/delivery`, { action: "assign", rider_id: bilId }, cas);
    r = await me(bil);
    const mine = r.body.orders;
    t("Bilal sees only his 2 orders, with address, phone, items and money to collect", mine.length === 2 && mine.every((o) => o.address === "House 5, Street 2" && o.phone === "03001234567" && o.items.length === 1 && o.due === o1.total) && !mine.some((o) => o.id === o2.id), mine);
    t("order shows whether the kitchen is done", mine.find((o) => o.id === o1.id).ready === true && mine.find((o) => o.id === o3.id).ready === false);
    const act = (tok, o, action, note) => call("POST", `/api/rider/orders/${o.id}`, { action, note }, tok);
    t("Bilal can not touch Kamran's order (404)", (await act(bil, o2, "out")).code === 404);
    t("can not pick up before the kitchen is done", (await act(bil, o3, "out")).code === 400);
    t("can not say delivered before picking up", (await act(bil, o1, "delivered")).code === 400);
    r = await act(bil, o1, "out");
    t("picked up: out for delivery", r.code === 200 && r.body.delivery_status === "out" && !!r.body.out_at);
    t("failed needs a reason", (await act(bil, o1, "failed", "")).code === 400);
    r = await act(bil, o1, "delivered");
    t("delivered", r.code === 200 && r.body.delivery_status === "delivered");
    r = await me(bil);
    t("cash to hand in = that order's total", r.body.toCollect === o1.total && r.body.toCollectCount === 1, r.body);
    t("activity log names the rider's own login", db.prepare("SELECT staff_name FROM audit_log WHERE action = 'delivery.delivered' ORDER BY id DESC").get().staff_name === "Bilal");
    t("rider can NOT settle his own cash (cashier does)", (await call("POST", `/api/riders/${bilId}/settle`, { counted: o1.total }, bil)).code === 403);
    r = await call("POST", `/api/riders/${bilId}/settle`, { counted: o1.total }, cas);
    t("cashier receives the cash; rider's screen goes to 0", [200, 201].includes(r.code) && (await me(bil)).body.toCollect === 0, r.body);
    await ready(o3);
    await act(bil, o3, "out");
    r = await act(bil, o3, "failed", "Customer not at home");
    t("could not deliver, with reason; the board sees it", r.code === 200 && r.body.delivery_status === "failed" && (await call("GET", "/api/delivery/orders", null, cas)).body.find((o) => o.id === o3.id).delivery_note === "Customer not at home");
  } catch (e) { t("test ran without crashing", false, String(e && e.stack || e)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  try { require("fs").rmSync(kit.tmp, { recursive: true, force: true }); } catch {}
  process.exit(fails ? 1 : 0);
})();
