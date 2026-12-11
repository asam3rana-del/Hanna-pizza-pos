// Step 239: self-test (on the REAL server.js, throw-away copy, empty database) that the menu price can not be changed by the screen.
// Run:  node test-orderprice.js      -> PASS/FAIL lines; exit code 1 if anything fails.
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
(async () => {
  let kit;
  try {
    kit = require("./testkit-server");
    const { call, login } = kit;
    const mgr = await login("Owner", "1357");
    const cas = await login("Sara", "2468", "cashier");
    const wai = await login("Ali", "1122", "waiter");
    t("logins made (manager, cashier, waiter)", !!(mgr && cas && wai));
    const menu = (await call("GET", "/api/menu", null, mgr)).body;
    const pz = (menu.items || menu).find((x) => x.prices && x.prices.length > 1);
    const sz = pz.prices[pz.prices.length - 1], real = sz.price;
    const order = (tok, items, extra = {}) => call("POST", "/api/orders", { type: "takeaway", items, ...extra }, tok);

    let r = await order(wai, [{ name: pz.name, size: sz.size, qty: 2, unit_price: 1 }]);
    t("waiter sends Rs 1 for a menu pizza: menu price is used", r.code === 201 && r.body.items[0].unit_price === real && r.body.total === real * 2, r.body);
    r = await order(cas, [{ name: pz.name, size: sz.size, qty: 1, unit_price: real * 10 }]);
    t("a higher price from the screen is ignored too", r.code === 201 && r.body.total === real);
    r = await order(wai, [{ name: "Secret item", size: "Regular", qty: 1, unit_price: 5 }]);
    t("waiter can not add an item that is not on the menu (400, nothing saved)", r.code === 400 && /not on the menu/.test(r.body.error), r.body);
    r = await order(cas, [{ name: "Birthday cake (customer's)", qty: 1, unit_price: 300 }]);
    t("cashier can add a one-off item with a real price", r.code === 201 && r.body.total === 300, r.body);
    t("one-off item without a price / minus price is refused", (await order(cas, [{ name: "X", qty: 1 }])).code === 400 && (await order(cas, [{ name: "X", qty: 1, unit_price: -5 }])).code === 400 && (await order(cas, [{ name: "X", qty: 1, unit_price: "abc" }])).code === 400);
    t("item without a name is refused", (await order(cas, [{ qty: 1, unit_price: 5 }])).code === 400);
    t("quantity 1000 is refused as a typing mistake, 999 is fine", (await order(cas, [{ name: pz.name, size: sz.size, qty: 1000 }])).code === 400 && (await order(cas, [{ name: pz.name, size: sz.size, qty: 999 }])).code === 201);

    // edit
    r = await order(wai, [{ name: pz.name, size: sz.size, qty: 1 }]);
    const id = r.body.id, line = r.body.items[0];
    r = await call("PUT", "/api/orders/" + id, { items: [{ id: line.id, qty: 1 }, { name: pz.name, size: sz.size, qty: 1, unit_price: 1 }] }, wai);
    t("edit: a new menu line also gets the menu price", r.code === 200 && (r.body.order || r.body).total === real * 2, r.body);
    r = await call("PUT", "/api/orders/" + id, { items: [{ id: line.id, qty: 1 }, { name: "Free thing", qty: 1, unit_price: 0 }] }, wai);
    t("edit: waiter can not add a one-off item", r.code === 400);
    const orders = (await call("GET", "/api/orders", null, mgr)).body;
    t("refused orders were not saved", Array.isArray(orders) && orders.length === 5, orders.length);
  } catch (e) { t("test ran without crashing", false, String(e && e.stack || e)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  try { require("fs").rmSync(kit.tmp, { recursive: true, force: true }); } catch {}
  process.exit(fails ? 1 : 0);
})();
