// Step 189: self-test of the "Cancel rate" line in Shop check on a throw-away copy with its own empty database.
// Run:  node test-checkcancelrate.js    -> PASS/FAIL lines; exit code 1 if anything fails.
process.env.TZ = "UTC";
const fs = require("fs"), os = require("os"), path = require("path");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-chkcr-"));
for (const f of fs.readdirSync(__dirname)) if (f.endsWith(".js") && !f.startsWith("test-")) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
const realLog = console.log; console.log = () => {};
let db, check;
try { db = require(path.join(tmp, "db.js")); check = require(path.join(tmp, "check.js")); } finally { console.log = realLog; }
(async () => {
  try {
    const today = "2026-10-16", s = (rows) => check.cancelRate(today, () => rows);
    t("no rows: no line", s([]) === null);
    t("19 orders, all cancelled: too few to judge, no line", s([{ total: 19, cancelled: 19 }]) === null);
    t("20 orders, 3 cancelled (15%): no line", s([{ total: 20, cancelled: 3 }]) === null);
    let l = s([{ total: 20, cancelled: 4 }]);
    t("20 orders, 4 cancelled (20%): Check with counts and percent", l && l.id === "cancelrate" && l.status === "warn" && /^4 of 20 orders \(20%\)/.test(l.detail), l);
    t("34% is still Check", s([{ total: 100, cancelled: 34 }]).status === "warn");
    t("35% is Problem", s([{ total: 100, cancelled: 35 }]).status === "bad");
    t("a single row object (not a list) works", s({ total: 50, cancelled: 20 }).status === "bad");
    t("null cancelled (no cancels) does not crash", s([{ total: 50, cancelled: null }]) === null);
    t("impossible numbers (cancelled > total) give no line", s([{ total: 20, cancelled: 25 }]) === null);
    t("bad rows do not crash", s([null, {}, { total: "x" }]) === null);
    t("a failing query gives no line", check.cancelRate(today, () => { throw new Error("x"); }) === null);
    t("bad date gives no line", check.cancelRate("nope", () => [{ total: 50, cancelled: 50 }]) === null);
    const rr = check.cancelShareRows(today);
    t("real query on an empty database: 0 orders", Array.isArray(rr) && Number(rr[0].total) === 0, rr);
    const r = await check.run({ today });
    t("real run: Shop check still works, no cancel-rate line", r.checks.length > 5 && !r.checks.find((c) => c.id === "cancelrate"), r.checks.map((c) => c.id));
  } catch (e) { t("test crashed", false, String(e && e.stack || e)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  try { db.close && db.close(); } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})();
