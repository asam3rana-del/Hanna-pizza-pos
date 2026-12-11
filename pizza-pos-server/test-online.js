// Step 245: self-test of using the POS from the internet + the customer tracking link (on the REAL server.js, throw-away copy, empty database).
// Run:  node test-online.js      -> PASS/FAIL lines; exit code 1 if anything fails.
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
(async () => {
  let kit;
  try {
    kit = require("./testkit-server");
    const { call, login, tmp } = kit;
    const db = require(require("path").join(tmp, "db.js"));
    const online = require(require("path").join(tmp, "online.js"));
    const mgr = await login("Owner", "135790"), cas = await login("Sara", "2468", "cashier");
    const NET = { "cf-connecting-ip": "203.0.113.7" }, NET2 = { "x-forwarded-for": "198.51.100.9, 10.0.0.1" };
    const staffIds = (await call("GET", "/api/staff", null, mgr)).body;
    const ownerId = staffIds.find((s) => s.name === "Owner").id, saraId = staffIds.find((s) => s.name === "Sara").id;

    t("what counts as the internet: tunnel headers / public address yes; shop Wi-Fi, Tailscale (100.64+), the PC itself no",
      online.fromInternet({ headers: NET }) && online.fromInternet({ headers: NET2 }) && online.fromInternet({ headers: {}, socket: { remoteAddress: "8.8.8.8" } }) &&
      !online.fromInternet({ headers: {}, socket: { remoteAddress: "192.168.1.20" } }) && !online.fromInternet({ headers: {}, socket: { remoteAddress: "100.101.1.2" } }) &&
      !online.fromInternet({ headers: {}, socket: { remoteAddress: "::ffff:127.0.0.1" } }) && !online.fromInternet({ headers: {}, socket: { remoteAddress: "10.0.0.5" } }));

    // default: off for staff
    t("default: staff can not log in from the internet; order list blocked even with a valid token", (await call("POST", "/api/auth/login", { staff_id: ownerId, pin: "135790" }, null, NET)).code === 403 && (await call("GET", "/api/orders", null, cas, NET)).code === 403);
    t("default: the cashier screen page itself is not served to the internet", (await call("GET", "/cashier.html", null, null, NET)).code === 403);
    t("shop Wi-Fi works as before", (await call("GET", "/api/orders", null, cas)).code === 200);

    // tracking link
    const o = (await call("POST", "/api/orders", { type: "delivery", customer_name: "Ahmad", phone: "03001234567", address: "House 5, Street 2", items: [{ name: "Fries", size: "Regular", qty: 2 }] }, cas)).body;
    let r = await call("GET", `/api/orders/${o.id}/track-link`, null, cas);
    const code = r.body.code;
    t("every new order has a long random tracking code; no public address yet = no full link", /^[a-z0-9]{12}$/.test(code) && r.body.url === null && r.body.path === "/track.html?t=" + code, r.body);
    r = await call("GET", "/api/track/" + code, null, null, NET);
    t("customer from the internet opens the tracking data (no login)", r.code === 200 && r.body.order_no === o.order_no && r.body.steps[0].label === "Order received" && !!r.body.steps[0].at && r.body.steps[1].at === null, r.body);
    t("tracking shows NO address, phone, customer name, prices or staff", !/House 5|0300|Ahmad|Sara/.test(JSON.stringify(r.body)) && r.body.items[0] === "2x Fries");
    t("tracking page itself is served to the internet", (await call("GET", "/track.html?t=" + code, null, null, NET)).code !== 403);
    t("wrong / short / made-up code: 404; order number does not work as a code", (await call("GET", "/api/track/abc", null, null, NET)).code !== 200 && (await call("GET", "/api/track/zzzzzzzzzzzz", null, null, NET)).code === 404 && (await call("GET", "/api/track/" + o.order_no, null, null, NET)).code !== 200);
    const kitc = await login("Cook", "1111", "kitchen");
    await call("PATCH", `/api/orders/${o.id}/status`, { status: "preparing" }, kitc);
    await call("PATCH", `/api/orders/${o.id}/status`, { status: "ready" }, kitc);
    const bil = await login("Bilal", "3344", "rider"), me = (await call("GET", "/api/rider/me", null, bil)).body;
    await call("PATCH", `/api/orders/${o.id}/delivery`, { action: "assign", rider_id: me.rider.id }, cas);
    await call("POST", `/api/rider/orders/${o.id}`, { action: "out" }, bil);
    r = await call("GET", "/api/track/" + code, null, null, NET);
    t("customer sees cooking, ready, on the way with the rider's first name and the money to give", r.body.steps.slice(0, 4).every((s) => s.at) && r.body.steps[4].at === null && r.body.rider === "Bilal" && r.body.due === o.total, r.body);
    db.prepare("UPDATE orders SET created_at = ? WHERE id = ?").run(new Date(Date.now() - 40 * 36e5).toISOString(), o.id);
    t("an old link (36+ hours) says expired, shows nothing of the order", (await call("GET", "/api/track/" + code, null, null, NET)).body.expired === true && !(await call("GET", "/api/track/" + code, null, null, NET)).body.order_no);

    // manager opens for manager only
    t("only the manager changes the Online settings; not from the internet while it is off", (await call("PUT", "/api/online", { staff: "all" }, cas)).code === 403 && (await call("PUT", "/api/online", { staff: "all" }, mgr, NET)).code === 403);
    t("public address must be https", (await call("PUT", "/api/online", { publicUrl: "http://x.com" }, mgr)).code === 400);
    r = await call("PUT", "/api/online", { staff: "manager", publicUrl: "https://track.myshop.com/" }, mgr);
    t("manager sets: manager only + public address", r.code === 200 && r.body.staff === "manager" && r.body.publicUrl === "https://track.myshop.com");
    t("activity log says the POS was opened on the internet", !!db.prepare("SELECT 1 FROM audit_log WHERE action = 'online.open'").get());
    const o2 = (await call("POST", "/api/orders", { type: "takeaway", items: [{ name: "Fries", size: "Regular", qty: 1 }] }, cas)).body;
    r = await call("GET", `/api/orders/${o2.id}/track-link`, null, cas);
    t("with the public address the full link is made", r.body.url === "https://track.myshop.com/track.html?t=" + r.body.code);
    r = await call("POST", "/api/auth/login", { staff_id: ownerId, pin: "135790" }, null, NET);
    t("manager logs in from the internet", r.code === 200 && r.body.user.role === "manager");
    const remoteMgr = r.body.token;
    t("manager's internet session reads reports", (await call("GET", "/api/orders", null, remoteMgr, NET)).code === 200);
    t("cashier can NOT log in from the internet in 'manager only'", (await call("POST", "/api/auth/login", { staff_id: saraId, pin: "2468" }, null, NET)).code === 403);
    t("a cashier's shop token used from the internet is refused", (await call("GET", "/api/orders", null, cas, NET)).code === 403);

    // brute force from the internet
    online._reset();
    let codes = [];
    for (let i = 0; i < 6; i++) codes.push((await call("POST", "/api/auth/login", { staff_id: ownerId, pin: "000000" }, null, { "cf-connecting-ip": "203.0.113.50" })).code);
    t("5 wrong PINs from one internet address: that address waits 15 minutes (even with the right PIN)", codes.slice(0, 5).every((c) => c === 401) && codes[5] === 429 && (await call("POST", "/api/auth/login", { staff_id: ownerId, pin: "135790" }, null, { "cf-connecting-ip": "203.0.113.50" })).code === 429, codes);
    t("another address is not blocked by that", (await call("POST", "/api/auth/login", { staff_id: ownerId, pin: "135790" }, null, { "cf-connecting-ip": "203.0.113.51" })).code === 200);
    online._reset();
    for (let i = 0; i < 15; i++) await call("POST", "/api/auth/login", { staff_id: ownerId, pin: "000000" }, null, { "cf-connecting-ip": "198.51.100." + (i % 4) });   // spread over 4 addresses
    t("15 wrong PINs from the internet in all (many addresses): every internet login paused 30 minutes", (await call("POST", "/api/auth/login", { staff_id: ownerId, pin: "135790" }, null, { "cf-connecting-ip": "192.0.2.99" })).code === 429);
    t("...but the shop's own Wi-Fi still logs in", (await call("POST", "/api/auth/login", { staff_id: ownerId, pin: "135790" })).code === 200);
    t("locks are written to the activity log", db.prepare("SELECT COUNT(*) n FROM audit_log WHERE action = 'online.lock'").get().n >= 2);
    online._reset();

    // all staff
    await call("PUT", "/api/online", { staff: "all" }, mgr);
    t("'all staff': cashier works from the internet", (await call("POST", "/api/auth/login", { staff_id: saraId, pin: "2468" }, null, NET)).code === 200 && (await call("GET", "/api/orders", null, cas, NET)).code === 200);
    await call("PUT", "/api/online", { staff: "off" }, mgr);
    t("switched off again: the manager's internet session stops working at once", (await call("GET", "/api/orders", null, remoteMgr, NET)).code === 403);
    t("Online page data for the manager", (await call("GET", "/api/online", null, mgr)).body.staff === "off");
  } catch (e) { t("test ran without crashing", false, String(e && e.stack || e)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  try { require("fs").rmSync(kit.tmp, { recursive: true, force: true }); } catch {}
  process.exit(fails ? 1 : 0);
})();
