// Step 183: self-test of the "Orders without a name" line in Shop check on a throw-away copy with its own empty database.
// Run:  node test-checknoname.js    -> PASS/FAIL lines; exit code 1 if anything fails.
process.env.TZ = "UTC";
const fs = require("fs"), os = require("os"), path = require("path");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-chknn-"));
for (const f of fs.readdirSync(__dirname)) if (f.endsWith(".js") && !f.startsWith("test-")) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
const realLog = console.log; console.log = () => {};
let db, check;
try { db = require(path.join(tmp, "db.js")); check = require(path.join(tmp, "check.js")); } finally { console.log = realLog; }
(async () => {
  try {
    const today = "2026-10-16", s = (rows) => check.ordersWithoutName(today, () => rows);
    t("no rows: no line", s([]) === null);
    t("count 0: no line", s([{ n: 0, amount: null }]) === null);
    let l = s([{ n: 1, amount: 850 }]);
    t("1 order: Check, singular, amount", l && l.id === "noname" && l.status === "warn" && /^1 order \(Rs 850\) in the last 7 days/.test(l.detail), l);
    l = s([{ n: 4, amount: 12400 }]);
    t("4 orders: Check, plural, amount", l && /^4 orders \(Rs 12,400\)/.test(l.detail) && l.status === "warn", l);
    t("never a Problem, even with many orders", s([{ n: 500, amount: 9e6 }]).status === "warn");
    t("a single row object (not a list) works", s({ n: 2, amount: 100 }) !== null);
    t("null amount does not crash", /Rs 0/.test(s([{ n: 2, amount: null }]).detail));
    t("bad rows do not crash", s([null, {}, { n: "x" }]) === null);
    t("a failing query gives no line", check.ordersWithoutName(today, () => { throw new Error("x"); }) === null);
    t("bad date gives no line", check.ordersWithoutName("nope", () => []) === null);
    const rr = check.noNameRows(today);
    t("real query on an empty database: count 0", Array.isArray(rr) && rr.every((r) => Number(r.n) === 0), rr);
    const r = await check.run({ today });
    t("real run: Shop check still works, no without-name line", r.checks.length > 5 && !r.checks.find((c) => c.id === "noname"), r.checks.map((c) => c.id));
  } catch (e) { t("test crashed", false, String(e && e.stack || e)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  try { db.close && db.close(); } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})();
