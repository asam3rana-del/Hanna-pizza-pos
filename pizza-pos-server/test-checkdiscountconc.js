// Step 215: self-test of the "Discounts from one person" line in Shop check on a throw-away copy with its own empty database.
// Run:  node test-checkdiscountconc.js    -> PASS/FAIL lines; exit code 1 if anything fails.
const fs = require("fs"), os = require("os"), path = require("path");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-chkdc-"));
for (const f of fs.readdirSync(__dirname)) if (f.endsWith(".js") && !f.startsWith("test-")) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
const realLog = console.log; console.log = () => {};
let db, check;
try { db = require(path.join(tmp, "db.js")); check = require(path.join(tmp, "check.js")); } finally { console.log = realLog; }
(async () => {
  try {
    const today = "2026-10-17";
    const f = (refunds, staff = 3) => check.discountConcentration(today, () => ({ orders: refunds, staff }));
    const r = (staff, n) => ({ staff, n });
    t("no discounted orders: no line", f([]) === null);
    t("4 discounted orders all from one person: no line (too few)", f([r("Ali", 4)]) === null);
    let l = f([r("Ali", 5)]);
    t("5 discounted orders all from one person: Check with name, count and percent", l && l.id === "discountconc" && l.status === "warn" && /Ali took 5 of the 5 discounted orders .* \(100%\)/.test(l.detail) && /3 staff names/.test(l.detail), l);
    t("exactly 80% is Check", f([r("Ali", 8), r("Sara", 2)]).status === "warn");
    t("79% is no line", f([r("Ali", 11), r("Sara", 3)]) === null);
    t("spread discounted orders: no line", f([r("Ali", 3), r("Sara", 3), r("Omar", 3)]) === null);
    t("95% of 10 or more is Problem", f([r("Ali", 19), r("Sara", 1)]).status === "bad");
    t("100% of 9 is only Check", f([r("Ali", 9)]).status === "warn");
    t("only one staff name took orders: no line", f([r("Ali", 10)], 1) === null);
    t("the same name written two ways is added up", /Ali took 6 of the 6/.test(f([r("Ali", 4), r("ali ", 2)]).detail));
    t("discounted orders with no staff name count in the total but are never the person", f([r("", 5), r("Ali", 1)]) === null && f([r(null, 1), r("Ali", 5)]).status === "warn");
    t("bad rows do not crash", f([null, {}, { staff: 5, n: 3 }, { staff: "Ali", n: 0 }]) === null);
    t("bad answer from the query does not crash", check.discountConcentration(today, () => null) === null && check.discountConcentration(today, () => ({})) === null);
    t("a failing query gives no line", check.discountConcentration(today, () => { throw new Error("x"); }) === null);
    t("bad date gives no line", check.discountConcentration("nope", () => ({ orders: [r("Ali", 9)], staff: 3 })) === null);
    const rr = check.discountConcentrationRows(today);
    t("real query on an empty database: nothing", rr && Array.isArray(rr.orders) && rr.orders.length === 0 && rr.staff === 0, rr);
    const run = await check.run({ today });
    t("real run: Shop check still works, no such line", run.checks.length > 5 && !run.checks.find((c) => c.id === "discountconc"), run.checks.map((c) => c.id));
  } catch (x) { t("test crashed", false, String(x && x.stack || x)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  try { db.close && db.close(); } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})();
