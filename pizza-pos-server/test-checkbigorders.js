// Step 188: self-test of the "Very big order" line in Shop check on a throw-away copy with its own empty database.
// Run:  node test-checkbigorders.js    -> PASS/FAIL lines; exit code 1 if anything fails.
process.env.TZ = "UTC";
const fs = require("fs"), os = require("os"), path = require("path");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-chkvb-"));
for (const f of fs.readdirSync(__dirname)) if (f.endsWith(".js") && !f.startsWith("test-")) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
const realLog = console.log; console.log = () => {};
let db, check;
try { db = require(path.join(tmp, "db.js")); check = require(path.join(tmp, "check.js")); } finally { console.log = realLog; }
(async () => {
  try {
    const today = "2026-10-16", s = (rows) => check.veryBigOrders(today, () => rows);
    const o = (no, subtotal, staff = "Ali") => ({ order_no: no, staff, date: "2026-10-14", subtotal });
    t("no rows: no line", s([]) === null);
    t("Rs 19,999 order: no line", s([o(1, 19999)]) === null);
    let l = s([o(12, 25000)]);
    t("Rs 25,000: Check with order, amount, person and day", l && l.id === "bigorders" && l.status === "warn" && /#12 Rs 25,000 by Ali, 14 Oct/.test(l.detail), l);
    t("never a Problem, even for a huge order", s([o(2, 9e7)]).status === "warn");
    l = s([1, 2, 3, 4, 5].map((i) => o(i, 20000 + i * 100, "S" + i)));
    t("many: biggest 3 first, rest counted", /\(and 2 more\)/.test(l.detail) && l.detail.indexOf("S5") < l.detail.indexOf("S3"), l);
    l = s([{ order_no: null, staff: null, date: "bad", subtotal: "30000" }]);
    t("missing data and string amount still work", l && /#\? Rs 30,000 by unknown\./.test(l.detail), l);
    t("bad rows do not crash", s([null, {}, { subtotal: "x" }]) === null);
    t("a failing query gives no line", check.veryBigOrders(today, () => { throw new Error("x"); }) === null);
    t("bad date gives no line", check.veryBigOrders("nope", () => []) === null);
    const rr = check.bigOrderRows(today);
    t("real query on an empty database: no rows", Array.isArray(rr) && rr.length === 0, rr);
    const r = await check.run({ today });
    t("real run: Shop check still works, no big-orders line", r.checks.length > 5 && !r.checks.find((c) => c.id === "bigorders"), r.checks.map((c) => c.id));
  } catch (e) { t("test crashed", false, String(e && e.stack || e)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  try { db.close && db.close(); } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})();
