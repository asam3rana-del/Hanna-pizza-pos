// Step 180: self-test of the "Big discount on one order" line in Shop check on a throw-away copy with its own empty database.
// Run:  node test-checkbigdiscount.js    -> PASS/FAIL lines; exit code 1 if anything fails.
process.env.TZ = "UTC";
const fs = require("fs"), os = require("os"), path = require("path");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-chkbd-"));
for (const f of fs.readdirSync(__dirname)) if (f.endsWith(".js") && !f.startsWith("test-")) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
const realLog = console.log; console.log = () => {};
let db, check;
try { db = require(path.join(tmp, "db.js")); check = require(path.join(tmp, "check.js")); } finally { console.log = realLog; }
(async () => {
  try {
    const today = "2026-10-16", s = (rows) => check.bigOrderDiscounts(today, () => rows);
    const o = (no, discount, subtotal, staff = "Ali") => ({ order_no: no, staff, date: "2026-10-14", subtotal, discount });
    t("no rows: no line", s([]) === null);
    t("Rs 499 off: no line", s([o(1, 499, 1000)]) === null);
    t("Rs 600 off Rs 3,000 (20%): no line", s([o(1, 600, 3000)]) === null);
    let l = s([o(12, 600, 1500)]);
    t("Rs 600 off Rs 1,500 (40%): Check with order, amount, percent, person, day", l && l.id === "bigdiscount" && l.status === "warn" && /#12 Rs 600 off Rs 1,500 \(40%\) by Ali, 14 Oct/.test(l.detail), l);
    l = s([o(13, 1000, 2000)]);
    t("Rs 1,000 off Rs 2,000 (50%): Problem", l && l.status === "bad", l);
    t("Rs 1,000 off Rs 3,000 (33%): only Check", s([o(14, 1000, 3000)]).status === "warn");
    l = s([1, 2, 3, 4, 5].map((i) => o(i, 500 + i * 10, 1000, "S" + i)));
    t("many: biggest 3 first, rest counted", /\(and 2 more\)/.test(l.detail) && l.detail.indexOf("S5") < l.detail.indexOf("S3"), l);
    l = s([{ order_no: null, staff: null, date: "bad", subtotal: 0, discount: 800 }]);
    t("missing data and zero subtotal still work", l && /#\? Rs 800 off Rs 0 \(100%\) by unknown/.test(l.detail), l);
    t("a failing query gives no line", check.bigOrderDiscounts(today, () => { throw new Error("x"); }) === null);
    t("bad date gives no line", check.bigOrderDiscounts("nope", () => []) === null);
    const rr = check.bigDiscountRows(today);
    t("real query on an empty database: no rows", Array.isArray(rr) && rr.length === 0, rr);
    const r = await check.run({ today });
    t("real run: Shop check still works, no big-discount line", r.checks.length > 5 && !r.checks.find((c) => c.id === "bigdiscount"), r.checks.map((c) => c.id));
  } catch (e) { t("test crashed", false, String(e && e.stack || e)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  try { db.close && db.close(); } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})();
