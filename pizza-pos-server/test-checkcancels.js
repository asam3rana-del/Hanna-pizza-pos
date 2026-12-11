// Step 175: self-test of the "Cancelled orders" line in Shop check on a throw-away copy with its own empty database.
// Run:  node test-checkcancels.js    -> PASS/FAIL lines; exit code 1 if anything fails.
process.env.TZ = "UTC";
const fs = require("fs"), os = require("os"), path = require("path");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-chkrf-"));
for (const f of fs.readdirSync(__dirname)) if (f.endsWith(".js") && !f.startsWith("test-")) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
const realLog = console.log; console.log = () => {};
let db, check;
try { db = require(path.join(tmp, "db.js")); check = require(path.join(tmp, "check.js")); } finally { console.log = realLog; }
(async () => {
  try {
    const today = "2026-10-16", s = (rows) => check.manyCancels(today, () => rows);
    t("no rows: no line", s([]) === null);
    t("4 cancelled by one person: no line", s([{ staff: "Ali", n: 4, amount: 9000 }]) === null);
    let l = s([{ staff: "Ali", n: 5, amount: 4100 }]);
    t("5 cancelled: Check, names person, count and amount", l && l.id === "cancels" && l.status === "warn" && /Ali: 5 cancelled, Rs 4,100/.test(l.detail), l);
    l = s([{ staff: "Ali", n: 10, amount: 100 }]);
    t("10 cancelled: Problem", l && l.status === "bad", l);
    l = s([1, 2, 3, 4, 5].map((i) => ({ staff: "S" + i, n: 4 + i, amount: 100 })));
    t("many people: first 3 named (most first), rest counted", /\(and 2 more\)/.test(l.detail) && l.detail.indexOf("S5") < l.detail.indexOf("S3"), l);
    t("missing staff name still works", /unknown: 5 cancelled/.test(s([{ staff: null, n: 5, amount: 0 }]).detail));
    t("null amount does not crash", /Rs 0/.test(s([{ staff: "A", n: 5, amount: null }]).detail));
    t("a failing query gives no line", check.manyCancels(today, () => { throw new Error("x"); }) === null);
    t("bad date gives no line", check.manyCancels("nope", () => []) === null);
    const rr = check.cancelRows(today);
    t("real query on an empty database: no rows", Array.isArray(rr) && rr.length === 0, rr);
    const r = await check.run({ today });
    t("real run: Shop check still works, no cancels line", r.checks.length > 5 && !r.checks.find((c) => c.id === "cancels"), r.checks.map((c) => c.id));
  } catch (e) { t("test crashed", false, String(e && e.stack || e)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  try { db.close && db.close(); } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})();
