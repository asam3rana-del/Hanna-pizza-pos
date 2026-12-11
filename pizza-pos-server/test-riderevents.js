// Step 260: self-test of the rider's own phone alerts (/api/rider/events) on the real server.js (throw-away copy).
// Run:  node test-riderevents.js
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
(async () => {
  try {
    const { call, login } = require("./testkit-server");
    const mgr = await login("Owner", "135790"), cas = await login("Sara", "2468", "cashier"), wai = await login("Ali", "1122", "waiter");
    const bil = await login("Bilal", "3344", "rider"), kam = await login("Kamran", "5566", "rider");
    const B = (await call("GET", "/api/rider/me", null, bil)).body.rider.id, K = (await call("GET", "/api/rider/me", null, kam)).body.rider.id;
    const ev = (tok, since, wait = 0) => call("GET", `/api/rider/events?since=${since}&wait=${wait}&quiet=1`, null, tok);
    const start = async (tok) => (await call("GET", "/api/rider/events?quiet=1", null, tok)).body.latest;

    t("only riders use it (cashier 403); a rider gets the latest number at once", (await call("GET", "/api/rider/events", null, cas)).code === 403 && Number.isInteger(await start(bil)));
    t("staff alerts (/api/events) are still closed to riders (the app now uses /api/rider/events)", (await call("GET", "/api/events", null, bil)).code === 403);
    const s0 = await start(bil), k0 = await start(kam), w0 = (await call("GET", "/api/events?quiet=1", null, wai)).body.latest;

    const mk = async (extra = {}) => (await call("POST", "/api/orders", { type: "delivery", phone: "03001112223", address: "House 7, Street 2", delivery_zone: "", items: [{ name: "Fries", qty: 2 }], ...extra }, cas)).body;
    const o1 = await mk();
    const act = (o, action, b = {}, tok = cas) => call("PATCH", `/api/orders/${o.id}/delivery`, { action, ...b }, tok);
    await act(o1, "assign", { rider_id: B });
    let r = (await ev(bil, s0)).body;
    const a = r.events.find((e) => e.type === "rider_assigned");
    t("Bilal hears: new delivery for him, with address, 'kitchen not ready', money to collect", a && a.order_no === o1.order_no && a.address === "House 7, Street 2" && a.ready === false && a.due === o1.total, r.events);
    t("Kamran hears nothing about Bilal's order", (await ev(kam, k0)).body.events.length === 0);
    t("staff phones do not get the rider-only news", !(await call("GET", `/api/events?since=${w0}&quiet=1`, null, wai)).body.events.some((e) => /^rider_/.test(e.type)));

    let s1 = r.latest;
    await call("PATCH", `/api/orders/${o1.id}/status`, { status: "ready" }, mgr);
    r = (await ev(bil, s1)).body;
    t("kitchen marks it Ready: Bilal hears 'pick it up'", r.events.some((e) => e.type === "order_ready" && e.order_id === o1.id && e.rider_id === B), r.events);
    t("waiters still hear 'order ready' as before", (await call("GET", `/api/events?since=${w0}&quiet=1`, null, wai)).body.events.some((e) => e.type === "order_ready" && e.order_id === o1.id));

    s1 = r.latest; const ks = await start(kam);
    await act(o1, "assign", { rider_id: K });
    r = (await ev(bil, s1)).body;
    t("given to Kamran instead: Bilal hears 'taken off you'", r.events.length === 1 && r.events[0].type === "rider_unassigned" && r.events[0].order_no === o1.order_no, r.events);
    const kr = (await ev(kam, ks)).body;
    t("... and Kamran hears 'new delivery', ready this time", kr.events.some((e) => e.type === "rider_assigned" && e.ready === true), kr.events);
    t("assigning the same rider again does not alert twice", await (async () => { const x = kr.latest; await act(o1, "assign", { rider_id: K }); return (await ev(kam, x)).body.events.length === 0; })());

    // order edited while waiting for the rider
    const o2 = await mk(); await act(o2, "assign", { rider_id: B });
    s1 = (await ev(bil, 0)).body.latest;
    const cur = (await call("GET", `/api/orders/${o2.id}`, null, cas)).body;
    await call("PUT", `/api/orders/${o2.id}`, { address: "House 9, new street", items: [...cur.items.map((i) => ({ id: i.id, qty: i.qty, note: i.note })), { name: "Garlic Bread", qty: 1 }] }, cas);
    r = (await ev(bil, s1)).body;
    t("order changed (address, items): Bilal hears it with the new address and amount", r.events.some((e) => e.type === "rider_changed" && e.address === "House 9, new street" && e.due > o2.total), r.events);
    s1 = r.latest;
    await call("PATCH", `/api/orders/${o2.id}/status`, { status: "cancelled", reason: "Customer called" }, cas);
    r = (await ev(bil, s1)).body;
    t("order cancelled: Bilal hears 'do not go'", r.events.some((e) => e.type === "rider_cancelled" && e.order_no === o2.order_no), r.events);

    // the long wait: wakes for HIS news, not for somebody else's
    const o3 = await mk(), o4 = await mk();
    s1 = (await ev(bil, 0)).body.latest;
    let t0 = Date.now();
    const waitB = ev(bil, s1, 3);
    setTimeout(() => act(o4, "assign", { rider_id: K }), 100);   // Kamran's news: Bilal keeps waiting
    setTimeout(() => act(o3, "assign", { rider_id: B }), 700);   // Bilal's news: answers now
    r = (await waitB).body; const took = Date.now() - t0;
    t("long wait answers as soon as HIS delivery comes (not for Kamran's)", r.events.length === 1 && r.events[0].order_id === o3.id && took >= 600 && took < 2500, { took, ev: r.events });
    t0 = Date.now();
    r = (await ev(bil, r.latest, 1)).body;
    t("nothing for him: empty answer after the wait", r.events.length === 0 && Date.now() - t0 >= 900);
    t("unassigning tells him", await (async () => { const x = r.latest; await act(o3, "unassign"); return (await ev(bil, x)).body.events.some((e) => e.type === "rider_unassigned" && e.order_id === o3.id); })());
  } catch (e) { t("test ran without crashing", false, String(e && e.stack || e)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  process.exit(fails ? 1 : 0);
})();
