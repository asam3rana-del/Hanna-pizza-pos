// Step 204: self-test of the "Repeated refund amount" line in Shop check on a throw-away copy with its own empty database.
// Run:  node test-checkrepeatrefund.js    -> PASS/FAIL lines; exit code 1 if anything fails.
process.env.TZ = "UTC";
const fs = require("fs"), os = require("os"), path = require("path");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-chkrr-"));
for (const f of fs.readdirSync(__dirname)) if (f.endsWith(".js") && !f.startsWith("test-")) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
const realLog = console.log; console.log = () => {};
let db, check;
try { db = require(path.join(tmp, "db.js")); check = require(path.join(tmp, "check.js")); } finally { console.log = realLog; }
(async () => {
  try {
    const today = "2026-10-16", s = (rows) => check.repeatedRefund(today, () => rows);
    t("no rows: no line", s([]) === null);
    t("2 times: no line", s([{ staff: "Ali", amount: 1000, n: 2 }]) === null);
    t("3 times but under Rs 200: no line", s([{ staff: "Ali", amount: 199, n: 5 }]) === null);
    let l = s([{ staff: "Ali", amount: 1000, n: 3 }]);
    t("3 times: Check with who, amount, times and total", l && l.id === "repeatrefund" && l.status === "warn" && /Ali: Rs 1,000 x 3 \(Rs 3,000\)/.test(l.detail), l);
    t("5 times is still Check", s([{ staff: "Ali", amount: 1000, n: 5 }]).status === "warn");
    t("6 times is Problem", s([{ staff: "Ali", amount: 1000, n: 6 }]).status === "bad");
    t("most repeated first, 3 shown, rest counted", (() => { const x = s([{ staff: "A", amount: 600, n: 3 }, { staff: "B", amount: 700, n: 5 }, { staff: "C", amount: 800, n: 4 }, { staff: "D", amount: 900, n: 3 }]); return x.detail.indexOf("B:") < x.detail.indexOf("C:") && x.detail.indexOf("C:") < x.detail.indexOf("D:") && /\(and 1 more\)/.test(x.detail) && !/A: Rs 600/.test(x.detail); })());
    t("empty staff name shows as unknown", /unknown: Rs 1,000/.test(s([{ staff: "", amount: 1000, n: 3 }]).detail));
    t("text numbers (from the database) work", s([{ staff: "Ali", amount: "1000", n: "3" }]).status === "warn");
    t("bad rows do not crash", s([null, {}, { staff: "x", amount: "y", n: "z" }]) === null);
    t("a failing query gives no line", check.repeatedRefund(today, () => { throw new Error("x"); }) === null);
    t("bad date gives no line", check.repeatedRefund("nope", () => [{ staff: "Ali", amount: 1000, n: 9 }]) === null);
    const rr = check.repeatRefundRows(today);
    t("real query on an empty database: nothing", Array.isArray(rr) && rr.length === 0, rr);
    const r = await check.run({ today });
    t("real run: Shop check still works, no repeated-refund line", r.checks.length > 5 && !r.checks.find((c) => c.id === "repeatrefund"), r.checks.map((c) => c.id));
  } catch (e) { t("test crashed", false, String(e && e.stack || e)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  try { db.close && db.close(); } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})();
