// Step 192: self-test of the "Free order share" line in Shop check on a throw-away copy with its own empty database.
// Run:  node test-checkfreeshare.js    -> PASS/FAIL lines; exit code 1 if anything fails.
process.env.TZ = "UTC";
const fs = require("fs"), os = require("os"), path = require("path");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-chkfs-"));
for (const f of fs.readdirSync(__dirname)) if (f.endsWith(".js") && !f.startsWith("test-")) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
const realLog = console.log; console.log = () => {};
let db, check;
try { db = require(path.join(tmp, "db.js")); check = require(path.join(tmp, "check.js")); } finally { console.log = realLog; }
(async () => {
  try {
    const today = "2026-10-16", s = (rows) => check.freeShare(today, () => rows);
    t("no rows: no line", s([]) === null);
    t("under 20 orders: too few to judge, no line", s([{ total: 19, free: 19 }]) === null);
    t("no free orders: no line", s([{ total: 100, free: 0 }]) === null);
    t("9%: no line", s([{ total: 100, free: 9 }]) === null);
    let l = s([{ total: 100, free: 10 }]);
    t("10%: Check with counts and percent", l && l.id === "freeshare" && l.status === "warn" && /10 of 100 orders \(10%\)/.test(l.detail), l);
    t("19% is still Check", s([{ total: 100, free: 19 }]).status === "warn");
    t("20% is Problem", s([{ total: 100, free: 20 }]).status === "bad");
    t("a single row object (not a list) works", s({ total: 50, free: 6 }).status === "warn");
    t("several rows are added up", s([{ total: 60, free: 5 }, { total: 40, free: 5 }]).status === "warn");
    t("null values do not crash", s([{ total: null, free: null }]) === null);
    t("impossible numbers (free > total) give no line", s({ total: 30, free: 40 }) === null);
    t("bad rows do not crash", s([null, {}, { total: "x" }]) === null);
    t("a failing query gives no line", check.freeShare(today, () => { throw new Error("x"); }) === null);
    t("bad date gives no line", check.freeShare("nope", () => [{ total: 100, free: 50 }]) === null);
    const rr = check.freeShareRows(today);
    t("real query on an empty database: no orders", Array.isArray(rr) && !(Number(rr[0].total) > 0), rr);
    const r = await check.run({ today });
    t("real run: Shop check still works, no free-share line", r.checks.length > 5 && !r.checks.find((c) => c.id === "freeshare"), r.checks.map((c) => c.id));
  } catch (e) { t("test crashed", false, String(e && e.stack || e)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  try { db.close && db.close(); } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})();
