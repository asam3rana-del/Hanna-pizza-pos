// Step 242: self-test of half & half pizza (on the REAL server.js, throw-away copy, empty database).
// Run:  node test-half.js      -> PASS/FAIL lines; exit code 1 if anything fails.
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
(async () => {
  let kit;
  try {
    kit = require("./testkit-server");
    const { call, login, tmp } = kit;
    const db = require(require("path").join(tmp, "db.js"));
    const mgr = await login("Owner", "1357"), cas = await login("Sara", "2468", "cashier"), wai = await login("Ali", "1122", "waiter");
    const menu = (await call("GET", "/api/menu", null, mgr)).body;
    const pz = menu.filter((m) => m.category === "Pizza" && m.prices.some((p) => p.size === "Large"));
    const [A, B] = pz, pA = A.prices.find((p) => p.size === "Large").price, pB = B.prices.find((p) => p.size === "Large").price;
    await call("POST", "/api/menu", { name: "Extra Cheese", category: "Extras", prices: [{ size: "Large", price: 200 }] }, mgr);
    const fries = menu.find((m) => m.category !== "Pizza");
    const cheese = Number(db.prepare("INSERT INTO ingredients (name, unit, qty, cost) VALUES ('Cheese', 'g', 10000, 2)").run().lastInsertRowid);
    db.prepare("INSERT INTO recipe_lines (item_id, size, ingredient_id, qty) VALUES (?, 'Large', ?, 200)").run(A.id, cheese);   // A: 200 g = Rs 400
    db.prepare("INSERT INTO recipe_lines (item_id, size, ingredient_id, qty) VALUES (?, 'Large', ?, 100)").run(B.id, cheese);   // B: 100 g = Rs 200
    const order = (tok, items) => call("POST", "/api/orders", { type: "takeaway", items }, tok);
    const q = () => db.prepare("SELECT qty FROM ingredients WHERE id = ?").get(cheese).qty;

    let r = await order(wai, [{ half: [A.name, B.name], size: "Large", qty: 1, unit_price: 1 }]);
    const o = r.body;
    t("waiter orders half & half Large (201); price = the dearer half, not what the screen sent", r.code === 201 && o.total === Math.max(pA, pB), { code: r.code, total: o.total, want: Math.max(pA, pB), err: o.error });
    const h = (o.items || []).filter((i) => i.part);
    t("the line is 'Half & Half' (Large) with the two halves under it, share 0.5, price 0", o.items[0].item_name === "Half & Half" && o.items[0].size === "Large" && h.length === 2 && h.every((x) => x.share === 0.5 && x.line_total === 0 && x.parent_id === o.items[0].id));
    t("stock: half of each recipe (100 g + 50 g)", q() === 10000 - 150, q());
    t("cost remembered per half: Rs 200 + Rs 100", h.find((x) => x.item_name === A.name).cost_each === 200 && h.find((x) => x.item_name === B.name).cost_each === 100, h.map((x) => x.cost_each));
    r = await order(cas, [{ half: [A.name, B.name], size: "Large", qty: 2, extras: [{ name: "Extra Cheese" }] }]);
    t("half & half x2 with Extra Cheese on the whole pizza", r.code === 201 && r.body.total === 2 * (Math.max(pA, pB) + 200) && r.body.items.find((i) => i.item_name === "Extra Cheese" && !i.part).qty === 2);
    t("stock: 2 x (100 + 50) more", q() === 10000 - 450, q());
    t("halves come right under the pizza, the extra after them (kitchen reads top to bottom)", r.body.items.map((i) => i.part ? "h" : i.parent_id ? "x" : "p").join("") === "phhx", r.body.items.map((i) => i.item_name));
    t("refused: same pizza twice, one half only, unknown, size missing, other category, a deal / extra as a half",
      (await order(cas, [{ half: [A.name, A.name], size: "Large" }])).code === 400 && (await order(cas, [{ half: [A.name], size: "Large" }])).code === 400 &&
      (await order(cas, [{ half: [A.name, "Gold"], size: "Large" }])).code === 400 && (await order(cas, [{ half: [A.name, B.name], size: "Huge" }])).code === 400 &&
      (await order(cas, [{ half: [A.name, fries.name], size: fries.prices[0].size }])).code === 400 && (await order(cas, [{ half: [A.name, "Extra Cheese"], size: "Large" }])).code === 400);
    t("refused orders did not touch stock", q() === 10000 - 450);

    // settings
    t("settings: Pizza and 'higher' by default", JSON.stringify((await call("GET", "/api/extras-for", null, wai)).body.half) === JSON.stringify({ categories: ["Pizza"], price: "higher" }));
    t("only the manager changes them", (await call("PUT", "/api/half-half", { categories: "Pizza", price: "average" }, cas)).code === 403);
    r = await call("PUT", "/api/half-half", { categories: "Pizza, extras, Deals", price: "average" }, mgr);
    t("manager: average price; Extras / Deals never allowed", r.code === 200 && r.body.price === "average" && r.body.categories.join() === "Pizza");
    r = await order(cas, [{ half: [A.name, B.name], size: "Large", qty: 1 }]);
    t("average price, rounded up to Rs 10", r.body.total === Math.ceil((pA + pB) / 2 / 10) * 10, { got: r.body.total });
    await call("PUT", "/api/half-half", { categories: "", price: "higher" }, mgr);
    t("no category = half & half switched off", (await order(cas, [{ half: [A.name, B.name], size: "Large", qty: 1 }])).code === 400);
    await call("PUT", "/api/half-half", { categories: "Pizza" }, mgr);

    // edit
    const par = o.items[0];
    r = await call("PUT", "/api/orders/" + o.id, { items: [{ id: par.id, qty: 2 }] }, wai);
    let e = r.body.order || r.body;
    t("edit: 1 -> 2 halves follow; one kitchen line with both halves", r.code === 200 && e.items.filter((i) => i.part).every((x) => x.qty === 2) && e.total === 2 * Math.max(pA, pB) && e.kitchen_changes.length === 1 && e.kitchen_changes[0] === `MORE Half & Half (Large) [1/2 ${A.name}, 1/2 ${B.name}]: 1 -> 2`, e.kitchen_changes);
    t("edit: stock follows (one more 150 g... only half recipes)", q() === 10000 - 450 - 150 - 150, q());
    r = await call("PUT", "/api/orders/" + o.id, { items: [{ id: par.id, qty: 2 }, { half: [B.name, A.name], size: "Large", qty: 1 }] }, wai);
    e = r.body.order || r.body;
    t("edit: a new half & half added; kitchen told with the halves", r.code === 200 && e.kitchen_changes.some((c) => c === `ADDED 1x Half & Half (Large) [1/2 ${B.name}, 1/2 ${A.name}]`), e.kitchen_changes);

    // reports
    const day = o.order_date, sum = (await call("GET", `/api/reports/summary?from=${day}&to=${day}`, null, mgr)).body;
    const hp = sum.itemProfit.items.find((i) => i.name === "Half & Half");
    t("profit report: Half & Half carries the cost of its halves", hp && hp.cost === (2 + 2 + 1 + 1) * 300, hp);
    const g = await call("GET", "/api/orders/" + o.id, null, mgr);
    t("order read back has share on the halves", (g.body.items || []).filter((i) => i.part).every((x) => x.share === 0.5));
  } catch (e) { t("test ran without crashing", false, String(e && e.stack || e)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  try { require("fs").rmSync(kit.tmp, { recursive: true, force: true }); } catch {}
  process.exit(fails ? 1 : 0);
})();
