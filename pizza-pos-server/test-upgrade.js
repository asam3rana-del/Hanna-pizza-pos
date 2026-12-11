// Step 254: UPGRADE test. The databases in test-fixtures/ were made by OLD versions of this program (Step 142 and Step 158) with
// a real day of work: 4 staff (Owner 135790 manager, Sara 2468 cashier, Ali 1122 waiter, Cook 1111 kitchen), a dine-in order that was
// changed and paid in cash, a takeaway with a discount paid by card, a delivery delivered by rider Bilal (cash not handed in), a
// cancelled order, a Rs 400 cash-out, stock "Cheese" with a recipe on Fajita Large, and that day CLOSED (it is "yesterday").
// The NEW program starts on a copy of each one: nothing may be lost, the old day must add up the same, and the new features must work.
// Run:  node test-upgrade.js
const { spawnSync } = require("child_process"), fs = require("fs"), path = require("path");
if (process.argv[2] !== "--one") {
  const dir = path.join(__dirname, "test-fixtures");
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /^old-.*\.db$/.test(f)).sort() : [];
  let fails = 0;
  if (!files.length) { console.log("FAIL no old databases in test-fixtures/"); process.exit(1); }
  for (const f of files) {
    const r = spawnSync(process.execPath, ["--no-warnings", __filename, "--one", path.join(dir, f)], { encoding: "utf8", env: { ...process.env, PPOS_TEST_DB: path.join(dir, f) } });
    for (const line of String(r.stdout).split("\n")) if (/^(PASS|FAIL) /.test(line)) { console.log(line.replace(/^(PASS|FAIL) /, `$1 [${f}] `)); if (line.startsWith("FAIL")) fails++; }
    if (r.status !== 0 && !/FAIL/.test(r.stdout)) { console.log(`FAIL [${f}] crashed: ${String(r.stderr).slice(0, 400)}`); fails++; }
  }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  process.exit(fails ? 1 : 0);
}

