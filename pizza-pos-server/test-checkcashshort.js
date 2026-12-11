// Step 195: self-test of the "Cash shortage total" line in Shop check on a throw-away copy with its own empty database.
// Run:  node test-checkcashshort.js    -> PASS/FAIL lines; exit code 1 if anything fails.
process.env.TZ = "UTC";
const fs = require("fs"), os = require("os"), path = require("path");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-chkcs-"));
for (const f of fs.readdirSync(__dirname)) if (f.endsWith(".js") && !f.startsWith("test-")) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
const realLog = console.log; console.log = () => {};
let db, check;
try { db = require(path.join(tmp, "db.js")); check = require(path.join(tmp, "check.js")); } finally { console.log = realLog; }
(async () => {
  try {
    const today = "2026-10-16", s = (rows) => check.cashShortShare(today, () => rows);
    t("no rows: no line", s([]) === null);
    t("sales under Rs 20,000: too little to judge, no line", s([{ sales: 19999, short: 5000, days: 3 }]) === null);
    t("no shortage: no line", s([{ sales: 100000, short: 0, days: 0 }]) === null);
    t("0.9%: no line", s([{ sales: 100000, short: 900, days: 5 }]) === null);
    let l = s([{ sales: 100000, short: 1000, days: 5 }]);
    t("1%: Check with amount, days and percent", l && l.id === "cashshort" && l.status === "warn" && /Rs 1,000 in total/.test(l.detail) && /5 days/.test(l.detail) && /1\.0%/.test(l.detail), l);
    t("2.9% is still Check", s([{ sales: 100000, short: 2900, days: 4 }]).status === "warn");
    t("3% is Problem", s([{ sales: 100000, short: 3000, days: 4 }]).status === "bad");
    t("one day is written in singular", /\(1 day\)/.test(s({ sales: 100000, short: 1500, days: 1 }).detail));
    t("a single row object (not a list) works", s({ sales: 50000, short: 600, days: 2 }).status === "warn");
    t("several rows are added up", s([{ sales: 60000, short: 500, days: 2 }, { sales: 40000, short: 500, days: 1 }]).status === "warn");
    t("null values do not crash", s([{ sales: null, short: null, days: null }]) === null);
    t("impossible numbers (short > sales) give no line", s({ sales: 30000, short: 40000, days: 2 }) === null);
    t("bad rows do not crash", s([null, {}, { sales: "x" }]) === null);
    t("a failing query gives no line", check.cashShortShare(today, () => { throw new Error("x"); }) === null);
    t("bad date gives no line", check.cashShortShare("nope", () => [{ sales: 100000, short: 50000, days: 3 }]) === null);
    const rr = check.cashShortRows(today);
    t("real query on an empty database: no sales", Array.isArray(rr) && !(Number(rr[0].sales) > 0), rr);
    const r = await check.run({ today });
    t("real run: Shop check still works, no cash-shortage line", r.checks.length > 5 && !r.checks.find((c) => c.id === "cashshort"), r.checks.map((c) => c.id));
  } catch (e) { t("test crashed", false, String(e && e.stack || e)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  try { db.close && db.close(); } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})();
