// Step 219: self-test of the "Orders on the wrong day" line in Shop check on a throw-away copy with its own empty database.
// Run:  node test-checkwrongday.js    -> PASS/FAIL lines; exit code 1 if anything fails.
process.env.TZ = "UTC";   // so the hours below are the PC's hours
const fs = require("fs"), os = require("os"), path = require("path");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-chkwd-"));
for (const f of fs.readdirSync(__dirname)) if (f.endsWith(".js") && !f.startsWith("test-")) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
const realLog = console.log; console.log = () => {};
let db, check;
try { db = require(path.join(tmp, "db.js")); check = require(path.join(tmp, "check.js")); } finally { console.log = realLog; }
(async () => {
  try {
    const today = "2026-10-17";
    let no = 0;
    const o = (date, made, hh = 14, staff = "Ali") => ({ order_no: ++no, staff, created_at: `${made}T${String(hh).padStart(2, "0")}:00:00.000Z`, date });
    const s = (rows) => check.wrongDayOrders(today, () => rows);
    t("no rows: no line", s([]) === null);
    t("same day: no line", s([o("2026-10-16", "2026-10-16"), o("2026-10-17", "2026-10-17", 23)]) === null);
    t("entered the next day before 06:00 is fine (after-midnight order)", s([o("2026-10-16", "2026-10-17", 0), o("2026-10-15", "2026-10-16", 5)]) === null);
    let l = (no = 0, s([o("2026-10-15", "2026-10-16", 14)]));
    t("entered the next day after 06:00: Check with number, both days and who", l && l.id === "wrongday" && l.status === "warn" && /1 order is on a different day than the day it was really entered/.test(l.detail) && /#1 dated 15 Oct but entered 16 Oct by Ali/.test(l.detail), l);
    t("entered 2 or more days later is flagged (even at night)", s([o("2026-10-14", "2026-10-16", 2)]) !== null);
    t("entered on an earlier day than its day is flagged", s([o("2026-10-17", "2026-10-16", 14)]) !== null);
    const many = (n) => Array.from({ length: n }, (_, i) => o("2026-10-14", "2026-10-16", 10 + i));
    t("2 orders is Check, 3 is Problem", s(many(2)).status === "warn" && s(many(3)).status === "bad");
    t("more than 3: latest 3 and the rest counted", /\(and 1 more\)/.test(s(many(4)).detail));
    t("old orders entirely outside the last 7 days are not looked at", s([o("2026-10-01", "2026-10-03")]) === null);
    t("an old order entered in the last 7 days is looked at", s([o("2026-10-01", "2026-10-16")]) !== null);
    t("empty staff name shows as unknown", /by unknown/.test(s([o("2026-10-14", "2026-10-16", 14, "")]).detail));
    t("bad rows do not crash", s([null, {}, { date: "x", created_at: "y" }, { date: "2026-10-15" }]) === null);
    t("a failing query gives no line", check.wrongDayOrders(today, () => { throw new Error("x"); }) === null);
    t("bad date gives no line", check.wrongDayOrders("nope", () => many(3)) === null);
    const rr = check.wrongDayRows(today);
    t("real query on an empty database: no orders", Array.isArray(rr) && rr.length === 0, rr);
    const run = await check.run({ today });
    t("real run: Shop check still works, no such line", run.checks.length > 5 && !run.checks.find((c) => c.id === "wrongday"), run.checks.map((c) => c.id));
  } catch (x) { t("test crashed", false, String(x && x.stack || x)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  try { db.close && db.close(); } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})();
