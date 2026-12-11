// Step 181: self-test of the "Day opened, no orders" line in Shop check on a throw-away copy with its own empty database.
// Run:  node test-checkemptydays.js    -> PASS/FAIL lines; exit code 1 if anything fails.
process.env.TZ = "UTC";
const fs = require("fs"), os = require("os"), path = require("path");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-chked-"));
for (const f of fs.readdirSync(__dirname)) if (f.endsWith(".js") && !f.startsWith("test-")) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
const realLog = console.log; console.log = () => {};
let db, check;
try { db = require(path.join(tmp, "db.js")); check = require(path.join(tmp, "check.js")); } finally { console.log = realLog; }
(async () => {
  try {
    const today = "2026-10-16", s = (rows) => check.emptyDays(today, () => rows);
    t("no rows: no line", s([]) === null);
    let l = s([{ date: "2026-10-14" }]);
    t("one empty day: Check, names the day", l && l.id === "emptydays" && l.status === "warn" && /on: 14 Oct\./.test(l.detail), l);
    t("today itself is never listed", s([{ date: today }]) === null);
    t("a day older than 7 days is not listed", s([{ date: "2026-10-09" }]) === null);
    t("the oldest day inside the window (10 Oct) is listed", s([{ date: "2026-10-10" }]) !== null);
    l = s([{ date: "2026-10-15" }, { date: "2026-10-14" }, { date: "2026-10-13" }, { date: "2026-10-12" }, { date: "2026-10-11" }]);
    t("many days: newest 3 named, rest counted", /15 Oct, 14 Oct, 13 Oct \(and 2 more\)/.test(l.detail), l);
    l = s([{ date: "2026-10-14" }, { date: "2026-10-14" }]);
    t("same day twice is counted once", l && /on: 14 Oct\./.test(l.detail), l);
    t("bad or missing dates do not crash", s([{ date: "bad" }, null, {}]) === null);
    t("a failing query gives no line", check.emptyDays(today, () => { throw new Error("x"); }) === null);
    t("bad date gives no line", check.emptyDays("nope", () => []) === null);
    const rr = check.emptyDayRows(today);
    t("real query on an empty database: no rows", Array.isArray(rr) && rr.length === 0, rr);
    const r = await check.run({ today });
    t("real run: Shop check still works, no empty-days line", r.checks.length > 5 && !r.checks.find((c) => c.id === "emptydays"), r.checks.map((c) => c.id));
  } catch (e) { t("test crashed", false, String(e && e.stack || e)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  try { db.close && db.close(); } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})();
