// Step 252: self-test of the dough / prep plan (REAL server.js, throw-away copy, empty database). Worked out by hand:
//   same weekday 1, 2, 3, 4 weeks ago: Large 10 / 14 / closed / 12 + one half & half = 13; Medium 4 / 6 / closed / 2 + a deal with 2 = 4.
//   Large: 37 / 3 = 12.33, +10% = 13.57 -> 14.  Medium: 14 / 3 = 4.67, +10% = 5.13 -> 6.
//   Dough: 14 x 450 g + 6 x 300 g = 8.1 kg; flour 14 x 270 g + 6 x 180 g = 4.86 kg.
// Run:  node test-prep.js
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
(async () => {
  let kit;
  try {
    kit = require("./testkit-server");
    const { call, login, tmp } = kit;
    const db = require(require("path").join(tmp, "db.js"));
    const mgr = await login("Owner", "135790"), cas = await login("Sara", "2468", "cashier"), cook = await login("Cook", "1111", "kitchen"), wai = await login("Ali", "1122", "waiter");
    const menu = (await call("GET", "/api/menu", null, mgr)).body, pz = menu.filter((m) => m.category === "Pizza" && m.prices.some((p) => p.size === "Medium"));
    await call("POST", "/api/menu", { name: "1.5L Drink", category: "Sides & Drinks", prices: [{ size: "Regular", price: 220 }] }, mgr);
    const d1 = (await call("POST", "/api/menu", { name: "Deal 1", category: "Deals", prices: [{ size: "Regular", price: 1999 }] }, mgr)).body.id;
    await call("PUT", `/api/menu/${d1}/parts`, { parts: [{ category: "Pizza", size: "Medium", qty: 2 }, { item_name: "1.5L Drink", size: "Regular", qty: 1 }] }, mgr);
    const today = (await call("GET", "/api/prep", null, cook)).body.date;
    const back = (n) => { const [y, m, d] = today.split("-").map(Number), x = new Date(y, m - 1, d - n); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`; };
    const on = async (date, items) => { const o = (await call("POST", "/api/orders", { type: "takeaway", items }, cas)).body; db.prepare("UPDATE orders SET order_date = ? WHERE id = ?").run(date, o.id); return o; };
    await on(back(7), [{ name: pz[0].name, size: "Large", qty: 10 }, { name: pz[1].name, size: "Medium", qty: 4 }, { name: "Fries", size: "Regular", qty: 3 }]);
    await on(back(14), [{ name: pz[0].name, size: "Large", qty: 8 }, { name: pz[1].name, size: "Large", qty: 6 }, { name: pz[0].name, size: "Medium", qty: 6 }]);
    await on(back(28), [{ name: pz[0].name, size: "Large", qty: 12 }, { name: pz[1].name, size: "Medium", qty: 2 }, { half: [pz[0].name, pz[1].name], size: "Large", qty: 1 }, { name: "Deal 1", qty: 1, parts: [pz[0].name, pz[1].name] }]);
    const x = await on(back(21), [{ name: pz[0].name, size: "Large", qty: 50 }]);
    await call("PATCH", `/api/orders/${x.id}/status`, { status: "cancelled" }, cas);   // 3 weeks ago: only a cancelled order = shop closed
    await on(today, [{ name: pz[0].name, size: "Large", qty: 3 }]);

    t("manager sets dough balls and flour per size, flour ingredient; bad values refused", (await call("PUT", "/api/prep/settings", { buffer: 150 }, mgr)).code === 400 && (await call("PUT", "/api/prep/settings", { weeks: 0 }, mgr)).code === 400 && (await call("PUT", "/api/prep/settings", { buffer: 10 }, cas)).code === 403);
    await call("PUT", "/api/prep/settings", { weeks: 4, buffer: 10, categories: "Pizza", sizes: { Large: { ball: 450, flour: 270 }, Medium: { ball: 300, flour: 180 }, Small: { ball: "", flour: "" } }, flourIngredient: "Flour" }, mgr);
    db.prepare("INSERT INTO ingredients (name, unit, qty, cost) VALUES ('Flour', 'g', 20000, 0.2)").run();

    const p = (await call("GET", "/api/prep", null, cook)).body;
    t("based on 3 earlier same weekdays (the closed one left out)", p.basedOn.length === 3 && !p.basedOn.includes(back(21)), p.basedOn);
    const L = p.sizes.find((s) => s.size === "Large"), M = p.sizes.find((s) => s.size === "Medium");
    t("Large: average 12.3 (half & half counted as one), last week 10, plan 14", L.avg === 12.3 && L.lastWeek === 10 && L.plan === 14, L);
    t("Medium: average 4.7 (deal's 2 pizzas counted), plan 6", M.avg === 4.7 && M.plan === 6, M);
    t("today: 3 Large sold, 11 left to make", L.soldToday === 3 && L.left === 11);
    t("dough 8.1 kg, flour 4.86 kg, flour in stock shown", p.doughKg === 8.1 && p.flourKg === 4.86 && p.flourStock && p.flourStock.qty === 20000, { d: p.doughKg, f: p.flourKg, s: p.flourStock });
    t("drinks / fries are not dough", !p.sizes.some((s) => s.size === "Regular" && s.plan > 0));
    const fr = p.items.find((i) => i.name === "Fries");
    t("prep list: every item (fries 3 / 3 weeks = 1 +10% = 2), deal line itself not listed, its pizzas are", fr && fr.plan === 2 && !p.items.some((i) => i.name === "Deal 1" || i.name === "Half & Half"), p.items.map((i) => i.name + ":" + i.plan));
    t("kitchen and cashier can see it; waiter can not", (await call("GET", "/api/prep", null, cas)).code === 200 && (await call("GET", "/api/prep", null, wai)).code === 403);
    await call("PUT", "/api/prep/settings", { buffer: 0, weeks: 1 }, mgr);
    const q = (await call("GET", "/api/prep", null, mgr)).body;
    t("1 week, no extra: Large plan = last week's 10", q.sizes.find((s) => s.size === "Large").plan === 10 && q.basedOn.length === 1);
    t("another day can be planned (tomorrow)", (await call("GET", "/api/prep?date=" + back(-1), null, mgr)).body.date === back(-1) && (await call("GET", "/api/prep?date=bad", null, mgr)).code === 400);
  } catch (e) { t("test ran without crashing", false, String(e && e.stack || e)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  try { require("fs").rmSync(kit.tmp, { recursive: true, force: true }); } catch {}
  process.exit(fails ? 1 : 0);
})();
