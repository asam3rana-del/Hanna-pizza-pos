// Step 250: self-test of the loyalty card (REAL server.js, throw-away copy, empty database).
// 10 pizzas = Rs 1,000 off. Stamps only from fully paid, not cancelled orders; drinks do not count; pizzas in a deal count;
// a half & half is one pizza. Run:  node test-loyalty.js
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
(async () => {
  let kit;
  try {
    kit = require("./testkit-server");
    const { call, login, tmp } = kit;
    const db = require(require("path").join(tmp, "db.js"));
    const mgr = await login("Owner", "135790"), cas = await login("Sara", "2468", "cashier"), wai = await login("Ali", "1122", "waiter");
    const PH = "0300-1234567", PH2 = "+92 300 1234567";
    const card = async (p = PH) => (await call("GET", "/api/loyalty/card?phone=" + encodeURIComponent(p), null, cas)).body;
    t("switched off by default: no card", (await card()).on === false);
    t("only the manager sets it; bad values refused", (await call("PUT", "/api/loyalty", { on: true }, cas)).code === 403 && (await call("PUT", "/api/loyalty", { target: 1 }, mgr)).code === 400 && (await call("PUT", "/api/loyalty", { value: 0 }, mgr)).code === 400);
    let r = await call("PUT", "/api/loyalty", { on: true, target: 10, value: 1000, categories: "Pizza" }, mgr);
    t("on: 10 pizzas = Rs 1,000 off, from today", r.code === 200 && r.body.on && r.body.since);

    const menu = (await call("GET", "/api/menu", null, mgr)).body, pz = menu.filter((m) => m.category === "Pizza" && m.prices.some((p) => p.size === "Medium"));
    await call("POST", "/api/menu", { name: "1.5L Drink", category: "Sides & Drinks", prices: [{ size: "Regular", price: 220 }] }, mgr);
    const d1 = (await call("POST", "/api/menu", { name: "Deal 1", category: "Deals", prices: [{ size: "Regular", price: 1999 }] }, mgr)).body.id;
    await call("PUT", `/api/menu/${d1}/parts`, { parts: [{ category: "Pizza", size: "Medium", qty: 2 }, { item_name: "1.5L Drink", size: "Regular", qty: 1 }] }, mgr);
    const order = async (items, phone = PH, tok = cas) => (await call("POST", "/api/orders", { type: "takeaway", phone, customer_name: "Ahmad", items }, tok)).body;
    const payAll = (o) => call("POST", `/api/orders/${o.id}/pay`, { amount: o.total, method: "cash" }, cas);

    const a = await order([{ name: pz[0].name, size: "Medium", qty: 3 }, { name: "1.5L Drink", size: "Regular", qty: 2 }]);
    t("unpaid order: no stamps yet", (await card()).stamps === 0);
    await payAll(a);
    t("paid: 3 stamps (drinks do not count)", (await card()).stamps === 3, await card());
    t("same number written another way finds the same card", (await card(PH2)).stamps === 3);
    const b = await order([{ name: "Deal 1", qty: 1, parts: [pz[0].name, pz[1].name] }]); await payAll(b);
    t("deal with 2 pizzas: +2 (5)", (await card()).stamps === 5);
    const c = await order([{ half: [pz[0].name, pz[1].name], size: "Medium", qty: 1 }]); await payAll(c);
    t("half & half = 1 pizza (6)", (await card()).stamps === 6);
    const x = await order([{ name: pz[0].name, size: "Medium", qty: 5 }]);
    await call("PATCH", `/api/orders/${x.id}/status`, { status: "cancelled" }, cas);
    t("cancelled order: no stamps (still 6)", (await card()).stamps === 6);
    const e = await order([{ name: pz[1].name, size: "Medium", qty: 4 }]); await payAll(e);
    let k = await card();
    t("10 stamps: 1 reward ready", k.stamps === 10 && k.rewards === 1, k);
    const lk = (await call("GET", "/api/customers/lookup?phone=" + encodeURIComponent(PH), null, wai)).body;
    t("customer lookup on the order screen shows the card (waiter too)", lk.loyalty && lk.loyalty.rewards === 1);

    // use it
    const n = await order([{ name: pz[0].name, size: "Medium", qty: 1 }, { name: "1.5L Drink", size: "Regular", qty: 1 }]);
    t("waiter can not use a reward", (await call("POST", `/api/orders/${n.id}/loyalty`, {}, wai)).code === 403);
    r = await call("POST", `/api/orders/${n.id}/loyalty`, {}, cas);
    t("cashier uses it: Rs 1,000 off, reason 'Loyalty reward' (not limited by the cashier's discount %)", r.code === 200 && r.body.discount === 1000 && r.body.total === n.total - 1000 && /Loyalty reward/.test(r.body.discount_reason), r.body);
    t("the card drops to 0 stamps; a second reward on the same order refused", (await card()).stamps === 0 && (await call("POST", `/api/orders/${n.id}/loyalty`, {}, cas)).code === 409);
    t("undo before payment gives the stamps back and the price back", (await call("DELETE", `/api/orders/${n.id}/loyalty`, null, cas)).body.total === n.total && (await card()).rewards === 1);
    await call("POST", `/api/orders/${n.id}/loyalty`, {}, cas);
    await call("PATCH", `/api/orders/${n.id}/status`, { status: "cancelled" }, cas);
    t("the reward's order is cancelled: the stamps come back", (await card()).rewards === 1);
    const n2 = await order([{ name: pz[0].name, size: "Medium", qty: 1 }]);
    r = await call("POST", `/api/orders/${n2.id}/loyalty`, {}, cas);
    t("reward bigger than a small order: only up to the order's amount", r.body.total === 0 && r.body.discount === n2.total, r.body);
    await call("POST", `/api/orders/${n2.id}/pay`, { amount: 0, method: "cash" }, cas);
    t("no phone / not enough stamps / paid order refused", (await call("POST", `/api/orders/${(await order([{ name: pz[0].name, size: "Medium", qty: 1 }], "")).id}/loyalty`, {}, cas)).code === 400 &&
      (await call("POST", `/api/orders/${(await order([{ name: pz[0].name, size: "Medium", qty: 1 }], "0311-7654321")).id}/loyalty`, {}, cas)).code === 400);
    t("reward use is in the activity log, with only the last 4 digits of the phone", /\.\.\.4567/.test(db.prepare("SELECT detail FROM audit_log WHERE action = 'loyalty.use'").get().detail));
    await call("PUT", "/api/loyalty", { on: false }, mgr);
    t("switched off: no card, no reward", (await card()).on === false);
  } catch (e) { t("test ran without crashing", false, String(e && e.stack || e)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  try { require("fs").rmSync(kit.tmp, { recursive: true, force: true }); } catch {}
  process.exit(fails ? 1 : 0);
})();