const fixture = process.argv[3];
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
(async () => {
  let kit;
  try {
    // what the OLD database holds, read before the new program touches it
    const { DatabaseSync } = require("node:sqlite");
    const old = new DatabaseSync(fixture, { readOnly: true });
    const before = { orders: old.prepare("SELECT id, order_no, order_date, type, status, subtotal, discount, total, paid FROM orders ORDER BY id").all(),
      items: old.prepare("SELECT COUNT(*) n FROM order_items").get().n, staff: old.prepare("SELECT COUNT(*) n FROM staff").get().n,
      day: old.prepare("SELECT * FROM cash_days").get(), cheese: old.prepare("SELECT qty FROM ingredients WHERE name = 'Cheese'").get().qty,
      tables: old.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE type = 'table'").get().n };
    old.close();

    kit = require("./testkit-server");
    const { call, tmp } = kit;
    const db = require(path.join(tmp, "db.js"));
    t("the new program starts on the old database", true);
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name);
    t(`new tables are added (old had ${before.tables}, now ${tables.length})`, ["order_events", "deal_parts", "attendance", "leaves", "promos", "loyalty_rewards", "fuel_payments", "monthly_bills"].every((x) => tables.includes(x)), tables);
    const login = async (name, pin) => { const st = db.prepare("SELECT id FROM staff WHERE name = ?").get(name); return (await call("POST", "/api/auth/login", { staff_id: st.id, pin })).body.token; };
    const mgr = await login("Owner", "135790"), cas = await login("Sara", "2468"), wai = await login("Ali", "1122"), cook = await login("Cook", "1111");
    t("all 4 old staff log in with their old PINs", !!(mgr && cas && wai && cook));
    const setupNeeded = (await call("GET", "/api/auth/status")).body.setupNeeded;
    t("no 'first setup' screen again", setupNeeded === false);

    const after = db.prepare("SELECT id, order_no, order_date, type, status, subtotal, discount, total, paid FROM orders ORDER BY id").all();
    t("every old order is there with the same money", JSON.stringify(after) === JSON.stringify(before.orders), { before: before.orders, after });
    t("old order lines all there", db.prepare("SELECT COUNT(*) n FROM order_items").get().n === before.items);
    const y = before.day.date;
    const list = (await call("GET", "/api/orders?date=" + y, null, mgr)).body;
    t("old day's orders open in the order list", Array.isArray(list) && list.length === before.orders.length, list);
    const one = (await call("GET", "/api/orders/" + before.orders[0].id, null, cas)).body;
    t("an old order reads fine (items, no extras / deal parts)", one.items && one.items.length >= 2 && one.items.every((i) => !i.parent_id), one.items);

    const z = (await call("GET", "/api/cash/zreport?date=" + y, null, mgr)).body;
    t("old closed day: Z report is Z #1 with the same expected / counted cash", z.kind === "Z" && z.zNo === 1 && z.drawer.expected === before.day.expected_cash && z.drawer.counted === before.day.counted_cash, { z: z.drawer, day: before.day });
    const live = before.orders.filter((o) => o.status !== "cancelled");
    t("old day: sales add up (cancelled one left out)", z.sales.orders === live.length && z.sales.sales === live.reduce((a, o) => a + o.total, 0) && z.sales.cancelled.orders === 1, z.sales);
    t("old rider cash not handed in shows", z.riders.notHandedIn.length === 1 && z.riders.notHandedIn[0].rider === "Bilal");
    const tl = (await call("GET", `/api/orders/${before.orders[0].id}/timeline`, null, cas)).body;
    t("old order's tracking story rebuilt from the kept times", tl.fromEvents === false && tl.steps.some((s) => s.kind === "created") && tl.steps.some((s) => s.kind === "paid"), tl.steps);
    const link = (await call("GET", `/api/orders/${before.orders[0].id}/track-link`, null, cas)).body;
    t("old order gets a tracking code when asked", /^[a-z0-9]{12}$/.test(link.code));
    const sum = (await call("GET", `/api/reports/summary?from=${y}&to=${y}`, null, mgr)).body;
    t("reports for the old day work", sum.orders === live.length && sum.itemProfit && Array.isArray(sum.itemProfit.items));
    const chk = await call("GET", "/api/check", null, mgr);
    t("Shop check runs on the old data: every line has a status, none says it broke", chk.code === 200 && chk.body.checks.length >= 15 && chk.body.checks.every((c) => c.id && ["ok", "warn", "bad"].includes(c.status) && !/error|failed to|cannot read/i.test(c.detail || "")), { code: chk.code, lines: chk.body.checks && chk.body.checks.filter((c) => /error|failed to|cannot read/i.test(c.detail || "")) });
    const lk = (await call("GET", "/api/customers/lookup?phone=0300-1234567", null, cas)).body;
    t("old customer is found by phone", lk.found === true && lk.orders === 1);

    // new features on the old data
    await call("POST", "/api/cash/open", { opening_cash: 2000 }, cas);
    await call("POST", "/api/menu", { name: "Extra Cheese", category: "Extras", prices: [{ size: "Large", price: 200 }] }, mgr);
    let r = await call("POST", "/api/orders", { type: "takeaway", items: [{ name: "Fajita", size: "Large", qty: 1, extras: [{ name: "Extra Cheese" }] }, { half: ["Fajita", "Chicken Tikka"], size: "Large", qty: 1 }] }, wai);
    t("new order with an extra and a half & half on the old data", r.code === 201 && r.body.items.some((i) => i.parent_id && i.item_name === "Extra Cheese") && r.body.items.filter((i) => i.part).length === 2, r.body.error || r.body.items);
    const cheese = db.prepare("SELECT qty FROM ingredients WHERE name = 'Cheese'").get().qty;
    t("old recipe still takes stock (Fajita Large 150 g + half of it 75 g)", Math.abs(before.cheese - cheese - 225) < 0.001, { before: before.cheese, now: cheese });
    const bil = db.prepare("SELECT id FROM riders WHERE name = 'Bilal'").get();
    const add = await call("POST", "/api/staff", { name: "Bilal", pin: "3344", role: "rider" }, mgr);
    const rtok = (await call("POST", "/api/auth/login", { staff_id: add.body.id, pin: "3344" })).body.token;
    const me = (await call("GET", "/api/rider/me", null, rtok)).body;
    t("old rider Bilal gets his own login, joined to the old rider record", me.rider && me.rider.id === bil.id && db.prepare("SELECT COUNT(*) n FROM riders WHERE name = 'Bilal'").get().n === 1, me);
    t("old staff clock in", (await call("POST", "/api/attendance/punch", { staff_id: db.prepare("SELECT id FROM staff WHERE name = 'Cook'").get().id, pin: "1111" }, cas)).code === 201);
    t("promo code works on the old data", (await call("POST", "/api/promos", { code: "TEST10", kind: "percent", value: 10 }, mgr)).code === 201 && (await call("POST", `/api/orders/${r.body.id}/promo`, { code: "TEST10" }, cas)).code === 200);
    t("backup of the upgraded database works", (await call("POST", "/api/backup/run", {}, mgr)).code === 200);
    const ic = db.prepare("PRAGMA integrity_check").get();
    t("database integrity check: ok", Object.values(ic)[0] === "ok", ic);
  } catch (e) { t("test ran without crashing", false, String(e && e.stack || e)); }
  try { fs.rmSync(kit.tmp, { recursive: true, force: true }); } catch {}
  process.exit(fails ? 1 : 0);
})();
