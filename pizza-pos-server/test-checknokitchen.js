// Step 186: self-test of the "No kitchen login" line in Shop check on a throw-away copy with its own empty database.
// Run:  node test-checknokitchen.js    -> PASS/FAIL lines; exit code 1 if anything fails.
process.env.TZ = "UTC";
const fs = require("fs"), os = require("os"), path = require("path");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-chknk-"));
for (const f of fs.readdirSync(__dirname)) if (f.endsWith(".js") && !f.startsWith("test-")) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
const realLog = console.log; console.log = () => {};
let db, check;
try { db = require(path.join(tmp, "db.js")); check = require(path.join(tmp, "check.js")); } finally { console.log = realLog; }
(async () => {
  try {
    const today = "2026-10-16", s = (v) => check.noKitchenLogin(today, () => v);
    t("kitchen login exists: no line", s({ roles: { manager: 1, cashier: 1, kitchen: 1 }, orders: 20 }) === null);
    t("no cashier yet (fresh set-up): no line", s({ roles: { manager: 1 }, orders: 20 }) === null);
    t("no orders in 7 days: no line", s({ roles: { manager: 1, cashier: 1 }, orders: 0 }) === null);
    let l = s({ roles: { manager: 1, cashier: 2, waiter: 3 }, orders: 20 });
    t("cashier + orders + no kitchen: Check with the order count", l && l.id === "nokitchen" && l.status === "warn" && /^20 orders in the last 7 days/.test(l.detail), l);
    t("1 order: singular", /^1 order in the last 7 days/.test(s({ roles: { cashier: 1 }, orders: 1 }).detail));
    t("never a Problem", s({ roles: { cashier: 1 }, orders: 9999 }).status === "warn");
    t("kitchen count 0 still counts as none", s({ roles: { cashier: 1, kitchen: 0 }, orders: 5 }) !== null);
    t("bad info does not crash", s(null) === null && s({}) === null && s({ roles: null, orders: "x" }) === null && s(undefined) === null);
    t("a failing query gives no line", check.noKitchenLogin(today, () => { throw new Error("x"); }) === null);
    t("bad date gives no line", check.noKitchenLogin("nope", () => ({ roles: { cashier: 1 }, orders: 5 })) === null);
    const rr = check.kitchenLoginInfo(today);
    t("real query on an empty database: no roles or orders, no line", rr && typeof rr.roles === "object" && rr.orders === 0 && check.noKitchenLogin(today) === null, rr);
    const r = await check.run({ today });
    t("real run: Shop check still works, no kitchen-login line", r.checks.length > 5 && !r.checks.find((c) => c.id === "nokitchen"), r.checks.map((c) => c.id));
  } catch (e) { t("test crashed", false, String(e && e.stack || e)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  try { db.close && db.close(); } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})();
