// Step 214: self-test of the "Money on a day with no orders" line in Shop check on a throw-away copy with its own empty database.
// Run:  node test-checkmoneynoorders.js    -> PASS/FAIL lines; exit code 1 if anything fails.
const fs = require("fs"), os = require("os"), path = require("path");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-chkmn-"));
for (const f of fs.readdirSync(__dirname)) if (f.endsWith(".js") && !f.startsWith("test-")) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
const realLog = console.log; console.log = () => {};
let db, check;
try { db = require(path.join(tmp, "db.js")); check = require(path.join(tmp, "check.js")); } finally { console.log = realLog; }
(async () => {
  try {
    const today = "2026-10-17";
    const r = (date, n = 2, amount = 500) => ({ date, n, amount });
    const s = (rows) => check.moneyNoOrders(today, () => rows);
    t("no rows: no line", s([]) === null);
    let l = s([r("2026-10-15", 1, 1500)]);
    t("1 day: Check, with the day, entry and amount", l && l.id === "moneynoorders" && l.status === "warn" && /1 day in the last 7 had/.test(l.detail) && /15 Oct \(1 entry, Rs 1,500\)/.test(l.detail), l);
    t("2 days: still Check, plural entries", s([r("2026-10-15"), r("2026-10-14")]).status === "warn" && /2 entries/.test(s([r("2026-10-15")]).detail));
    t("3 days: Problem", s([r("2026-10-15"), r("2026-10-14"), r("2026-10-13")]).status === "bad");
    l = s([r("2026-10-11"), r("2026-10-15"), r("2026-10-13"), r("2026-10-14"), r("2026-10-12")]);
    t("more than 3: latest 3 first and the rest counted", /\(and 2 more\)/.test(l.detail) && l.detail.indexOf("15 Oct") < l.detail.indexOf("14 Oct"), l);
    t("today is not looked at", s([r(today)]) === null);
    t("a day older than 7 days is not looked at", s([r("2026-10-09")]) === null);
    t("exactly 7 days back is looked at", s([r("2026-10-10")]) !== null);
    t("zero or bad counts are ignored", s([r("2026-10-15", 0), r("nope"), null, {}]) === null);
    t("a missing amount shows Rs 0", /Rs 0/.test(s([{ date: "2026-10-15", n: 1 }]).detail));
    t("a failing query gives no line", check.moneyNoOrders(today, () => { throw new Error("x"); }) === null);
    t("bad date gives no line", check.moneyNoOrders("nope", () => [r("2026-10-15")]) === null);
    const rr = check.moneyNoOrdersRows(today);
    t("real query on an empty database: no days", Array.isArray(rr) && rr.length === 0, rr);
    const run = await check.run({ today });
    t("real run: Shop check still works, no such line", run.checks.length > 5 && !run.checks.find((c) => c.id === "moneynoorders"), run.checks.map((c) => c.id));
  } catch (x) { t("test crashed", false, String(x && x.stack || x)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  try { db.close && db.close(); } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})();
