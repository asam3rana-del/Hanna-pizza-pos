// Step 200: self-test of the "Cash out share (all)" line in Shop check on a throw-away copy with its own empty database.
// Run:  node test-checkalloutshare.js    -> PASS/FAIL lines; exit code 1 if anything fails.
process.env.TZ = "UTC";
const fs = require("fs"), os = require("os"), path = require("path");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-chkao-"));
for (const f of fs.readdirSync(__dirname)) if (f.endsWith(".js") && !f.startsWith("test-")) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
const realLog = console.log; console.log = () => {};
let db, check;
try { db = require(path.join(tmp, "db.js")); check = require(path.join(tmp, "check.js")); } finally { console.log = realLog; }
(async () => {
  try {
    const today = "2026-10-16", s = (rows) => check.allOutShare(today, () => rows);
    t("no rows: no line", s([]) === null);
    t("sales under Rs 20,000: too little to judge, no line", s([{ sales: 19999, out: 19000 }]) === null);
    t("no cash-outs at all: no line", s([{ sales: 100000, out: 0 }]) === null);
    t("49%: no line", s([{ sales: 100000, out: 49000 }]) === null);
    let l = s([{ sales: 100000, out: 50000 }]);
    t("50%: Check with amounts and percent", l && l.id === "alloutshare" && l.status === "warn" && /Rs 50,000 on Rs 100,000 of sales \(50%\)/.test(l.detail), l);
    t("79% is still Check", s([{ sales: 100000, out: 79000 }]).status === "warn");
    t("80% is Problem", s([{ sales: 100000, out: 80000 }]).status === "bad");
    t("a single row object (not a list) works", s({ sales: 50000, out: 25000 }).status === "warn");
    t("several rows are added up", s([{ sales: 60000, out: 30000 }, { sales: 40000, out: 20000 }]).status === "warn");
    t("null values do not crash", s([{ sales: null, out: null }]) === null);
    t("impossible numbers (out > sales) give no line", s({ sales: 30000, out: 40000 }) === null);
    t("bad rows do not crash", s([null, {}, { sales: "x" }]) === null);
    t("a failing query gives no line", check.allOutShare(today, () => { throw new Error("x"); }) === null);
    t("bad date gives no line", check.allOutShare("nope", () => [{ sales: 100000, out: 50000 }]) === null);
    const rr = check.allOutShareRows(today);
    t("real query on an empty database: no sales", Array.isArray(rr) && !(Number(rr[0].sales) > 0), rr);
    const r = await check.run({ today });
    t("real run: Shop check still works, no all-cash-out-share line", r.checks.length > 5 && !r.checks.find((c) => c.id === "alloutshare"), r.checks.map((c) => c.id));
  } catch (e) { t("test crashed", false, String(e && e.stack || e)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  try { db.close && db.close(); } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})();
