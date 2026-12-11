// Step 182: self-test of the "Sales dropped" line in Shop check on a throw-away copy with its own empty database.
// Run:  node test-checksalesdrop.js    -> PASS/FAIL lines; exit code 1 if anything fails.
process.env.TZ = "UTC";
const fs = require("fs"), os = require("os"), path = require("path");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-chksd-"));
for (const f of fs.readdirSync(__dirname)) if (f.endsWith(".js") && !f.startsWith("test-")) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
const realLog = console.log; console.log = () => {};
let db, check;
try { db = require(path.join(tmp, "db.js")); check = require(path.join(tmp, "check.js")); } finally { console.log = realLog; }
(async () => {
  try {
    const today = "2026-10-16", s = (rows) => check.salesDrop(today, () => rows);
    // yesterday = 15 Oct; earlier days 8..14 Oct
    const usual = (n, v = 10000) => Array.from({ length: n }, (_, i) => ({ date: "2026-10-" + String(14 - i).padStart(2, "0"), sales: v }));
    t("no rows: no line", s([]) === null);
    t("normal yesterday: no line", s([...usual(5), { date: "2026-10-15", sales: 9000 }]) === null);
    t("exactly half: no line", s([...usual(5), { date: "2026-10-15", sales: 5000 }]) === null);
    let l = s([...usual(5), { date: "2026-10-15", sales: 3000 }]);
    t("30% of usual: Check with day, amount, percent and average", l && l.id === "salesdrop" && l.status === "warn" && /\(15 Oct\) sales were Rs 3,000, about 30% of the usual Rs 10,000 \(average of 5 earlier days\)/.test(l.detail), l);
    t("only 2 earlier days with sales: no line", s([...usual(2), { date: "2026-10-15", sales: 100 }]) === null);
    t("days with zero sales are not part of the average", s([...usual(3), { date: "2026-10-11", sales: 0 }, { date: "2026-10-15", sales: 100 }]).detail.includes("average of 3 earlier days"));
    t("small shop (average under Rs 3,000): no line", s([...usual(5, 2000), { date: "2026-10-15", sales: 100 }]) === null);
    t("no order yesterday at all: no line (Step 181 covers it)", s(usual(5)) === null);
    t("today and older-than-window rows are ignored", s([...usual(5), { date: "2026-10-15", sales: 9000 }, { date: "2026-10-16", sales: 1 }, { date: "2026-10-01", sales: 99999 }]) === null);
    t("bad rows do not crash", s([null, {}, { date: "bad", sales: 5 }]) === null);
    t("a failing query gives no line", check.salesDrop(today, () => { throw new Error("x"); }) === null);
    t("bad date gives no line", check.salesDrop("nope", () => []) === null);
    const rr = check.dailySalesRows(today);
    t("real query on an empty database: no rows", Array.isArray(rr) && rr.length === 0, rr);
    const r = await check.run({ today });
    t("real run: Shop check still works, no sales-dropped line", r.checks.length > 5 && !r.checks.find((c) => c.id === "salesdrop"), r.checks.map((c) => c.id));
  } catch (e) { t("test crashed", false, String(e && e.stack || e)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  try { db.close && db.close(); } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})();
