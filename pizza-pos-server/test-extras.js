// Step 240: self-test of extras / toppings (on the REAL server.js, throw-away copy, empty database).
// Run:  node test-extras.js      -> PASS/FAIL lines; exit code 1 if anything fails.
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
(async () => {
  let kit;
  try {
    kit = require("./testkit-server");
    const { call, login, tmp } = kit;
    const db = require(require("path").join(tmp, "db.js"));
    const mgr = await login("Owner", "1357"), cas = await login("Sara", "2468", "cashier"), wai = await login("Ali", "1122", "waiter");
    const add = (b) => call("POST", "/api/menu", b, mgr);
    t("manager adds extras in the category Extras (per size, or Regular only)", (await add({ name: "Extra Cheese", category: "Extras", prices: [{ size: "Small", price: 100 }, { size: "Large", price: 200 }] })).code === 201 && (await add({ name: "Stuffed Crust", category: "extras", prices: [{ size: "Regular", price: 300 }] })).code === 201 && (await add({ name: "Thin Crust", category: "Extras", prices: [{ size: "Regular", price: 0 }] })).code === 201);
    await add({ name: "Jalapeno", category: "Extras", prices: [{ size: "Small", price: 50 }] });
    const menu = (await call("GET", "/api/menu", null, mgr)).body;
    const pz = menu.find((x) => x.name === "Fajita") || menu.find((x) => x.category === "Pizza");
    const L = pz.prices.find((p) => p.size === "Large") || pz.prices[pz.prices.length - 1];
    // stock: cheese used by Extra Cheese Large
    const cheese = Number(db.prepare("INSERT INTO ingredients (name, unit, qty, min_qty, cost) VALUES ('Mozzarella', 'g', 5000, 0, 2)").run().lastInsertRowid);
    const xc = db.prepare("SELECT id FROM menu_items WHERE name = 'Extra Cheese'").get().id;
    db.prepare("INSERT INTO recipe_lines (item_id, size, ingredient_id, qty) VALUES (?, 'Large', ?, 60)").run(xc, cheese);
    const order = (tok, items) => call("POST", "/api/orders", { type: "takeaway", items }, tok);

    let r = await order(wai, [{ name: pz.name, size: L.size, qty: 2, extras: [{ name: "Extra Cheese" }, { name: "Stuffed Crust" }, { name: "Thin Crust" }] }]);
    const o = r.body;
    t("order with extras saved (201)", r.code === 201, r.body);
    const kids = (o.items || []).filter((i) => i.parent_id);
    t("each extra is its own line under the pizza, same quantity", kids.length === 3 && kids.every((k) => k.parent_id === o.items[0].id && k.qty === 2), o.items);
    t("price per size: Extra Cheese Large 200, Stuffed Crust Regular 300, Thin Crust 0", kids.find((k) => k.item_name === "Extra Cheese").unit_price === 200 && kids.find((k) => k.item_name === "Extra Cheese").size === "Large" && kids.find((k) => k.item_name === "Stuffed Crust").unit_price === 300 && kids.find((k) => k.item_name === "Thin Crust").unit_price === 0);
    t("total = 2 x (pizza + 200 + 300 + 0)", o.total === 2 * (L.price + 500), { total: o.total, want: 2 * (L.price + 500) });
    t("extra lines come right after their pizza (kitchen / bill order)", o.items.map((i) => i.parent_id ? "x" : "p").join("") === "pxxx");
    t("stock: 2 x 60 g cheese taken off for the extra", db.prepare("SELECT qty FROM ingredients WHERE id = ?").get(cheese).qty === 4880);
    t("cost of the extra is remembered on its line (60 g x Rs 2)", kids.find((k) => k.item_name === "Extra Cheese").cost_each === 120 || db.prepare("SELECT cost_each FROM order_items WHERE order_id = ? AND item_name = 'Extra Cheese'").get(o.id).cost_each === 120);

    t("an extra with no price for that size and no Regular price is refused", (await order(cas, [{ name: pz.name, size: L.size, qty: 1, extras: [{ name: "Jalapeno" }] }])).code === 400);
    t("a normal menu item can not be sent as an extra", (await order(cas, [{ name: pz.name, size: L.size, qty: 1, extras: [{ name: pz.name }] }])).code === 400);
    t("an unknown extra / the same extra twice / not a list are refused", (await order(cas, [{ name: pz.name, size: L.size, qty: 1, extras: [{ name: "Gold" }] }])).code === 400 && (await order(cas, [{ name: pz.name, size: L.size, qty: 1, extras: [{ name: "Extra Cheese" }, { name: "extra cheese" }] }])).code === 400 && (await order(cas, [{ name: pz.name, size: L.size, qty: 1, extras: "Extra Cheese" }])).code === 400);
    t("refused orders left the stock alone", db.prepare("SELECT qty FROM ingredients WHERE id = ?").get(cheese).qty === 4880);
    t("a screen can not change the extra's price", (await order(wai, [{ name: pz.name, size: L.size, qty: 1, extras: [{ name: "Extra Cheese", unit_price: 1 }] }])).body.total === L.price + 200);

    // edit
    const pl = o.items[0], ec = kids.find((k) => k.item_name === "Extra Cheese"), sc = kids.find((k) => k.item_name === "Stuffed Crust"), tc = kids.find((k) => k.item_name === "Thin Crust");
    const all = (q, extra = []) => [{ id: pl.id, qty: q }, { id: ec.id, qty: 1 }, { id: sc.id, qty: 99 }, { id: tc.id, qty: q }, ...extra];
    r = await call("PUT", "/api/orders/" + o.id, { items: all(3) }, wai);
    let e = r.body.order || r.body;
    t("edit: pizza 2 -> 3, the extras follow to 3 whatever the screen sent", r.code === 200 && e.items.filter((i) => i.parent_id).every((k) => k.qty === 3) && e.total === 3 * (L.price + 500), e.items && e.items.map((i) => [i.item_name, i.qty]));
    t("edit: stock follows (the other order holds 60 g, this one now 3 x 60 g)", db.prepare("SELECT qty FROM ingredients WHERE id = ?").get(cheese).qty === 4760, db.prepare("SELECT qty FROM ingredients WHERE id = ?").get(cheese).qty);
    r = await call("PUT", "/api/orders/" + o.id, { items: [{ id: pl.id, qty: 3 }, { id: sc.id, qty: 3 }, { id: tc.id, qty: 3 }] }, wai);
    t("edit: a waiter can not take an extra off (403)", r.code === 403);
    r = await call("PUT", "/api/orders/" + o.id, { items: [{ id: pl.id, qty: 3 }, { id: sc.id, qty: 3 }, { id: tc.id, qty: 3 }] }, cas);
    e = r.body.order || r.body;
    t("edit: the cashier takes Extra Cheese off; cheese goes back to stock", r.code === 200 && !e.items.some((i) => i.item_name === "Extra Cheese") && db.prepare("SELECT qty FROM ingredients WHERE id = ?").get(cheese).qty === 4940, { code: r.code, body: r.body && r.body.error, q: db.prepare("SELECT qty FROM ingredients WHERE id = ?").get(cheese).qty });
    r = await call("PUT", "/api/orders/" + o.id, { items: [{ id: pl.id, qty: 3 }, { id: sc.id, qty: 3 }, { id: tc.id, qty: 3 }, { name: pz.name, size: L.size, qty: 1, extras: [{ name: "Extra Cheese" }] }] }, wai);
    e = r.body.order || r.body;
    const np = (e.items || []).filter((i) => !i.parent_id).pop(), nx = (e.items || []).find((i) => i.parent_id && i.parent_id === (np && np.id));
    t("edit: waiter adds a new pizza with an extra; the kitchen is told with the extra's name", r.code === 200 && np && nx && nx.item_name === "Extra Cheese" && nx.qty === 1 && /ADDED 1x .*\+ Extra Cheese/.test(JSON.stringify(e.kitchen_changes)) && !e.kitchen_changes.some((c) => /^MORE Extra Cheese on/.test(c)), { code: r.code, err: r.body.error, ch: e.kitchen_changes });
    t("edit: total = 3 x (pizza + 300) + (pizza + 200)", e.total === 3 * (L.price + 300) + L.price + 200, e.total);
    r = await call("PUT", "/api/orders/" + o.id, { items: [{ id: sc.id, qty: 3 }, { name: "Cold Drink", size: "Regular", qty: 1 }] }, cas);
    e = r.body.order || r.body;
    t("edit: removing the pizza removes its extras too (even if the screen kept them)", r.code === 200 && !e.items.some((i) => i.id === sc.id), e.items && e.items.map((i) => i.item_name));

    // setting
    t("extras are offered for Pizza by default; manager can change it; Extras itself is never in the list", (await call("GET", "/api/extras-for", null, wai)).body.categories.join() === "Pizza" && (await call("PUT", "/api/extras-for", { categories: "Pizza, Burgers, extras, pizza" }, mgr)).body.categories.join() === "Pizza,Burgers" && (await call("PUT", "/api/extras-for", { categories: "X" }, cas)).code === 403);
    // report
    const day = o.order_date;
    const sum = (await call("GET", `/api/reports/summary?from=${day}&to=${day}`, null, mgr)).body;
    t("reports: extras are counted in sales and appear as their own items", sum && sum.topItems.some((x) => x.name === "Extra Cheese" && x.sales === 200), sum && [day, sum.from, sum.to, sum.orders, sum.topItems]);
  } catch (e) { t("test ran without crashing", false, String(e && e.stack || e)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  try { require("fs").rmSync(kit.tmp, { recursive: true, force: true }); } catch {}
  process.exit(fails ? 1 : 0);
})();
