// Step 210: self-test of the "Cash always exactly right" line in Shop check on a throw-away copy with its own empty database.
// Run:  node test-checkperfectdrawer.js    -> PASS/FAIL lines; exit code 1 if anything fails.
const fs = require("fs"), os = require("os"), path = require("path");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-chkpd-"));
for (const f of fs.readdirSync(__dirname)) if (f.endsWith(".js") && !f.startsWith("test-")) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
const realLog = console.log; console.log = () => {};
let db, check;
try { db = require(path.join(tmp, "db.js")); check = require(path.join(tmp, "check.js")); } finally { console.log = realLog; }
(async () => {
  try {
    const today = "2026-10-17";
    const day = (back) => new Date(Date.parse(today) - back * 864e5).toISOString().slice(0, 10);
    const days = (n, diff = 0) => Array.from({ length: n }, (_, i) => ({ date: day(i + 1), difference: diff }));
    const s = (rows) => check.perfectDrawer(today, () => rows);
    t("no rows: no line", s([]) === null);
    t("6 perfect days: no line (too few)", s(days(6)) === null);
    let l = s(days(7));
    t("7 perfect days: Check", l && l.id === "perfectdrawer" && l.status === "warn" && /all 7 closed days in the last 14/.test(l.detail), l);
    t("14 perfect days: Check with the count", /all 14 closed days/.test(s(days(14)).detail));
    t("one day off by Rs 1 or more: no line", s([...days(6), { date: day(7), difference: -1 }]) === null && s([...days(6), { date: day(7), difference: 5 }]) === null);
    t("a difference under Rs 1 counts as exact", s(days(7, 0.4)) !== null && s(days(7, -0.4)) !== null);
    t("today is not looked at", s([...days(6), { date: today, difference: 0 }]) === null);
    t("a day older than 14 days is not looked at", s([...days(6), { date: day(15), difference: 0 }]) === null);
    t("exactly 14 days back is looked at", s([...days(6), { date: day(14), difference: 0 }]) !== null);
    t("it is never a Problem", s(days(14)).status === "warn");
    t("bad rows do not crash", s([null, {}, { date: "x", difference: 0 }, { date: day(1), difference: "a" }, { date: day(2), difference: null }]) === null);
    t("a failing query gives no line", check.perfectDrawer(today, () => { throw new Error("x"); }) === null);
    t("bad date gives no line", check.perfectDrawer("nope", () => days(7)) === null);
    const rr = check.perfectDrawerRows(today);
    t("real query on an empty database: no rows", Array.isArray(rr) && rr.length === 0, rr);
    const run = await check.run({ today });
    t("real run: Shop check still works, no such line", run.checks.length > 5 && !run.checks.find((c) => c.id === "perfectdrawer"), run.checks.map((c) => c.id));
  } catch (x) { t("test crashed", false, String(x && x.stack || x)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  try { db.close && db.close(); } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})();
