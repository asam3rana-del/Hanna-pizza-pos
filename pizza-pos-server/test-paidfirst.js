// Step 268: paying BEFORE the kitchen has cooked must not take the order away from the kitchen.
// Run:  node test-paidfirst.js
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra).slice(0, 400) : "")); if (!ok) fails++; };
(async () => {
  try {
    const { call, login } = require("./testkit-server");
    const mgr = await login("Owner", "135790"), cas = await login("Sara", "2468", "cashier"), kit = await login("Cook", "1357", "kitchen"), bil = await login("Bilal", "3344", "rider");
    const kitchenHas = async (id) => (await call("GET", "/api/orders?status=new,preparing,ready", null, kit)).body.some((o) => o.id === id);
    const st = (o, s, tok) => call("PATCH", `/api/orders/${o.id}/status`, { status: s }, tok);
    const get = async (o) => (await call("GET", `/api/orders/${o.id}`, null, cas)).body;

    // takeaway, paid at the counter before cooking
    const a = (await call("POST", "/api/orders", { type: "takeaway", items: [{ name: "Fries", size: "Regular", qty: 1 }] }, cas)).body;
    let r = await call("POST", `/api/orders/${a.id}/pay`, { amount: a.total, method: "cash" }, cas);
    t("paid before cooking: payment taken, order stays NEW (not completed)", r.code === 200 && r.body.paid === a.total && r.body.status === "new", r.body);
    t("paid before cooking: the kitchen still sees the order", await kitchenHas(a.id));
    t("board still shows it under Preparing", (await call("GET", "/api/board")).body.preparing.some((x) => x.no === a.order_no));
    await st(a, "preparing", kit);
    t("kitchen can start cooking the paid order", (await get(a)).status === "preparing" && await kitchenHas(a.id));
    await st(a, "ready", kit);
    t("kitchen marks it Ready: still shown (Ready column / board)", (await get(a)).status === "ready" && (await call("GET", "/api/board")).body.ready.some((x) => x.no === a.order_no));
    r = await st(a, "served", cas);
    t("handed over (Served) + already paid = completed, leaves kitchen and board", r.code === 200 && (await get(a)).status === "completed" && !(await kitchenHas(a.id)) && !(await call("GET", "/api/board")).body.ready.some((x) => x.no === a.order_no), r.body);

    // nobody but a manager can take an uncooked order away from the kitchen
    const e = (await call("POST", "/api/orders", { type: "takeaway", items: [{ name: "Fries", size: "Regular", qty: 1 }] }, cas)).body;
    await call("POST", `/api/orders/${e.id}/pay`, { amount: e.total, method: "cash" }, cas);
    r = await st(e, "served", cas);
    t("cashier cannot mark a NEW (uncooked) order Served", r.code === 400 && /Ready first/.test(JSON.stringify(r.body)) && await kitchenHas(e.id), r);
    r = await st(e, "completed", cas);
    t("cashier cannot mark a NEW (uncooked) order Completed even if paid", r.code === 400 && await kitchenHas(e.id), r);
    await st(e, "preparing", kit);
    t("cashier cannot mark a COOKING order Served", (await st(e, "served", cas)).code === 400 && (await get(e)).status === "preparing");
    t("a manager can still force it (e.g. kitchen forgot)", (await st(e, "served", mgr)).code === 200 && (await get(e)).status === "completed");
    t("kitchen cannot bring a finished order back", (await st(e, "preparing", kit)).code === 400 && (await get(e)).status === "completed");

    // half paid before cooking, rest later while still cooking
    const b = (await call("POST", "/api/orders", { type: "takeaway", items: [{ name: "Fries", size: "Regular", qty: 2 }] }, cas)).body;
    await call("POST", `/api/orders/${b.id}/pay`, { amount: 100, method: "cash" }, cas);
    await st(b, "preparing", kit);
    r = await call("POST", `/api/orders/${b.id}/pay`, { amount: b.total - 100, method: "cash" }, cas);
    t("rest paid while cooking: still preparing, kitchen still has it", r.body.status === "preparing" && await kitchenHas(b.id), r.body);

    // delivery paid in advance: rider cannot take it before it is cooked; done when delivered
    const me = (await call("GET", "/api/rider/me", null, bil)).body;
    const dl = (await call("POST", "/api/orders", { type: "delivery", phone: "03001234567", address: "House 5", items: [{ name: "Fries", size: "Regular", qty: 1 }] }, cas)).body;
    await call("POST", `/api/orders/${dl.id}/pay`, { amount: dl.total, method: "cash" }, cas);
    t("delivery paid in advance: still in the kitchen", (await get(dl)).status === "new" && await kitchenHas(dl.id));
    await call("PATCH", `/api/orders/${dl.id}/delivery`, { action: "assign", rider_id: me.rider.id }, cas);
    r = await call("POST", `/api/rider/orders/${dl.id}`, { action: "out" }, bil);
    t("rider cannot pick up a paid order the kitchen has not cooked", r.code === 400 && /not finished/.test(JSON.stringify(r.body)), r);
    await st(dl, "ready", kit);
    await call("POST", `/api/rider/orders/${dl.id}`, { action: "out" }, bil);
    await call("POST", `/api/rider/orders/${dl.id}`, { action: "delivered" }, bil);
    t("paid delivery is completed once delivered (nothing for the rider to collect)", (await get(dl)).status === "completed", await get(dl));

    // old way still works: pay when it is Ready -> completed straight away
    const c = (await call("POST", "/api/orders", { type: "takeaway", items: [{ name: "Fries", size: "Regular", qty: 1 }] }, cas)).body;
    await st(c, "ready", kit);
    r = await call("POST", `/api/orders/${c.id}/pay`, { amount: c.total, method: "cash" }, cas);
    t("paid when Ready (customer takes it): completed as before", r.body.status === "completed", r.body);

    // dine-in served first, paid later -> completed as before
    const d = (await call("POST", "/api/orders", { type: "dine-in", table_no: "3", items: [{ name: "Fries", size: "Regular", qty: 1 }] }, cas)).body;
    await st(d, "ready", kit); await st(d, "served", cas);
    t("served but not paid: stays served", (await get(d)).status === "served");
    r = await call("POST", `/api/orders/${d.id}/pay`, { amount: d.total, method: "cash" }, cas);
    t("served, then paid: completed as before", r.body.status === "completed", r.body);
  } catch (e) { fails++; console.log("FAIL crashed: " + (e.stack || e)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  process.exit(fails ? 1 : 0);
})();
