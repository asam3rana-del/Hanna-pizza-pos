// Step 258: self-test of putting extras / crust on a pizza that is ALREADY in an order (edit), and of the line order shown to the kitchen.
// Run:  node test-addextras.js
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
    const cheeseX = await add({ name: "Extra Cheese", category: "Extras", prices: [{ size: "Small", price: 100 }, { size: "Large", price: 200 }] });
    await add({ name: "Olives", category: "Extras", prices: [{ size: "Regular", price: 80 }] });
    const deal = await add({ name: "Deal 2", category: "Deals", prices: [{ size: "Regular", price: 2500 }] });
    await call("PUT", `/api/menu/${deal}/parts`, { parts: [{ item_name: "Fajita", size: "Medium", qty: 1 }] }, mgr);
    await call("PUT", "/api/option-groups", { groups: [{ name: "Crust", categories: "Pizza", choices: "Thin Crust, Pan", required: true, max: 1 }] }, mgr);
    const ing = Number(db.prepare("INSERT INTO ingredients (name, unit, qty, cost) VALUES ('Mozz', 'kg', 10, 1000)").run().lastInsertRowid);
    db.prepare("INSERT INTO recipe_lines (item_id, size, ingredient_id, qty) VALUES (?, 'Large', ?, 0.05)").run(cheeseX, ing);
    const stock = () => Math.round(db.prepare("SELECT qty FROM ingredients WHERE id = ?").get(ing).qty * 1000) / 1000;

    let r = await call("POST", "/api/orders", { type: "takeaway", items: [{ name: "Fajita", size: "Large", qty: 2, extras: [{ name: "Thin Crust" }] }, { name: "Fries", qty: 1 }, { name: "Deal 2", qty: 1, parts: [{ extras: [{ name: "Pan" }] }] }] }, cas);
    const id = r.body.id, start = r.body.subtotal;
    const get = async () => (await call("GET", `/api/orders/${id}`, null, cas)).body;
    let o = await get();
    const pz = o.items.find((i) => i.item_name === "Fajita" && !i.parent_id), thin = o.items.find((i) => i.item_name === "Thin Crust"), fries = o.items.find((i) => i.item_name === "Fries"), dl = o.items.find((i) => i.item_name === "Deal 2");
    const base = () => [{ id: pz.id, qty: 2, note: null }, { id: thin.id, qty: 2 }, { id: fries.id, qty: 1, note: null }, { id: dl.id, qty: 1, note: null }];
    const put = (items, tok = wai) => call("PUT", `/api/orders/${id}`, { items }, tok);

    r = await put([{ ...base()[0], add_extras: [{ name: "Extra Cheese" }] }, ...base().slice(1)]);
    t("waiter puts Extra Cheese on the 2 Large Fajitas already ordered: +2 x 200", r.code === 200 && r.body.subtotal === start + 400, r.body.error || r.body.subtotal);
    o = await get();
    const names = o.items.map((i) => i.item_name);
    t("shown under its pizza (not at the end), even though it was added last", names.indexOf("Extra Cheese") === names.indexOf("Thin Crust") + 1 && names.indexOf("Extra Cheese") < names.indexOf("Fries"), names);
    const xc = o.items.find((i) => i.item_name === "Extra Cheese");
    t("same quantity as the pizza, marked NEW for the kitchen, kitchen told", xc.qty === 2 && xc.fresh === 1 && xc.parent_id === pz.id && /ADDED \+ Extra Cheese on 2x Fajita \(Large\)/.test(JSON.stringify(o.kitchen_changes)), o.kitchen_changes);
    t("stock: 2 x 0.05 kg taken", Math.abs(10 - stock() - 0.1) < 1e-9, stock());
    const slip = printer.kitchenSlip(o, { width: 48 }).toString("latin1");
    t("kitchen slip prints it under the Fajita", /Fajita \(Large\)[\s\S]{0,60}\+ Thin Crust[\s\S]{0,30}\+ Extra Cheese[\s\S]{0,40}Fries/.test(slip), slip.slice(0, 300));

    const withX = () => { const cur = o.items; return [{ id: pz.id, qty: 2, note: null }, { id: thin.id, qty: 2 }, { id: xc.id, qty: 2 }, { id: fries.id, qty: 1, note: null }, { id: dl.id, qty: 1, note: null }]; };
    r = await put([{ ...withX()[0], add_extras: [{ name: "Extra Cheese" }] }, ...withX().slice(1)]);
    t("the same extra twice refused", r.code === 400 && /already on Fajita \(Large\)/.test(r.body.error), r.body);
    r = await put([{ ...withX()[0], add_extras: [{ name: "Pan" }] }, ...withX().slice(1)], cas);
    t("a second crust refused (MUST group allows 1)", r.code === 400 && /only 1 Crust/.test(r.body.error), r.body);
    r = await put([withX()[0], withX()[2], ...withX().slice(3)], cas);
    t("taking the crust off without another refused (it is a MUST)", r.code === 400 && /choose Crust/.test(r.body.error), r.body);
    r = await put([{ ...withX()[0], add_extras: [{ name: "Pan" }] }, withX()[2], ...withX().slice(3)], wai);
    t("waiter can NOT swap the crust (taking one off is a cashier's job)", r.code === 403, r.body);
    r = await put([{ ...withX()[0], add_extras: [{ name: "Pan" }] }, withX()[2], ...withX().slice(3)], cas);
    o = await get();
    t("cashier swaps Thin -> Pan: Thin gone, Pan under the pizza", r.code === 200 && !o.items.some((i) => i.item_name === "Thin Crust") && o.items.find((i) => i.item_name === "Pan" && i.parent_id === pz.id), r.body.error);
    const pan = o.items.find((i) => i.item_name === "Pan" && i.parent_id === pz.id);
    r = await put([{ id: dl.id, qty: 1, note: null, add_extras: [{ name: "Olives" }] }, { id: pz.id, qty: 2, note: null }, { id: pan.id, qty: 2 }, { id: xc.id, qty: 2 }, { id: fries.id, qty: 1, note: null }], cas);
    t("extras on the deal line itself refused", r.code === 400 && /deal Deal 2 itself/.test(r.body.error), r.body);
    r = await put([{ id: pz.id, qty: 3, note: null }, { id: pan.id, qty: 3 }, { id: xc.id, qty: 3 }, { id: fries.id, qty: 1, note: null }, { id: dl.id, qty: 1, note: null }], cas);
    o = await get();
    t("pizza 2 -> 3: the added cheese follows (x3), stock 0.15", r.code === 200 && o.items.find((i) => i.item_name === "Extra Cheese").qty === 3 && Math.abs(10 - stock() - 0.15) < 1e-9, [r.body.error, stock()]);
    const r2 = await call("PUT", `/api/orders/${id}`, { items: [{ id: o.items.find((i) => i.item_name === "Fries").id, qty: 1, note: null, add_extras: [{ name: "Olives" }] }, { id: pz.id, qty: 3, note: null }, { id: pan.id, qty: 3 }, { id: xc.id, qty: 3 }, { id: dl.id, qty: 1, note: null }] }, cas);
    t("Olives on Fries (no crust group for Sides): accepted like on a new line, +80", r2.code === 200 && r2.body.subtotal === r.body.subtotal + 80, [r2.body.error, r2.body.subtotal, r.body.subtotal]);
    t("deal's own pizza line keeps its Pan under it (tree order)", (() => { const it = o.items.map((i) => i.item_name); const d = it.indexOf("Deal 2"); return it[d + 1] === "Fajita" && it[d + 2] === "Pan"; })(), o.items.map((i) => i.item_name));
  } catch (e) { t("test ran without crashing", false, String(e && e.stack || e)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  process.exit(fails ? 1 : 0);
})();
