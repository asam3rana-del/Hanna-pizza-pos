// Step 223: self-test of the "Cash surplus total" line in Shop check on a throw-away copy with its own empty database.
// Run:  node test-checkcashover.js    -> PASS/FAIL lines; exit code 1 if anything fails.
const fs = require("fs"), os = require("os"), path = require("path");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-chkco2-"));
for (const f of fs.readdirSync(__dirname)) if (f.endsWith(".js") && !f.startsWith("test-")) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
const realLog = console.log; console.log = () => {};
let db, check;
try { db = require(path.join(tmp, "db.js")); check = require(path.join(tmp, "check.js")); } finally { console.log = realLog; }
(async () => {
  try {
    const today = "2026-10-17";
    const s = (r) => check.cashOverShare(today, () => r);
    t("no rows: no line", s([]) === null && s(null) === null);
    t("sales under Rs 20,000: no line", s({ sales: 19999, over: 5000, days: 3 }) === null);
    t("no surplus: no line", s({ sales: 100000, over: 0, days: 0 }) === null && s({ sales: 100000, over: null, days: null }) === null);
    t("under 1%: no line", s({ sales: 100000, over: 999, days: 4 }) === null);
    let l = s({ sales: 100000, over: 1000, days: 4 });
    t("exactly 1%: Check with total, days, percent and sales", l && l.id === "cashover" && l.status === "warn" && /over by Rs 1,000 in total over the last 14 days \(4 days\), 1\.0% of Rs 100,000 of sales/.test(l.detail), l);
    t("2.9% is Check, 3% is Problem", s({ sales: 100000, over: 2900, days: 5 }).status === "warn" && s({ sales: 100000, over: 3000, days: 5 }).status === "bad");
    t("1 day is worded in the singular", /\(1 day\)/.test(s({ sales: 100000, over: 2000, days: 1 }).detail));
    t("10% and more is shown as a whole number", /, 12% of/.test(s({ sales: 100000, over: 12000, days: 6 }).detail));
    t("a surplus larger than the sales is a data fault: no line", s({ sales: 20000, over: 25000, days: 3 }) === null);
    t("several rows are added up", s([{ sales: 60000, over: 700, days: 2 }, { sales: 40000, over: 500, days: 1 }]).status === "warn");
    t("bad values do not crash", s({ sales: "a", over: "b", days: "c" }) === null && s([null, {}]) === null);
    t("a failing query gives no line", check.cashOverShare(today, () => { throw new Error("x"); }) === null);
    t("bad date gives no line", check.cashOverShare("nope", () => ({ sales: 100000, over: 5000, days: 3 })) === null);
    const rr = check.cashOverRows(today);
    t("real query on an empty database: nothing to show", s(rr) === null && Array.isArray(rr), rr);
    const run = await check.run({ today });
    t("real run: Shop check still works, no such line", run.checks.length > 5 && !run.checks.find((c) => c.id === "cashover"), run.checks.map((c) => c.id));
  } catch (x) { t("test crashed", false, String(x && x.stack || x)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  try { db.close && db.close(); } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})();
