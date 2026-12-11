// Step 218: self-test of the "Same cash difference again and again" line in Shop check on a throw-away copy with its own empty database.
// Run:  node test-checkrepeatdiff.js    -> PASS/FAIL lines; exit code 1 if anything fails.
const fs = require("fs"), os = require("os"), path = require("path");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-chkrd-"));
for (const f of fs.readdirSync(__dirname)) if (f.endsWith(".js") && !f.startsWith("test-")) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
const realLog = console.log; console.log = () => {};
let db, check;
try { db = require(path.join(tmp, "db.js")); check = require(path.join(tmp, "check.js")); } finally { console.log = realLog; }
(async () => {
  try {
    const today = "2026-10-17";
    const day = (back) => new Date(Date.parse(today) - back * 864e5).toISOString().slice(0, 10);
    const d = (back, difference) => ({ date: day(back), difference });
    const s = (rows) => check.repeatedCashDiff(today, () => rows);
    t("no rows: no line", s([]) === null);
    t("2 days with the same difference: no line", s([d(1, -200), d(2, -200), d(3, -50)]) === null);
    let l = s([d(1, -200), d(2, -200), d(4, -200), d(3, 15)]);
    t("3 days of Rs 200 short: Check with amount, days and latest days", l && l.id === "repeatdiff" && l.status === "warn" && /Rs 200 short on 3 different days/.test(l.detail) && /16 Oct, 15 Oct, 13 Oct/.test(l.detail), l);
    t("an amount over is worded over", /Rs 300 over on 3 different days/.test(s([d(1, 300), d(2, 300), d(3, 300)]).detail));
    t("short and over of the same size are different amounts", s([d(1, -200), d(2, 200), d(3, -200), d(4, 200)]) === null);
    t("5 days is Problem", s([d(1, -100), d(2, -100), d(3, -100), d(4, -100), d(5, -100)]).status === "bad");
    t("4 days is still Check and counts the rest", s([d(1, -100), d(2, -100), d(3, -100), d(4, -100)]).status === "warn" && /\(and 1 more\)/.test(s([d(1, -100), d(2, -100), d(3, -100), d(4, -100)]).detail));
    t("differences are counted to the rupee (rounded)", s([d(1, -199.6), d(2, -200.2), d(3, -200)]) !== null);
    t("zero differences never count", s([d(1, 0), d(2, 0), d(3, 0), d(4, 0)]) === null);
    t("the same date twice counts once", s([d(1, -200), d(1, -200), d(2, -200)]) === null);
    t("the amount that repeats most is shown", /Rs 50 short on 4 days|Rs 50 short on 4 different/.test(s([d(1, -50), d(2, -50), d(3, -50), d(4, -50), d(5, -900), d(6, -900), d(7, -900)]).detail));
    t("today is not looked at", s([{ date: today, difference: -200 }, d(1, -200), d(2, -200)]) === null);
    t("a day older than 14 days is not looked at", s([d(15, -200), d(1, -200), d(2, -200)]) === null);
    t("bad rows do not crash", s([null, {}, { date: "x", difference: -1 }, d(1, "a"), d(2, null), d(3, "")]) === null);
    t("a failing query gives no line", check.repeatedCashDiff(today, () => { throw new Error("x"); }) === null);
    t("bad date gives no line", check.repeatedCashDiff("nope", () => [d(1, -200), d(2, -200), d(3, -200)]) === null);
    const rr = check.repeatDiffRows(today);
    t("real query on an empty database: no rows", Array.isArray(rr) && rr.length === 0, rr);
    const run = await check.run({ today });
    t("real run: Shop check still works, no such line", run.checks.length > 5 && !run.checks.find((c) => c.id === "repeatdiff"), run.checks.map((c) => c.id));
  } catch (x) { t("test crashed", false, String(x && x.stack || x)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  try { db.close && db.close(); } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})();
