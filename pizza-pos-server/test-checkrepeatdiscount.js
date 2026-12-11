// Step 203: self-test of the "Repeated discount amount" line in Shop check on a throw-away copy with its own empty database.
// Run:  node test-checkrepeatdiscount.js    -> PASS/FAIL lines; exit code 1 if anything fails.
process.env.TZ = "UTC";
const fs = require("fs"), os = require("os"), path = require("path");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-chkrd-"));
for (const f of fs.readdirSync(__dirname)) if (f.endsWith(".js") && !f.startsWith("test-")) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
const realLog = console.log; console.log = () => {};
let db, check;
try { db = require(path.join(tmp, "db.js")); check = require(path.join(tmp, "check.js")); } finally { console.log = realLog; }
(async () => {
  try {
    const today = "2026-10-16", s = (rows) => check.repeatedDiscount(today, () => rows);
    t("no rows: no line", s([]) === null);
    t("4 times: no line", s([{ staff: "Ali", discount: 200, n: 4 }]) === null);
    t("5 times but under Rs 100: no line", s([{ staff: "Ali", discount: 99, n: 8 }]) === null);
    let l = s([{ staff: "Ali", discount: 200, n: 5 }]);
    t("5 times: Check with who, amount, times and total", l && l.id === "repeatdiscount" && l.status === "warn" && /Ali: Rs 200 off x 5 \(Rs 1,000\)/.test(l.detail), l);
    t("9 times is still Check", s([{ staff: "Ali", discount: 200, n: 9 }]).status === "warn");
    t("10 times is Problem", s([{ staff: "Ali", discount: 200, n: 10 }]).status === "bad");
    t("most repeated first, 3 shown, rest counted", (() => { const x = s([{ staff: "A", discount: 100, n: 5 }, { staff: "B", discount: 150, n: 8 }, { staff: "C", discount: 300, n: 6 }, { staff: "D", discount: 400, n: 5 }]); return x.detail.indexOf("B:") < x.detail.indexOf("C:") && x.detail.indexOf("C:") < x.detail.indexOf("D:") && /\(and 1 more\)/.test(x.detail) && !/A: Rs 100/.test(x.detail); })());
    t("empty staff name shows as unknown", /unknown: Rs 200/.test(s([{ staff: "", discount: 200, n: 5 }]).detail));
    t("text numbers (from the database) work", s([{ staff: "Ali", discount: "200", n: "5" }]).status === "warn");
    t("bad rows do not crash", s([null, {}, { staff: "x", discount: "y", n: "z" }]) === null);
    t("a failing query gives no line", check.repeatedDiscount(today, () => { throw new Error("x"); }) === null);
    t("bad date gives no line", check.repeatedDiscount("nope", () => [{ staff: "Ali", discount: 200, n: 9 }]) === null);
    const rr = check.repeatDiscountRows(today);
    t("real query on an empty database: nothing", Array.isArray(rr) && rr.length === 0, rr);
    const r = await check.run({ today });
    t("real run: Shop check still works, no repeated-discount line", r.checks.length > 5 && !r.checks.find((c) => c.id === "repeatdiscount"), r.checks.map((c) => c.id));
  } catch (e) { t("test crashed", false, String(e && e.stack || e)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  try { db.close && db.close(); } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})();
