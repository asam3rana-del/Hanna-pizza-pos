// Step 220: self-test of the "Expected cash below zero" line in Shop check on a throw-away copy with its own empty database.
// Run:  node test-checknegexpected.js    -> PASS/FAIL lines; exit code 1 if anything fails.
const fs = require("fs"), os = require("os"), path = require("path");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-chkne-"));
for (const f of fs.readdirSync(__dirname)) if (f.endsWith(".js") && !f.startsWith("test-")) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
const realLog = console.log; console.log = () => {};
let db, check;
try { db = require(path.join(tmp, "db.js")); check = require(path.join(tmp, "check.js")); } finally { console.log = realLog; }
(async () => {
  try {
    const today = "2026-10-17";
    const day = (back) => new Date(Date.parse(today) - back * 864e5).toISOString().slice(0, 10);
    const e = (back, expected) => ({ date: day(back), expected });
    const s = (rows) => check.negativeExpected(today, () => rows);
    t("no rows: no line", s([]) === null);
    t("zero and positive are fine", s([e(1, 0), e(2, 500), e(3, -0.4)]) === null);
    let l = s([e(1, -1250)]);
    t("1 day below zero: Check with the day and amount", l && l.id === "negexpected" && l.status === "warn" && /1 cash drawer day in the last 7 has expected cash below zero/.test(l.detail) && /16 Oct \(minus Rs 1,250\)/.test(l.detail), l);
    t("today is looked at", s([e(0, -100)]) !== null);
    t("2 days is Check, 3 days is Problem", s([e(1, -5), e(2, -5)]).status === "warn" && s([e(1, -5), e(2, -5), e(3, -5)]).status === "bad");
    l = s([e(1, -100), e(2, -200), e(3, -300), e(4, -400), e(5, -500)]);
    t("more than 3: latest 3 first and the rest counted", /\(and 2 more\)/.test(l.detail) && l.detail.indexOf("16 Oct") < l.detail.indexOf("14 Oct"), l);
    t("a day older than 7 days is not looked at", s([e(7, -100)]) === null);
    t("exactly 6 days back is looked at", s([e(6, -100)]) !== null);
    t("bad rows do not crash", s([null, {}, { date: "x", expected: -5 }, e(1, "a"), e(2, null), e(3, "")]) === null);
    t("a failing query gives no line", check.negativeExpected(today, () => { throw new Error("x"); }) === null);
    t("bad date gives no line", check.negativeExpected("nope", () => [e(1, -5)]) === null);
    const rr = check.negativeExpectedRows(today);
    t("real query on an empty database: no rows", Array.isArray(rr) && rr.length === 0, rr);
    const run = await check.run({ today });
    t("real run: Shop check still works, no such line", run.checks.length > 5 && !run.checks.find((c) => c.id === "negexpected"), run.checks.map((c) => c.id));
  } catch (x) { t("test crashed", false, String(x && x.stack || x)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  try { db.close && db.close(); } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})();
