// Step 187: self-test of the "Duplicate order numbers" line in Shop check on a throw-away copy with its own empty database.
// Run:  node test-checkdupnumbers.js    -> PASS/FAIL lines; exit code 1 if anything fails.
process.env.TZ = "UTC";
const fs = require("fs"), os = require("os"), path = require("path");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-chkdn-"));
for (const f of fs.readdirSync(__dirname)) if (f.endsWith(".js") && !f.startsWith("test-")) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
const realLog = console.log; console.log = () => {};
let db, check;
try { db = require(path.join(tmp, "db.js")); check = require(path.join(tmp, "check.js")); } finally { console.log = realLog; }
(async () => {
  try {
    const today = "2026-10-16", s = (rows) => check.duplicateOrderNumbers(today, () => rows);
    t("no rows: no line", s([]) === null);
    t("rows with n = 1 are ignored", s([{ date: "2026-10-15", order_no: 7, n: 1 }]) === null);
    let l = s([{ date: "2026-10-15", order_no: 7, n: 2 }]);
    t("one duplicate: Problem, names number, times and day", l && l.id === "dupnumbers" && l.status === "bad" && /#7 used 2 times, 15 Oct/.test(l.detail), l);
    l = s([1, 2, 3, 4, 5, 6].map((i) => ({ date: "2026-10-14", order_no: i, n: 2 })));
    t("many: first 4 named, rest counted", /#4 used/.test(l.detail) && !/#5 used/.test(l.detail) && /\(and 2 more\)/.test(l.detail), l);
    l = s([{ date: "bad", order_no: "A-3", n: 3 }]);
    t("text number and bad date still work", l && /#A-3 used 3 times\./.test(l.detail), l);
    t("bad rows do not crash", s([null, {}, { n: "x" }]) === null);
    t("a failing query gives no line", check.duplicateOrderNumbers(today, () => { throw new Error("x"); }) === null);
    t("bad date gives no line", check.duplicateOrderNumbers("nope", () => []) === null);
    const rr = check.duplicateOrderRows(today);
    t("real query on an empty database: no rows", Array.isArray(rr) && rr.length === 0, rr);
    const r = await check.run({ today });
    t("real run: Shop check still works, no duplicate line", r.checks.length > 5 && !r.checks.find((c) => c.id === "dupnumbers"), r.checks.map((c) => c.id));
  } catch (e) { t("test crashed", false, String(e && e.stack || e)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  try { db.close && db.close(); } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})();
