// Step 198: self-test of the "Discounted orders" line in Shop check on a throw-away copy with its own empty database.
// Run:  node test-checkdiscountedorders.js    -> PASS/FAIL lines; exit code 1 if anything fails.
process.env.TZ = "UTC";
const fs = require("fs"), os = require("os"), path = require("path");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-chkdo-"));
for (const f of fs.readdirSync(__dirname)) if (f.endsWith(".js") && !f.startsWith("test-")) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
const realLog = console.log; console.log = () => {};
let db, check;
try { db = require(path.join(tmp, "db.js")); check = require(path.join(tmp, "check.js")); } finally { console.log = realLog; }
(async () => {
  try {
    const today = "2026-10-16", s = (rows) => check.discountedOrders(today, () => rows);
    t("no rows: no line", s([]) === null);
    t("under 20 orders: too few to judge, no line", s([{ total: 19, discounted: 19 }]) === null);
    t("no discounted orders: no line", s([{ total: 100, discounted: 0 }]) === null);
    t("39%: no line", s([{ total: 100, discounted: 39 }]) === null);
    let l = s([{ total: 100, discounted: 40 }]);
    t("40%: Check with counts and percent", l && l.id === "discountedorders" && l.status === "warn" && /40 of 100 orders \(40%\)/.test(l.detail), l);
    t("59% is still Check", s([{ total: 100, discounted: 59 }]).status === "warn");
    t("60% is Problem", s([{ total: 100, discounted: 60 }]).status === "bad");
    t("a single row object (not a list) works", s({ total: 50, discounted: 25 }).status === "warn");
    t("several rows are added up", s([{ total: 60, discounted: 20 }, { total: 40, discounted: 20 }]).status === "warn");
    t("null values do not crash", s([{ total: null, discounted: null }]) === null);
    t("impossible numbers (discounted > total) give no line", s({ total: 30, discounted: 40 }) === null);
    t("bad rows do not crash", s([null, {}, { total: "x" }]) === null);
    t("a failing query gives no line", check.discountedOrders(today, () => { throw new Error("x"); }) === null);
    t("bad date gives no line", check.discountedOrders("nope", () => [{ total: 100, discounted: 50 }]) === null);
    const rr = check.discountedOrderRows(today);
    t("real query on an empty database: no orders", Array.isArray(rr) && !(Number(rr[0].total) > 0), rr);
    const r = await check.run({ today });
    t("real run: Shop check still works, no discounted-orders line", r.checks.length > 5 && !r.checks.find((c) => c.id === "discountedorders"), r.checks.map((c) => c.id));
  } catch (e) { t("test crashed", false, String(e && e.stack || e)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  try { db.close && db.close(); } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})();
