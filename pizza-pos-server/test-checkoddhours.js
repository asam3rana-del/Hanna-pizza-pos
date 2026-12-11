// Step 205: self-test of the "Orders at odd hours" line in Shop check on a throw-away copy with its own empty database.
// Run:  node test-checkoddhours.js    -> PASS/FAIL lines; exit code 1 if anything fails.
process.env.TZ = "UTC";   // so the hours below are the PC's hours
const fs = require("fs"), os = require("os"), path = require("path");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-chkoh-"));
for (const f of fs.readdirSync(__dirname)) if (f.endsWith(".js") && !f.startsWith("test-")) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
const realLog = console.log; console.log = () => {};
let db, check;
try { db = require(path.join(tmp, "db.js")); check = require(path.join(tmp, "check.js")); } finally { console.log = realLog; }
(async () => {
  try {
    const today = "2026-10-16";
    let no = 0;
    const o = (hh, mm, staff = "Ali", day = "2026-10-15") => ({ order_no: ++no, staff, created_at: `${day}T${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:00.000Z`, date: day });
    const s = (rows) => check.oddHourOrders(today, () => rows);
    t("no rows: no line", s([]) === null);
    t("2 odd orders: no line", s([o(4, 0), o(5, 0)]) === null);
    t("normal hours and after midnight (00:00 to 02:59) are not odd", s([o(0, 30), o(1, 0), o(2, 59), o(12, 0), o(20, 0), o(23, 59)]) === null);
    t("03:00 is odd, 07:59 is odd, 08:00 is not", s([o(3, 0), o(7, 59), o(8, 0)]) === null && s([o(3, 0), o(7, 59), o(5, 0)]) !== null);
    no = 0;   // order numbers start again at #1 for this check
    let l = s([o(3, 10), o(4, 20, "Sara"), o(6, 30, "Ali", "2026-10-14")]);
    t("3 odd orders: Check with order number, time, who and day", l && l.id === "oddhours" && l.status === "warn" && /3 orders/.test(l.detail) && /#2 at 04:20 by Sara, 15 Oct/.test(l.detail) && /#3 at 06:30 by Ali, 14 Oct/.test(l.detail), l);
    const many = (n) => Array.from({ length: n }, (_, i) => o(3 + (i % 5), i, "Ali"));
    t("9 odd orders is still Check", s(many(9)).status === "warn");
    t("10 odd orders is Problem", s(many(10)).status === "bad");
    t("more than 3: shows the latest 3 and counts the rest", /\(and 2 more\)/.test(s(many(5)).detail));
    t("rows given in any order give the same answer", s(many(4).reverse()) !== null);
    t("empty staff name shows as unknown", /by unknown/.test(s([o(3, 0, ""), o(4, 0, ""), o(5, 0, "")]).detail));
    t("bad rows do not crash", s([null, {}, { created_at: "x" }]) === null);
    t("a failing query gives no line", check.oddHourOrders(today, () => { throw new Error("x"); }) === null);
    t("bad date gives no line", check.oddHourOrders("nope", () => many(5)) === null);
    const rr = check.oddHourRows(today);
    t("real query on an empty database: no orders", Array.isArray(rr) && rr.length === 0, rr);
    const r = await check.run({ today });
    t("real run: Shop check still works, no odd-hours line", r.checks.length > 5 && !r.checks.find((c) => c.id === "oddhours"), r.checks.map((c) => c.id));
  } catch (e) { t("test crashed", false, String(e && e.stack || e)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  try { db.close && db.close(); } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})();
