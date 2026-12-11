// Step 176: self-test of the "Free orders" line in Shop check on a throw-away copy with its own empty database.
// Run:  node test-checkfreeorders.js    -> PASS/FAIL lines; exit code 1 if anything fails.
process.env.TZ = "UTC";
const fs = require("fs"), os = require("os"), path = require("path");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-chkfo-"));
for (const f of fs.readdirSync(__dirname)) if (f.endsWith(".js") && !f.startsWith("test-")) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
const realLog = console.log; console.log = () => {};
let db, check;
try { db = require(path.join(tmp, "db.js")); check = require(path.join(tmp, "check.js")); } finally { console.log = realLog; }
(async () => {
  try {
    const today = "2026-10-16", s = (rows) => check.freeOrders(today, () => rows);
    t("no rows: no line", s([]) === null);
    t("2 free orders by one person: no line", s([{ staff: "Ali", n: 2, amount: 9000 }]) === null);
    let l = s([{ staff: "Ali", n: 3, amount: 4100 }]);
    t("3 free orders: Check, names person, count and amount", l && l.id === "freeorders" && l.status === "warn" && /Ali: 3 free orders, Rs 4,100/.test(l.detail), l);
    l = s([{ staff: "Ali", n: 6, amount: 100 }]);
    t("6 free orders: Problem", l && l.status === "bad", l);
    l = s([1, 2, 3, 4, 5].map((i) => ({ staff: "S" + i, n: 2 + i, amount: 100 })));
    t("many people: first 3 named (most first), rest counted", /\(and 2 more\)/.test(l.detail) && l.detail.indexOf("S5") < l.detail.indexOf("S3"), l);
    t("missing staff name still works", /unknown: 3 free orders/.test(s([{ staff: null, n: 3, amount: 0 }]).detail));
    t("null amount does not crash", /Rs 0/.test(s([{ staff: "A", n: 3, amount: null }]).detail));
    t("a failing query gives no line", check.freeOrders(today, () => { throw new Error("x"); }) === null);
    t("bad date gives no line", check.freeOrders("nope", () => []) === null);
    const rr = check.freeOrderRows(today);
    t("real query on an empty database: no rows", Array.isArray(rr) && rr.length === 0, rr);
    const r = await check.run({ today });
    t("real run: Shop check still works, no free-orders line", r.checks.length > 5 && !r.checks.find((c) => c.id === "freeorders"), r.checks.map((c) => c.id));
  } catch (e) { t("test crashed", false, String(e && e.stack || e)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  try { db.close && db.close(); } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})();
