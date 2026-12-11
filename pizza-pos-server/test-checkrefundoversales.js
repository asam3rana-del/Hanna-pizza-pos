// Step 231: self-test of the "Refunds above sales" line in Shop check on a throw-away copy with its own empty database.
// Run:  node test-checkrefundoversales.js    -> PASS/FAIL lines; exit code 1 if anything fails.
const fs = require("fs"), os = require("os"), path = require("path");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-chkros-"));
for (const f of fs.readdirSync(__dirname)) if (f.endsWith(".js") && !f.startsWith("test-")) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
const realLog = console.log; console.log = () => {};
let db, check;
try { db = require(path.join(tmp, "db.js")); check = require(path.join(tmp, "check.js")); } finally { console.log = realLog; }
(async () => {
  try {
    const today = "2026-10-17";
    const day = (back) => new Date(Date.parse(today) - back * 864e5).toISOString().slice(0, 10);
    const d = (back, refunds, sales) => ({ date: day(back), refunds, sales });
    const s = (rows) => check.refundsOverSales(today, () => rows);
    t("no rows: no line", s([]) === null && s(null) === null);
    t("refunds under the sales: no line", s([d(1, 2000, 9000)]) === null);
    t("refunds equal to the sales: no line", s([d(1, 3000, 3000)]) === null);
    let l = s([d(1, 4000, 2500)]);
    t("1 day: Check with day, refunds and sales", l && l.id === "refundoversales" && l.status === "warn" && /bigger than the whole day's sales on 1 day in the last 7 days: 16 Oct \(refunds Rs 4,000, sales Rs 2,500\)\./.test(l.detail), l);
    t("refunds under Rs 1,000 are not looked at", s([d(1, 999, 100)]) === null);
    t("exactly Rs 1,000 refunds is looked at", s([d(1, 1000, 500)]) !== null);
    t("a day with no sales is left to the other line", s([d(1, 5000, 0), d(2, 5000, null)]) === null);
    t("2 days is Check, 3 days is Problem", s([d(1, 2000, 500), d(2, 2000, 500)]).status === "warn" && s([d(1, 2000, 500), d(2, 2000, 500), d(3, 2000, 500)]).status === "bad");
    l = s([d(4, 2000, 500), d(1, 2000, 500), d(3, 2000, 500), d(2, 2000, 500), d(5, 2000, 500)]);
    t("shows the 3 latest days and counts the rest", /16 Oct.*15 Oct.*14 Oct.*\(and 2 more\)/.test(l.detail), l);
    t("the same day twice counts once", /on 1 day/.test(s([d(1, 2000, 500), d(1, 2000, 500)]).detail));
    t("today is not looked at", s([d(0, 5000, 100)]) === null);
    t("a day older than 7 days is not looked at", s([d(8, 5000, 100)]) === null);
    t("the 7th day back is looked at", s([d(7, 5000, 100)]) !== null);
    t("bad rows do not crash", s([null, {}, { date: "x", refunds: 5000, sales: 1 }, d(1, "a", 1), d(2, 5000, "b")]) === null);
    t("a failing query gives no line", check.refundsOverSales(today, () => { throw new Error("x"); }) === null);
    t("bad date gives no line", check.refundsOverSales("nope", () => [d(1, 5000, 100)]) === null);
    const rr = check.refundOverSalesRows(today);
    t("real query on an empty database: no rows", Array.isArray(rr) && rr.length === 0, rr);
    const run = await check.run({ today });
    t("real run: Shop check still works, no such line", run.checks.length > 5 && !run.checks.find((c) => c.id === "refundoversales"), run.checks.map((c) => c.id));
  } catch (x) { t("test crashed", false, String(x && x.stack || x)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  try { db.close && db.close(); } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})();
