// Step 197: self-test of the "Sales jumped" line in Shop check on a throw-away copy with its own empty database.
// Run:  node test-checksalesjump.js    -> PASS/FAIL lines; exit code 1 if anything fails.
process.env.TZ = "UTC";
const fs = require("fs"), os = require("os"), path = require("path");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-chksj-"));
for (const f of fs.readdirSync(__dirname)) if (f.endsWith(".js") && !f.startsWith("test-")) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
const realLog = console.log; console.log = () => {};
let db, check;
try { db = require(path.join(tmp, "db.js")); check = require(path.join(tmp, "check.js")); } finally { console.log = realLog; }
(async () => {
  try {
    const today = "2026-10-16";   // yesterday = 15 Oct
    const day = (n, sales) => ({ date: new Date(Date.UTC(2026, 9, 15 - n)).toISOString().slice(0, 10), sales });   // n = days before yesterday
    const s = (rows) => check.salesJump(today, () => rows);
    const base = [day(1, 10000), day(2, 10000), day(3, 10000), day(4, 10000)];
    t("no rows: no line", s([]) === null);
    t("no sales yesterday: no line", s(base) === null);
    t("only 2 earlier days: no line", s([day(0, 90000), day(1, 10000), day(2, 10000)]) === null);
    t("average under Rs 3,000: too small to judge, no line", s([day(0, 20000), day(1, 2000), day(2, 2000), day(3, 2000)]) === null);
    t("exactly 2.5 times: no line", s([day(0, 25000), ...base]) === null);
    let l = s([day(0, 26000), ...base]);
    t("2.6 times: Check with amounts and percent", l && l.id === "salesjump" && l.status === "warn" && /Rs 26,000/.test(l.detail) && /260%/.test(l.detail) && /Rs 10,000/.test(l.detail) && /4 earlier days/.test(l.detail), l);
    t("a very big jump is still only Check", s([day(0, 500000), ...base]).status === "warn");
    t("normal day: no line", s([day(0, 12000), ...base]) === null);
    t("a slow day is not a jump", s([day(0, 1000), ...base]) === null);
    t("days with no sales are not part of the average", s([day(0, 26000), day(1, 10000), day(2, 10000), day(3, 10000), day(4, 0), day(5, 0)]).status === "warn");
    t("today's own sales are ignored", s([{ date: today, sales: 900000 }, ...base]) === null);
    t("null values do not crash", s([day(0, null), ...base]) === null);
    t("bad rows do not crash", s([null, {}, { date: "x", sales: "y" }]) === null);
    t("a failing query gives no line", check.salesJump(today, () => { throw new Error("x"); }) === null);
    t("bad date gives no line", check.salesJump("nope", () => [day(0, 90000), ...base]) === null);
    const r = await check.run({ today });
    t("real run: Shop check still works, no sales-jump line", r.checks.length > 5 && !r.checks.find((c) => c.id === "salesjump"), r.checks.map((c) => c.id));
  } catch (e) { t("test crashed", false, String(e && e.stack || e)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  try { db.close && db.close(); } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})();
