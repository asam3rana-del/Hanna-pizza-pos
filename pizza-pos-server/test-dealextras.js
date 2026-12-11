// Step 257: self-test of crust / extras on the pizzas INSIDE a deal (real server.js, throw-away copy).
// Run:  node test-dealextras.js
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
(async () => {
  try {
    const { call, login, tmp } = require("./testkit-server");
    const path = require("path"), db = require(path.join(tmp, "db.js")), printer = require(path.join(tmp, "printer.js"));
    const mgr = await login("Owner", "135790"), cas = await login("Sara", "2468", "cashier"), wai = await login("Ali", "1122", "waiter");
    const add = async (b) => (await call("POST", "/api/menu", b, mgr)).body.id;
    await add({ name: "Thin Crust", category: "Extras", prices: [{ size: "Regular", price: 0 }] });
    await add({ name: "Pan", category: "Extras", prices: [{ size: "Regular", price: 0 }] });
    const stuffed = await add({ name: "Stuffed Crust", category: "Extras", prices: [{ size: "Medium", price: 200 }, { size: "Large", price: 300 }] });
    await add({ name: "Extra Cheese", category: "Extras", prices: [{ size: "Regular", price: 150 }] });
    await add({ name: "1.5L Drink", category: "Sides & Drinks", prices: [{ size: "Regular", price: 220 }] });
    const deal = await add({ name: "Deal 2", category: "Deals", prices: [{ size: "Regular", price: 2500 }] });
    await call("PUT", `/api/menu/${deal}/parts`, { parts: [{ category: "Pizza", size: "Medium", qty: 2 }, { item_name: "1.5L Drink", size: "Regular", qty: 1 }] }, mgr);
    const fixed = await add({ name: "Solo Deal", category: "Deals", prices: [{ size: "Regular", price: 1200 }] });
    await call("PUT", `/api/menu/${fixed}/parts`, { parts: [{ item_name: "Fajita", size: "Medium", qty: 1 }, { item_name: "1.5L Drink", size: "Regular", qty: 1 }] }, mgr);
    await call("PUT", "/api/option-groups", { groups: [{ name: "Crust", categories: "Pizza", choices: "Thin Crust, Pan, Stuffed Crust", required: true, max: 1 }] }, mgr);
    // stock: Stuffed Crust (Medium) uses 0.1 kg cheese
    const cheese = Number(db.prepare("INSERT INTO ingredients (name, unit, qty, cost) VALUES ('Mozzarella', 'kg', 10, 1000)").run().lastInsertRowid);
    db.prepare("INSERT INTO recipe_lines (item_id, size, ingredient_id, qty) VALUES (?, 'Medium', ?, 0.1)").run(stuffed, cheese);
    const qtyOf = () => Math.round(db.prepare("SELECT qty FROM ingredients WHERE id = ?").get(cheese).qty * 1000) / 1000;

    const order = (items, tok = cas) => call("POST", "/api/orders", { type: "takeaway", items }, tok);
    const lines = (id) => db.prepare("SELECT id, item_name, size, qty, unit_price, line_total, parent_id, part FROM order_items WHERE order_id = ? ORDER BY id").all(id);
    let r = await order([{ name: "Deal 2", qty: 1, parts: ["Fajita", "Chicken Tikka", "1.5L Drink"] }]);
    t("deal pizzas without crust refused, the message says which pizza", r.code === 400 && /Fajita \(Medium\) in Deal 2: choose Crust/.test(r.body.error), r.body);
    r = await order([{ name: "Deal 2", qty: 1, parts: [{ name: "Fajita", extras: [{ name: "Thin Crust" }, { name: "Pan" }] }, { name: "Chicken Tikka", extras: [{ name: "Pan" }] }] }]);
    t("two crusts on one deal pizza refused", r.code === 400 && /only 1 Crust/.test(r.body.error), r.body);
    r = await order([{ name: "Deal 2", qty: 1, parts: [{ name: "Fajita", extras: [{ name: "Gold Leaf" }] }, "Chicken Tikka"] }]);
    t("unknown extra refused", r.code === 400 && /not an extra/.test(r.body.error), r.body);

    const before = qtyOf();
    r = await order([{ name: "Deal 2", qty: 1, parts: [{ name: "Fajita", extras: [{ name: "Thin Crust" }] }, { name: "Chicken Tikka", extras: [{ name: "Stuffed Crust" }, { name: "Extra Cheese" }] }] }], wai);
    t("deal with Thin + (Stuffed 200 + Extra Cheese 150): price 2500 + 350", r.code === 201 && r.body.subtotal === 2850, r.body.error || r.body.subtotal);
    const o1 = r.body.id; let L = lines(o1);
    const fa = L.find((l) => l.item_name === "Fajita"), ct = L.find((l) => l.item_name === "Chicken Tikka");
    t("each crust / extra sits under ITS pizza (not under the deal), priced, same quantity as the pizza",
      L.find((l) => l.item_name === "Thin Crust").parent_id === fa.id && L.find((l) => l.item_name === "Stuffed Crust").parent_id === ct.id && L.find((l) => l.item_name === "Extra Cheese").parent_id === ct.id
      && L.find((l) => l.item_name === "Stuffed Crust").line_total === 200 && L.find((l) => l.item_name === "Stuffed Crust").part === 0, L);
    t("lines in kitchen order: pizza, then its crust; next pizza, then its things", L.map((l) => l.item_name).join(",") === "Deal 2,Fajita,Thin Crust,Chicken Tikka,Stuffed Crust,Extra Cheese,1.5L Drink", L.map((l) => l.item_name));
    t("stock: Stuffed Crust's recipe taken off (0.1 kg)", Math.abs(before - qtyOf() - 0.1) < 1e-9, [before, qtyOf()]);
    const full = (await call("GET", `/api/orders/${o1}`, null, cas)).body;
    const slip = printer.kitchenSlip(full, { width: 48 }).toString("latin1");
    t("kitchen slip: '- Fajita (Medium)' then '+ Thin Crust' a step further in", /    - 1 x Fajita \(Medium\)[\s\S]{0,20}      \+ Thin Crust/.test(slip) && /      \+ Stuffed Crust/.test(slip), slip.slice(0, 400));
    const bill = printer.receiptSlip(full, { width: 48 }).toString("latin1");
    t("bill shows Stuffed Crust with its price", /\+ Stuffed Crust[\s\S]{0,60}200/.test(bill));

    // same pizza in both places: different crusts = 2 lines; same crust = 1 line x2
    r = await order([{ name: "Deal 2", qty: 2, parts: [{ name: "Fajita", extras: [{ name: "Pan" }] }, { name: "Fajita", extras: [{ name: "Pan" }] }] }]);
    L = lines(r.body.id);
    t("2 deals, both pizzas Fajita + Pan: one Fajita line x4 and Pan x4", r.code === 201 && L.filter((l) => l.item_name === "Fajita").length === 1 && L.find((l) => l.item_name === "Fajita").qty === 4 && L.find((l) => l.item_name === "Pan").qty === 4, L);
    r = await order([{ name: "Deal 2", qty: 1, parts: [{ name: "Fajita", extras: [{ name: "Pan" }] }, { name: "Fajita", extras: [{ name: "Stuffed Crust" }] }] }]);
    L = lines(r.body.id);
    t("Fajita Pan + Fajita Stuffed: two Fajita lines, each with its crust; price 2700", r.code === 201 && L.filter((l) => l.item_name === "Fajita").length === 2 && r.body.subtotal === 2700, L);
    r = await order([{ name: "Solo Deal", qty: 1, parts: [{ extras: [{ name: "Thin Crust" }] }] }]);
    t("a deal with a FIXED pizza can have its crust too", r.code === 201 && lines(r.body.id).some((l) => l.item_name === "Thin Crust"), r.body.error);
    t("a fixed-pizza deal without crust refused", (await order([{ name: "Solo Deal", qty: 1 }])).code === 400);

    // editing: the deal quantity changes -> crusts follow; the kitchen gets one line, not one per crust
    const cur = (await call("GET", `/api/orders/${o1}`, null, cas)).body, dl = cur.items.find((i) => i.item_name === "Deal 2");
    r = await call("PUT", `/api/orders/${o1}`, { items: [{ id: dl.id, qty: 3, note: null }] }, cas);
    L = lines(o1);
    t("deal 1 -> 3: crusts and extras follow (x3), total 3 x 2850", r.code === 200 && L.find((l) => l.item_name === "Stuffed Crust").qty === 3 && L.find((l) => l.item_name === "Thin Crust").qty === 3 && r.body.subtotal === 8550, r.body.error || L);
    const kc = db.prepare("SELECT kitchen_changes FROM orders WHERE id = ?").get(o1).kitchen_changes;
    t("kitchen change: one line for the deal, naming the crusts", /MORE 1x?.*Deal 2|MORE Deal 2/.test(kc) && !/Stuffed Crust on/.test(kc) && /Fajita \(Medium\) \+ Thin Crust/.test(kc), kc);
    t("stock follows: 0.3 kg taken for 3 stuffed crusts (+0.1 for the other order's stuffed crust)", Math.abs(before - qtyOf() - 0.4) < 1e-9, [before, qtyOf()]);
    r = await call("PUT", `/api/orders/${o1}`, { items: [{ id: dl.id, qty: 3, note: "extra spicy" }] }, cas);
    t("editing the deal's note keeps its crusts", r.code === 200 && lines(o1).filter((l) => l.parent_id && !l.part).length === 3, lines(o1));
    r = await call("PUT", `/api/orders/${o1}`, { items: [{ name: "Fries", size: "Regular", qty: 1 }] }, cas);
    L = lines(o1);
    t("deal removed: its pizzas AND their crusts gone, stock given back", r.code === 200 && !L.some((l) => ["Fajita", "Thin Crust", "Stuffed Crust", "Extra Cheese"].includes(l.item_name)) && Math.abs(before - qtyOf() - 0.1) < 1e-9, [L.map((l) => l.item_name), qtyOf()]);
  } catch (e) { t("test ran without crashing", false, String(e && e.stack || e)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  process.exit(fails ? 1 : 0);
})();
