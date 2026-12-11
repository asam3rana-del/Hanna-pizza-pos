// Step 178: self-test of the "Big cash out" line in Shop check on a throw-away copy with its own empty database.
// Run:  node test-checkbigout.js    -> PASS/FAIL lines; exit code 1 if anything fails.
process.env.TZ = "UTC";
const fs = require("fs"), os = require("os"), path = require("path");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-chkbo-"));
for (const f of fs.readdirSync(__dirname)) if (f.endsWith(".js") && !f.startsWith("test-")) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
const realLog = console.log; console.log = () => {};
let db, check;
try { db = require(path.join(tmp, "db.js")); check = require(path.join(tmp, "check.js")); } finally { console.log = realLog; }
(async () => {
  try {
    const today = "2026-10-16", s = (rows) => check.bigCashOut(today, () => rows);
    t("no rows: no line", s([]) === null);
    t("Rs 4,999 cash out: no line", s([{ staff: "Ali", date: "2026-10-15", category: "Other", amount: 4999 }]) === null);
    let l = s([{ staff: "Ali", date: "2026-10-14", category: "Ingredients", amount: 8000 }]);
    t("Rs 8,000: Check, names person, category, amount and day", l && l.id === "bigout" && l.status === "warn" && /Rs 8,000 by Ali \(Ingredients, 14 Oct\)/.test(l.detail), l);
    l = s([{ staff: "Ali", date: "2026-10-14", category: "Other", amount: 20000 }]);
    t("Rs 20,000: Problem", l && l.status === "bad", l);
    l = s([1, 2, 3, 4, 5].map((i) => ({ staff: "S" + i, date: "2026-10-15", category: "Other", amount: 5000 + i * 100 })));
    t("many: biggest 3 named first, rest counted", /\(and 2 more\)/.test(l.detail) && l.detail.indexOf("S5") < l.detail.indexOf("S3"), l);
    l = s([{ staff: null, date: "bad", category: "", amount: 6000 }]);
    t("missing name, category and date still work", l && /by unknown \(no category\)/.test(l.detail), l);
    t("string amount does not crash", s([{ staff: "A", date: "2026-10-15", category: "x", amount: "7000" }]).status === "warn");
    t("a failing query gives no line", check.bigCashOut(today, () => { throw new Error("x"); }) === null);
    t("bad date gives no line", check.bigCashOut("nope", () => []) === null);
    const rr = check.bigOutRows(today);
    t("real query on an empty database: no rows", Array.isArray(rr) && rr.length === 0, rr);
    const r = await check.run({ today });
    t("real run: Shop check still works, no big-out line", r.checks.length > 5 && !r.checks.find((c) => c.id === "bigout"), r.checks.map((c) => c.id));
  } catch (e) { t("test crashed", false, String(e && e.stack || e)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  try { db.close && db.close(); } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})();
