// Step 196: self-test of the "Cancelled after going out (share)" line in Shop check on a throw-away copy with its own empty database.
// Run:  node test-checklatecancelshare.js    -> PASS/FAIL lines; exit code 1 if anything fails.
process.env.TZ = "UTC";
const fs = require("fs"), os = require("os"), path = require("path");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-chklc-"));
for (const f of fs.readdirSync(__dirname)) if (f.endsWith(".js") && !f.startsWith("test-")) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
const realLog = console.log; console.log = () => {};
let db, check;
try { db = require(path.join(tmp, "db.js")); check = require(path.join(tmp, "check.js")); } finally { console.log = realLog; }
(async () => {
  try {
    const today = "2026-10-16", s = (rows) => check.lateCancelShare(today, () => rows);
    t("no rows: no line", s([]) === null);
    t("under 10 delivery orders: too few to judge, no line", s([{ total: 9, cancelled: 9 }]) === null);
    t("no cancelled orders: no line", s([{ total: 100, cancelled: 0 }]) === null);
    t("9%: no line", s([{ total: 100, cancelled: 9 }]) === null);
    let l = s([{ total: 100, cancelled: 10 }]);
    t("10%: Check with counts and percent", l && l.id === "latecancelshare" && l.status === "warn" && /10 of 100 delivery orders \(10%\)/.test(l.detail), l);
    t("19% is still Check", s([{ total: 100, cancelled: 19 }]).status === "warn");
    t("20% is Problem", s([{ total: 100, cancelled: 20 }]).status === "bad");
    t("a single row object (not a list) works", s({ total: 50, cancelled: 6 }).status === "warn");
    t("several rows are added up", s([{ total: 6, cancelled: 1 }, { total: 14, cancelled: 2 }]).status === "warn");
    t("null values do not crash", s([{ total: null, cancelled: null }]) === null);
    t("impossible numbers (cancelled > total) give no line", s({ total: 30, cancelled: 40 }) === null);
    t("bad rows do not crash", s([null, {}, { total: "x" }]) === null);
    t("a failing query gives no line", check.lateCancelShare(today, () => { throw new Error("x"); }) === null);
    t("bad date gives no line", check.lateCancelShare("nope", () => [{ total: 100, cancelled: 50 }]) === null);
    const rr = check.lateCancelShareRows(today);
    t("real query on an empty database: no orders", Array.isArray(rr) && !(Number(rr[0].total) > 0), rr);
    const r = await check.run({ today });
    t("real run: Shop check still works, no late-cancel-share line", r.checks.length > 5 && !r.checks.find((c) => c.id === "latecancelshare"), r.checks.map((c) => c.id));
  } catch (e) { t("test crashed", false, String(e && e.stack || e)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  try { db.close && db.close(); } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})();
