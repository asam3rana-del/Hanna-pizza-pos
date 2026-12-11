// Step 222: self-test of the "Big cancelled orders" line in Shop check on a throw-away copy with its own empty database.
// Run:  node test-checkbigcancels.js    -> PASS/FAIL lines; exit code 1 if anything fails.
const fs = require("fs"), os = require("os"), path = require("path");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-chkbc-"));
for (const f of fs.readdirSync(__dirname)) if (f.endsWith(".js") && !f.startsWith("test-")) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
const realLog = console.log; console.log = () => {};
let db, check;
try { db = require(path.join(tmp, "db.js")); check = require(path.join(tmp, "check.js")); } finally { console.log = realLog; }
(async () => {
  try {
    const today = "2026-10-17";
    let no = 0;
    const o = (subtotal, staff = "Ali", date = "2026-10-16") => ({ order_no: ++no, staff, date, subtotal });
    const s = (rows) => check.bigCancels(today, () => rows);
    t("no rows: no line", s([]) === null);
    t("below Rs 10,000: no line", s([o(9999), o(500)]) === null);
    no = 0;
    let l = s([o(10000, "Sara", "2026-10-15")]);
    t("exactly Rs 10,000: Check with number, amount, who and day", l && l.id === "bigcancels" && l.status === "warn" && /1 cancelled order of Rs 10,000 or more/.test(l.detail) && /#1 Rs 10,000 by Sara, 15 Oct/.test(l.detail), l);
    t("2 orders is Check, 3 is Problem", s([o(12000), o(15000)]).status === "warn" && s([o(12000), o(15000), o(20000)]).status === "bad");
    l = s([o(11000), o(25000), o(12000), o(30000), o(10500)]);
    t("more than 3: the 3 biggest first and the rest counted", /\(and 2 more\)/.test(l.detail) && l.detail.indexOf("Rs 30,000") < l.detail.indexOf("Rs 25,000") && l.detail.indexOf("Rs 25,000") < l.detail.indexOf("Rs 12,000"), l);
    t("empty staff name shows as unknown", /by unknown/.test(s([o(12000, "")]).detail));
    t("a missing date does not break the line", s([{ order_no: 7, staff: "Ali", subtotal: 12000 }]) !== null);
    t("bad rows do not crash", s([null, {}, { subtotal: "a" }, { subtotal: null }]) === null);
    t("a failing query gives no line", check.bigCancels(today, () => { throw new Error("x"); }) === null);
    t("bad date gives no line", check.bigCancels("nope", () => [o(12000)]) === null);
    const rr = check.bigCancelRows(today);
    t("real query on an empty database: no orders", Array.isArray(rr) && rr.length === 0, rr);
    const run = await check.run({ today });
    t("real run: Shop check still works, no such line", run.checks.length > 5 && !run.checks.find((c) => c.id === "bigcancels"), run.checks.map((c) => c.id));
  } catch (x) { t("test crashed", false, String(x && x.stack || x)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  try { db.close && db.close(); } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})();
