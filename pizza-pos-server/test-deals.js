// Step 241: self-test of deals / combos (on the REAL server.js, throw-away copy, empty database).
// Run:  node test-deals.js      -> PASS/FAIL lines; exit code 1 if anything fails.
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
(async () => {
  let kit;
  try {
    kit = require("./testkit-server");
    const { call, login, tmp } = kit;
    const db = require(require("path").join(tmp, "db.js"));
    const mgr = await login("Owner", "1357"), cas = await login("Sara", "2468", "cashier"), wai = await login("Ali", "1122", "waiter");
    const menu = async () => (await call("GET", "/api/menu", null, mgr)).body;
    const add = async (b) => (await call("POST", "/api/menu", b, mgr)).body.id;
    const parts = (id, p, tok = mgr) => call("PUT", `/api/menu/${id}/parts`, { parts: p }, tok);
    await add({ name: "1.5L Drink", category: "Sides & Drinks", prices: [{ size: "Regular", price: 220 }] });
    await add({ name: "Extra Cheese", category: "Extras", prices: [{ size: "Medium", price: 150 }] });
    const d1 = await add({ name: "Deal 1", category: "Deals", prices: [{ size: "Regular", price: 1999 }] });
    const pizzas = (await menu()).filter((m) => m.category === "Pizza" && m.prices.some((p) => p.size === "Medium"));
    t("demo menu has at least 2 Medium pizzas to choose from", pizzas.length >= 2, pizzas.map((p) => p.name));
    const [pA, pB] = pizzas;

    // ---- defining a deal ----
    t("only the manager sets deal contents", (await parts(d1, [{ category: "Pizza", size: "Medium", qty: 2 }], cas)).code === 403);
    t("bad contents refused: unknown item, size the item does not have, both item and category, qty 0 / 11, extras / deals inside, itself",
      (await parts(d1, [{ item_name: "Gold", size: "Regular" }])).code === 400 && (await parts(d1, [{ item_name: "1.5L Drink", size: "Large" }])).code === 400 &&
      (await parts(d1, [{ item_name: "1.5L Drink", category: "Pizza" }])).code === 400 && (await parts(d1, [{ item_name: "1.5L Drink", qty: 0 }])).code === 400 &&
      (await parts(d1, [{ item_name: "1.5L Drink", qty: 11 }])).code === 400 && (await parts(d1, [{ category: "Extras", size: "Medium" }])).code === 400 &&
      (await parts(d1, [{ item_name: "Deal 1" }])).code === 400 && (await parts(d1, [{ category: "Pizza", size: "Huge" }])).code === 400);
    let r = await parts(d1, [{ category: "Pizza", size: "Medium", qty: 2 }, { item_name: "1.5L Drink", size: "Regular", qty: 1 }]);
    t("Deal 1 = any 2 Medium pizzas + 1.5L drink, saved", r.code === 200 && r.body.parts.length === 2);
    const dm = (await menu()).find((m) => m.id === d1);
    t("menu shows the deal with its parts", dm.parts && dm.parts.length === 2 && dm.parts[0].category === "Pizza" && dm.parts[0].qty === 2 && dm.parts[1].item_name === "1.5L Drink");
    t("a deal can not be a part of another deal", (await parts(await add({ name: "Big Deal", category: "Deals", prices: [{ size: "Regular", price: 5000 }] }), [{ item_name: "Deal 1" }])).code === 400);

    // stock + cost on the real items
    const flour = Number(db.prepare("INSERT INTO ingredients (name, unit, qty, cost) VALUES ('Flour', 'g', 10000, 0.5)").run().lastInsertRowid);
    for (const p of [pA, pB]) db.prepare("INSERT INTO recipe_lines (item_id, size, ingredient_id, qty) VALUES (?, 'Medium', ?, 200)").run(p.id, flour);   // 200 g = Rs 100
    const order = (tok, items) => call("POST", "/api/orders", { type: "takeaway", items }, tok);

    // ---- ordering ----
    r = await order(wai, [{ name: "Deal 1", qty: 1, parts: [pA.name, pB.name] }]);
    const o = r.body;
    t("order Deal 1 with two different pizzas (201), price = deal price only", r.code === 201 && o.total === 1999, r.body);
    const ps = (o.items || []).filter((i) => i.part);
    t("parts are lines under the deal with price 0: both pizzas + the drink", ps.length === 3 && ps.every((p) => p.parent_id === o.items[0].id && p.line_total === 0) && ps.map((p) => p.item_name).sort().join() === [pA.name, pB.name, "1.5L Drink"].sort().join(), o.items);
    t("stock: 2 x 200 g flour used by the deal's pizzas", db.prepare("SELECT qty FROM ingredients WHERE id = ?").get(flour).qty === 9600);
    r = await order(cas, [{ name: "Deal 1", qty: 2, parts: [pA.name, pA.name] }]);
    t("Deal 1 x2 with the same pizza twice: one line, 2 per deal x 2 = 4", r.code === 201 && r.body.total === 3998 && r.body.items.find((i) => i.part && i.item_name === pA.name).qty === 4 && r.body.items.find((i) => i.item_name === "1.5L Drink").qty === 2);
    t("deal without choosing the pizzas refused", (await order(cas, [{ name: "Deal 1", qty: 1 }])).code === 400 && (await order(cas, [{ name: "Deal 1", qty: 1, parts: [pA.name] }])).code === 400);
    t("choice must be from the category and have the size", (await order(cas, [{ name: "Deal 1", qty: 1, parts: [pA.name, "1.5L Drink"] }])).code === 400 && (await order(cas, [{ name: "Deal 1", qty: 1, parts: [pA.name, "Nothing"] }])).code === 400);
    t("parts on a normal item / extras on the deal refused", (await order(cas, [{ name: pA.name, size: "Medium", qty: 1, parts: [pB.name] }])).code === 400 && (await order(cas, [{ name: "Deal 1", qty: 1, parts: [pA.name, pB.name], extras: [{ name: "Extra Cheese" }] }])).code === 400);
    t("the screen can not change the deal price", (await order(wai, [{ name: "Deal 1", qty: 1, unit_price: 1, parts: [pA.name, pB.name] }])).body.total === 1999);
    t("refused orders left the stock alone (only the 3 good deal orders: 2 + 4 + 2 pizzas)", db.prepare("SELECT qty FROM ingredients WHERE id = ?").get(flour).qty === 10000 - 8 * 200, db.prepare("SELECT qty FROM ingredients WHERE id = ?").get(flour).qty);

    // ---- edit ----
    const deal = o.items[0];
    r = await call("PUT", "/api/orders/" + o.id, { items: [{ id: deal.id, qty: 3 }] }, wai);
    let e = r.body.order || r.body;
    t("edit: deal 1 -> 3 keeps its parts (screen did not send them), each part x3", r.code === 200 && e.total === 3 * 1999 && e.items.filter((i) => i.part).every((p) => p.qty === 3) && e.items.filter((i) => i.part).length === 3, e.items && e.items.map((i) => [i.item_name, i.qty]));
    t("edit: ONE kitchen line that names what is in the deal", (e.kitchen_changes || []).length === 1 && /^MORE Deal 1 \[.*1\.5L Drink\]: 1 -> 3$/.test(e.kitchen_changes[0]), e.kitchen_changes);
    t("edit: stock follows (+4 pizzas)", db.prepare("SELECT qty FROM ingredients WHERE id = ?").get(flour).qty === 10000 - 12 * 200);
    r = await call("PUT", "/api/orders/" + o.id, { items: [{ id: deal.id, qty: 3 }, { name: "Deal 1", qty: 1, parts: [pB.name, pB.name] }] }, wai);
    e = r.body.order || r.body;
    t("edit: add another deal; kitchen gets its contents", r.code === 200 && e.total === 4 * 1999 && (e.kitchen_changes || []).some((c) => c.includes("ADDED 1x Deal 1 [2x " + pB.name + " (Medium), 1.5L Drink]")), e.kitchen_changes);
    r = await call("PUT", "/api/orders/" + o.id, { items: [{ name: "1.5L Drink", qty: 1 }, ...e.items.filter((i) => !i.parent_id && i.item_name === "Deal 1" && i.id !== deal.id).map((i) => ({ id: i.id, qty: i.qty }))] }, cas);
    e = r.body.order || r.body;
    t("edit: cashier removes the first deal: its parts go and the stock comes back", r.code === 200 && !e.items.some((i) => i.parent_id === deal.id) && db.prepare("SELECT qty FROM ingredients WHERE id = ?").get(flour).qty === 10000 - (4 + 2 + 2) * 200, { code: r.code, err: r.body.error, q: db.prepare("SELECT qty FROM ingredients WHERE id = ?").get(flour).qty });

    // ---- reports ----
    const day = o.order_date;
    const sum = (await call("GET", `/api/reports/summary?from=${day}&to=${day}`, null, mgr)).body;
    const dp = sum.itemProfit && sum.itemProfit.items.find((i) => i.name === "Deal 1");
    t("profit report: the deal carries the cost of its pizzas, parts are not separate Rs 0 items", dp && dp.qty === 4 && dp.sales === 4 * 1999 && dp.cost === 8 * 100 && !sum.itemProfit.items.some((i) => i.name === pA.name && i.sales === 0), sum.itemProfit);
    const chk = await call("GET", "/api/check", null, mgr);
    const rec = chk.body.checks.find((c) => c.id === "recipes");
    t("Shop check does not call a deal 'no recipe'", !rec || !/Deal 1/.test(rec.detail), rec);
    const mar = (await call("GET", "/api/stock/margins", null, mgr)).body.items.find((x) => x.item === "Deal 1");
    t("Stock > Margins shows the deal: cost of 2 Medium pizzas (Rs 100 each, drink has no recipe), margin on Rs 1,999", mar && mar.deal && mar.cost === 200 && mar.averaged && mar.missingParts.join() === "1.5L Drink" && mar.margin === Math.round(((1999 - 200) / 1999) * 1000) / 10, mar);
    t("an empty list makes it a normal item again", (await parts(d1, [])).code === 200 && !(await menu()).find((m) => m.id === d1).parts);
  } catch (e) { t("test ran without crashing", false, String(e && e.stack || e)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  try { require("fs").rmSync(kit.tmp, { recursive: true, force: true }); } catch {}
  process.exit(fails ? 1 : 0);
})();
