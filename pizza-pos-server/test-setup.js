// Step 253: self-test of the shop setup list and the menu import (REAL server.js, throw-away copy, empty database).
// Run:  node test-setup.js
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
(async () => {
  let kit;
  try {
    kit = require("./testkit-server");
    const { call, login } = kit;
    const mgr = await login("Owner", "135790"), cas = await login("Sara", "2468", "cashier");
    let s = (await call("GET", "/api/setup", null, mgr)).body;
    const step = (id) => s.steps.find((x) => x.id === id);
    t("fresh shop: setup list, shop details / menu / printers not done", s.total === 7 && !step("shop").done && !step("menu").done && !step("printers").done && /demo/.test(step("menu").text), s.steps.map((x) => x.id + ":" + x.done));
    t("staff step done (a cashier exists); only the manager sees setup", step("staff").done && (await call("GET", "/api/setup", null, cas)).code === 403);

    // Excel paste (tabs) with a header, sizes on separate rows, Rs and thousands commas, Urdu name
    const excel = "Name\tCategory\tSize\tPrice\tUrdu\nTikka Pizza\tPizza\tSmall\t650\tتکہ پیزا\nTikka Pizza\tPizza\tMedium\tRs 1,050\t\nTikka Pizza\tPizza\tLarge\t1,450\t\nZinger Burger\tBurgers\t480\n\nMint Margarita\tDrinks\t350";
    let r = await call("POST", "/api/menu/import", { text: excel, dryRun: true }, mgr);
    t("preview (nothing saved): 3 items, Tikka with 3 sizes and the Urdu name, 'Rs 1,050' read as 1050", r.code === 200 && r.body.items.length === 3 && r.body.items[0].prices.length === 3 && r.body.items[0].prices[1].price === 1050 && r.body.items[0].name_ur === "تکہ پیزا" && r.body.items.every((i) => i.action === "add"), r.body);
    t("one-size rows (Name, Category, Price) become 'Regular'", r.body.items.find((i) => i.name === "Zinger Burger").prices[0].size === "Regular");
    t("preview saved nothing", !(await call("GET", "/api/menu", null, mgr)).body.some((m) => m.name === "Tikka Pizza"));
    r = await call("POST", "/api/menu/import", { text: excel }, mgr);
    t("import: 3 added", r.code === 201 && r.body.added === 3 && r.body.updated === 0);
    let menu = (await call("GET", "/api/menu", null, mgr)).body;
    t("on the menu with prices", menu.find((m) => m.name === "Tikka Pizza").prices.find((p) => p.size === "Large").price === 1450 && menu.find((m) => m.name === "Mint Margarita").category === "Drinks");

    // CSV with quotes, update an existing item (new prices replace old sizes)
    r = await call("POST", "/api/menu/import", { text: 'tikka pizza,Pizza,Small,700\n"Pizza, Family Size",Pizza,Large,2200' }, mgr);
    menu = (await call("GET", "/api/menu", null, mgr)).body;
    t("CSV with a comma inside quotes; existing item (any case) updated: only the new size remains", r.body.updated === 1 && r.body.added === 1 && menu.find((m) => m.name === "Tikka Pizza").prices.length === 1 && menu.find((m) => m.name === "Tikka Pizza").prices[0].price === 700 && menu.some((m) => m.name === "Pizza, Family Size"));

    // mistakes: all or nothing, line numbers
    r = await call("POST", "/api/menu/import", { text: "Good Item,Sides,200\nBad Price,Sides,Small,abc\nTwice,Sides,Small,100\nTwice,Sides,small,120\nNoCat,,100\nOther,Sides,100\nOther,Drinks,Large,90" }, mgr);
    const lines = (r.body.errors || []).map((e) => e.line);
    t("mistakes refused (400), nothing saved, each with its line: 2 (not a number), 4 (size twice), 5 (no category), 7 (other category)", r.code === 400 && JSON.stringify(lines) === "[2,4,5,7]" && !(await call("GET", "/api/menu", null, mgr)).body.some((m) => m.name === "Good Item"), r.body.errors);
    t("a word in the price column says so plainly", /Price "abc" is not a number/.test((await call("POST", "/api/menu/import", { text: "Tikka,Pizza,Large,abc" }, mgr)).body.errors[0].error));
    t("empty paste refused", (await call("POST", "/api/menu/import", { text: "  \n " }, mgr)).code === 400);
    t("only the manager imports", (await call("POST", "/api/menu/import", { text: "A,B,1" }, cas)).code === 403);

    // demo items
    r = await call("POST", "/api/setup/hide-demo", {}, mgr);
    menu = (await call("GET", "/api/menu", null, mgr)).body;
    t("hide demo: the 6 demo items hidden, own items stay", r.body.hidden === 6 && !menu.some((m) => m.name === "Fajita") && menu.some((m) => m.name === "Tikka Pizza"));
    await call("PUT", "/api/settings/printers", { shopName: "Roma Pizza", shopPhone: "0300-1112223", shopAddress: "Main Bazar, Bhikhi", kitchen: { ip: "192.168.1.50" }, receipt: { ip: "192.168.1.51" } }, mgr);
    s = (await call("GET", "/api/setup", null, mgr)).body;
    t("after: shop details, menu and printers done", step("shop").done && step("menu").done && step("printers").done && s.shop.shopName === "Roma Pizza", s.steps.map((x) => x.id + ":" + x.done));
    t("license step shows the trial", /trial/i.test(step("license").text) && !step("license").done);
  } catch (e) { t("test ran without crashing", false, String(e && e.stack || e)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  try { require("fs").rmSync(kit.tmp, { recursive: true, force: true }); } catch {}
  process.exit(fails ? 1 : 0);
})();
