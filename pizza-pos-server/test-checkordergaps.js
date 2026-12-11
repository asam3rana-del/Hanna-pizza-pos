// Step 208: self-test of the "Missing order numbers" line in Shop check on a throw-away copy with its own empty database.
// Run:  node test-checkordergaps.js    -> PASS/FAIL lines; exit code 1 if anything fails.
const fs = require("fs"), os = require("os"), path = require("path");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-chkog-"));
for (const f of fs.readdirSync(__dirname)) if (f.endsWith(".js") && !f.startsWith("test-")) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
const realLog = console.log; console.log = () => {};
let db, check;
try { db = require(path.join(tmp, "db.js")); check = require(path.join(tmp, "check.js")); } finally { console.log = realLog; }
(async () => {
  try {
    const today = "2026-10-17";
    const seq = (date, nums) => nums.map((n) => ({ date, order_no: n }));
    const s = (rows) => check.orderGaps(today, () => rows);
    t("no rows: no line", s([]) === null);
    t("a day with no gap: no line", s(seq("2026-10-16", [1, 2, 3, 4, 5])) === null);
    t("a day not starting at 1 is fine", s(seq("2026-10-16", [101, 102, 103])) === null);
    t("a single order: no line", s(seq("2026-10-16", [7])) === null);
    let l = s(seq("2026-10-16", [1, 2, 4, 5]));
    t("1 missing number: Check, with the day and number", l && l.id === "ordergaps" && l.status === "warn" && /1 order number is missing/.test(l.detail) && /16 Oct: #3/.test(l.detail), l);
    t("rows in any order and duplicates give the same answer", /16 Oct: #3/.test(s(seq("2026-10-16", [5, 1, 4, 2, 2, 1])).detail));
    t("4 missing in one day is still Check", s(seq("2026-10-16", [1, 6, 7, 8, 9])).status === "warn");
    l = s(seq("2026-10-16", [1, 7]));
    t("5 missing is Problem, lists 4 numbers and counts the rest", l.status === "bad" && /#2, #3, #4, #5 \(and 1 more\)/.test(l.detail), l);
    l = s([...seq("2026-10-12", [1, 3]), ...seq("2026-10-14", [1, 3]), ...seq("2026-10-15", [1, 3]), ...seq("2026-10-16", [1, 3])]);
    t("several days: latest 3 days first, rest counted, total in the sentence", /4 order numbers are missing/.test(l.detail) && l.detail.indexOf("16 Oct") < l.detail.indexOf("14 Oct") && /\(and 1 more day\)/.test(l.detail), l);
    t("gaps on different days are not mixed", s([...seq("2026-10-15", [1, 2]), ...seq("2026-10-16", [3, 4])]) === null);
    t("a huge range is skipped (no slow loop)", s(seq("2026-10-16", [1, 900000])) === null);
    t("bad rows do not crash", s([null, {}, { date: "x", order_no: 3 }, { date: "2026-10-16", order_no: "a" }, { date: "2026-10-16", order_no: -2 }]) === null);
    t("a failing query gives no line", check.orderGaps(today, () => { throw new Error("x"); }) === null);
    t("bad date gives no line", check.orderGaps("nope", () => seq("2026-10-16", [1, 3])) === null);
    const rr = check.orderGapRows(today);
    t("real query on an empty database: no rows", Array.isArray(rr) && rr.length === 0, rr);
    const run = await check.run({ today });
    t("real run: Shop check still works, no gap line", run.checks.length > 5 && !run.checks.find((c) => c.id === "ordergaps"), run.checks.map((c) => c.id));
  } catch (x) { t("test crashed", false, String(x && x.stack || x)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  try { db.close && db.close(); } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})();
