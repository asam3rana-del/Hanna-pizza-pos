// Step 256: self-test of "must choose" groups (Crust: Thin / Pan / Stuffed) on the real server.js (throw-away copy).
// Run:  node test-options.js
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
(async () => {
  try {
    const { call, login, tmp } = require("./testkit-server");
    const db = require(require("path").join(tmp, "db.js"));
    const mgr = await login("Owner", "135790"), cas = await login("Sara", "2468", "cashier"), wai = await login("Ali", "1122", "waiter");
    const add = async (b) => (await call("POST", "/api/menu", b, mgr)).body.id;
    await add({ name: "Thin Crust", category: "Extras", prices: [{ size: "Regular", price: 0 }] });
    await add({ name: "Pan", category: "Extras", prices: [{ size: "Regular", price: 0 }] });
    await add({ name: "Stuffed Crust", category: "Extras", prices: [{ size: "Medium", price: 200 }, { size: "Large", price: 300 }] });
    await add({ name: "Mild", category: "Extras", prices: [{ size: "Regular", price: 0 }] });
    await add({ name: "Hot", category: "Extras", prices: [{ size: "Regular", price: 0 }] });
    await add({ name: "Extra Cheese", category: "Extras", prices: [{ size: "Regular", price: 150 }] });
    await add({ name: "Zinger Burger", category: "Burgers", prices: [{ size: "Regular", price: 500 }] });
    const deal = await add({ name: "Deal 2", category: "Deals", prices: [{ size: "Regular", price: 2500 }] });
    await call("PUT", `/api/menu/${deal}/parts`, { parts: [{ category: "Pizza", size: "Medium", qty: 2 }] }, mgr);
    const put = (groups, tok = mgr) => call("PUT", "/api/option-groups", { groups }, tok);
    const crust = { name: "Crust", categories: "Pizza", choices: "Thin Crust, Pan, Stuffed Crust", required: true, max: 1, default: "Pan" };
    const spice = { name: "Spice", categories: ["Pizza", "Burgers"], choices: ["Mild", "Hot"], required: false, max: 1 };

    t("no groups at first", (await call("GET", "/api/option-groups", null, cas)).body.groups.length === 0);
    t("only the manager sets groups", (await put([crust], cas)).code === 403);
    const bad = async (g, re) => { const r = await put(g); return r.code === 400 && re.test(r.body.error); };
    t("refused: no name / no category / a choice that is not an Extras item / 1 choice / max too big / same choice in 2 groups / ready-pick not a choice / same name twice",
      await bad([{ ...crust, name: "" }], /name/) && await bad([{ ...crust, categories: "" }], /category/) && await bad([{ ...crust, choices: "Thin Crust, Fries" }], /not an item in the category Extras/)
      && await bad([{ ...crust, choices: "Pan", default: undefined }], /at least 2/) && await bad([{ ...crust, max: 4 }], /1 to 3/) && await bad([crust, { ...spice, choices: "Mild, Pan" }], /already in the group Crust/)
      && await bad([{ ...crust, default: "Hot" }], /ready-picked/) && await bad([crust, { ...spice, name: "crust" }], /twice/));
    let r = await put([crust, spice]);
    t("saved: names as on the menu, any capital letters", r.code === 200 && r.body.groups.length === 2 && r.body.groups[0].choices.join() === "Thin Crust,Pan,Stuffed Crust" && r.body.groups[0].default === "Pan", r.body);
    t("anyone logged in can read them (the cashier screen)", (await call("GET", "/api/option-groups", null, wai)).body.groups[1].name === "Spice");

    const order = (items, tok = cas) => call("POST", "/api/orders", { type: "takeaway", items }, tok);
    r = await order([{ name: "Fajita", size: "Large", qty: 1 }]);
    t("pizza with NO crust refused, the message names the group and choices", r.code === 400 && /Fajita \(Large\): choose Crust \(Thin Crust \/ Pan \/ Stuffed Crust\)/.test(r.body.error), r.body);
    r = await order([{ name: "Fajita", size: "Large", qty: 1, extras: [{ name: "Thin Crust" }, { name: "Pan" }] }]);
    t("two crusts refused", r.code === 400 && /only 1 Crust/.test(r.body.error), r.body);
    r = await order([{ name: "Zinger Burger", qty: 1, extras: [{ name: "Thin Crust" }] }]);
    t("a pizza crust on a burger refused", r.code === 400 && /not a choice for Burgers/.test(r.body.error), r.body);
    r = await order([{ name: "Fajita", size: "Large", qty: 2, extras: [{ name: "Stuffed Crust" }, { name: "Hot" }, { name: "Extra Cheese" }] }, { name: "Zinger Burger", qty: 1 }], wai);
    t("Stuffed (Large +300) + Hot (free) + Extra Cheese: taken by a waiter; spice not required, burger with nothing is fine", r.code === 201 && r.body.subtotal === 2 * (1500 + 300 + 0 + 150) + 500, r.body.error || r.body.subtotal);
    const oid = r.body.id;
    const lines = db.prepare("SELECT item_name, qty, unit_price, parent_id FROM order_items WHERE order_id = ? ORDER BY id").all(oid);
    t("each choice is a line under the pizza, same quantity (stock and cost as extras)", lines.filter((l) => l.parent_id).length === 3 && lines.find((l) => l.item_name === "Stuffed Crust").qty === 2, lines);
    r = await order([{ half: ["Fajita", "Chicken Tikka"], size: "Medium", qty: 1 }]);
    t("half & half also needs its crust", r.code === 400 && /Half & Half \(Medium\): choose Crust/.test(r.body.error), r.body);
    t("half & half with Pan: ok", (await order([{ half: ["Fajita", "Chicken Tikka"], size: "Medium", qty: 1, extras: [{ name: "Pan" }] }])).code === 201);
    const pz = db.prepare("SELECT name FROM menu_items WHERE category = 'Pizza' AND active = 1 LIMIT 2").all().map((x) => x.name);
    t("Step 257: a deal's pizzas also need their crust", (await order([{ name: "Deal 2", qty: 1, parts: pz }])).code === 400
      && (await order([{ name: "Deal 2", qty: 1, parts: pz.map((n) => ({ name: n, extras: [{ name: "Pan" }] })) }])).code === 201);

    // editing: old lines are not checked again; a NEW pizza is
    const cur = (await call("GET", `/api/orders/${oid}`, null, cas)).body;
    const keep = cur.items.map((i) => ({ id: i.id, qty: i.qty, note: i.note }));
    r = await call("PUT", `/api/orders/${oid}`, { items: [...keep, { name: "Cheese Lover", size: "Small", qty: 1 }] }, cas);
    t("edit: adding a pizza without crust refused", r.code === 400 && /Cheese Lover \(Small\): choose Crust/.test(r.body.error), r.body);
    r = await call("PUT", `/api/orders/${oid}`, { items: [...keep, { name: "Cheese Lover", size: "Small", qty: 1, extras: [{ name: "Thin Crust" }] }] }, cas);
    t("edit: with Thin Crust ok; old lines kept as they were", r.code === 200 && r.body.items.filter((i) => i.item_name === "Stuffed Crust").length === 1, r.body.error);

    // a group whose choices are all hidden from the menu does not block orders
    const hide = (nm, on) => db.prepare("UPDATE menu_items SET active = ? WHERE name = ?").run(on ? 1 : 0, nm);
    ["Thin Crust", "Pan", "Stuffed Crust"].forEach((x) => hide(x, false));
    t("all crusts hidden from the menu -> the pizza can still be sold", (await order([{ name: "Fajita", size: "Small", qty: 1 }])).code === 201);
    hide("Thin Crust", true);
    t("one crust back -> required again", (await order([{ name: "Fajita", size: "Small", qty: 1 }])).code === 400);
    hide("Pan", true); hide("Stuffed Crust", true);
    // a group removed / changed: orders work again without it
    await put([spice]);
    t("Crust group removed -> pizza without crust is fine again", (await order([{ name: "Fajita", size: "Small", qty: 1 }])).code === 201);
    t("Thin Crust is now a normal extra again", (await order([{ name: "Fajita", size: "Small", qty: 1, extras: [{ name: "Thin Crust" }] }])).code === 201);
    t("every change written in the activity log", db.prepare("SELECT COUNT(*) n FROM audit_log WHERE action = 'menu.optionGroups'").get().n === 2);
  } catch (e) { t("test ran without crashing", false, String(e && e.stack || e)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  process.exit(fails ? 1 : 0);
})();
