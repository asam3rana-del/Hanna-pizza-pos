// Step 207: self-test of the "Money without a staff name" line in Shop check on a throw-away copy with its own empty database.
// Run:  node test-checknostaffmoney.js    -> PASS/FAIL lines; exit code 1 if anything fails.
const fs = require("fs"), os = require("os"), path = require("path");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-chknsm-"));
for (const f of fs.readdirSync(__dirname)) if (f.endsWith(".js") && !f.startsWith("test-")) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
const realLog = console.log; console.log = () => {};
let db, check;
try { db = require(path.join(tmp, "db.js")); check = require(path.join(tmp, "check.js")); } finally { console.log = realLog; }
(async () => {
  try {
    const today = "2026-10-17";
    const e = (what, amount, date = "2026-10-16") => ({ what, amount, date });
    const s = (rows) => check.noStaffMoney(today, () => rows);
    t("no rows: no line", s([]) === null);
    let l = s([e("Refund", 500)]);
    t("1 entry: Check, with what, amount and day", l && l.id === "nostaffmoney" && l.status === "warn" && /1 refund \/ cash in-out entry in the last 7 days has no staff name/.test(l.detail) && /Refund Rs 500, 16 Oct/.test(l.detail), l);
    l = s([e("Cash out", 1200, "2026-10-15"), e("Cash in", 300, "2026-10-16")]);
    t("2 entries: plural, latest day first", /2 refund \/ cash in-out entries .* have no staff name/.test(l.detail) && l.detail.indexOf("16 Oct") < l.detail.indexOf("15 Oct"), l);
    const many = (n) => Array.from({ length: n }, (_, i) => e("Refund", 100 + i));
    t("4 entries is still Check", s(many(4)).status === "warn");
    t("5 entries is Problem", s(many(5)).status === "bad");
    t("more than 3: shows 3 and counts the rest", /\(and 2 more\)/.test(s(many(5)).detail));
    t("amount is rounded with a thousands comma", /Rs 12,346/.test(s([e("Cash out", 12345.6)]).detail));
    t("missing what shows as Entry", /Entry Rs 50/.test(s([{ amount: 50, date: "2026-10-16" }]).detail));
    t("bad rows do not crash", s([null, {}, { date: "x" }]) === null);
    t("a failing query gives no line", check.noStaffMoney(today, () => { throw new Error("x"); }) === null);
    t("bad date gives no line", check.noStaffMoney("nope", () => many(5)) === null);
    const rr = check.noStaffMoneyRows(today);
    t("real query on an empty database: no entries", Array.isArray(rr) && rr.length === 0, rr);
    const run = await check.run({ today });
    t("real run: Shop check still works, no such line", run.checks.length > 5 && !run.checks.find((c) => c.id === "nostaffmoney"), run.checks.map((c) => c.id));
  } catch (x) { t("test crashed", false, String(x && x.stack || x)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  try { db.close && db.close(); } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})();
