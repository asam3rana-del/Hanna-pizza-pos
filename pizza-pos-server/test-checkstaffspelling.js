// Step 209: self-test of the "Staff name written differently" line in Shop check on a throw-away copy with its own empty database.
// Run:  node test-checkstaffspelling.js    -> PASS/FAIL lines; exit code 1 if anything fails.
const fs = require("fs"), os = require("os"), path = require("path");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-chkss-"));
for (const f of fs.readdirSync(__dirname)) if (f.endsWith(".js") && !f.startsWith("test-")) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
const realLog = console.log; console.log = () => {};
let db, check;
try { db = require(path.join(tmp, "db.js")); check = require(path.join(tmp, "check.js")); } finally { console.log = realLog; }
(async () => {
  try {
    const today = "2026-10-17";
    const n = (name, c) => ({ name, n: c });
    const s = (rows) => check.staffSpellings(today, () => rows);
    t("no rows: no line", s([]) === null);
    t("different people: no line", s([n("Ali", 10), n("Sara", 5)]) === null);
    t("the same spelling from several tables is one spelling", s([n("Ali", 10), n("Ali", 2), n("Ali", 1)]) === null);
    let l = s([n("Ali", 10), n("ali", 3)]);
    t("capital letters differ: Check with both spellings and counts", l && l.id === "staffspelling" && l.status === "warn" && /1 staff name is written/.test(l.detail) && /"Ali" \(10\) \/ "ali" \(3\)/.test(l.detail), l);
    t("extra spaces differ", s([n("Ali", 4), n("Ali ", 1), n(" ali  ", 1)]) !== null);
    t("spaces inside a name differ", s([n("Ali  Khan", 2), n("Ali Khan", 5)]) !== null);
    t("counts of one spelling from different tables are added", /"Ali" \(12\) \/ "ali" \(3\)/.test(s([n("Ali", 10), n("ali", 3), n("Ali", 2)]).detail));
    const many = [n("A", 1), n("a", 1), n("B", 2), n("b", 2), n("C", 3), n("c", 3), n("D", 4), n("d", 4), n("E", 5), n("e", 5)];
    l = s(many);
    t("more than 3 names: shows the 3 busiest and counts the rest", /5 staff names are written/.test(l.detail) && /\(and 2 more\)/.test(l.detail) && l.detail.indexOf('"E"') > -1 && l.detail.indexOf('"A"') === -1, l);
    t("it is never a Problem", s(many).status === "warn");
    t("bad rows do not crash", s([null, {}, { name: 5, n: 1 }, { name: "  ", n: 2 }, { name: "Ali", n: 0 }]) === null);
    t("a failing query gives no line", check.staffSpellings(today, () => { throw new Error("x"); }) === null);
    t("bad date gives no line", check.staffSpellings("nope", () => [n("Ali", 1), n("ali", 1)]) === null);
    const rr = check.staffSpellingRows(today);
    t("real query on an empty database: no rows", Array.isArray(rr) && rr.length === 0, rr);
    const run = await check.run({ today });
    t("real run: Shop check still works, no spelling line", run.checks.length > 5 && !run.checks.find((c) => c.id === "staffspelling"), run.checks.map((c) => c.id));
  } catch (x) { t("test crashed", false, String(x && x.stack || x)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  try { db.close && db.close(); } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})();
