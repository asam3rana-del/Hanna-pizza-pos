// Step 185: self-test of the "Many managers" line in Shop check on a throw-away copy with its own empty database.
// Run:  node test-checkmanagers.js    -> PASS/FAIL lines; exit code 1 if anything fails.
process.env.TZ = "UTC";
const fs = require("fs"), os = require("os"), path = require("path");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-chkmg-"));
for (const f of fs.readdirSync(__dirname)) if (f.endsWith(".js") && !f.startsWith("test-")) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
const realLog = console.log; console.log = () => {};
let db, check;
try { db = require(path.join(tmp, "db.js")); check = require(path.join(tmp, "check.js")); } finally { console.log = realLog; }
(async () => {
  try {
    const s = (v) => check.manyManagers(() => v);
    t("0 managers: no line (the Staff line handles that)", s({ n: 0 }) === null);
    t("1 manager: no line", s({ n: 1 }) === null);
    t("2 managers: no line", s({ n: 2 }) === null);
    let l = s({ n: 3 });
    t("3 managers: Check with the count", l && l.id === "managers" && l.status === "warn" && /^3 logins have the manager role/.test(l.detail), l);
    t("4 managers: still Check", s({ n: 4 }).status === "warn");
    t("5 managers: Problem", s({ n: 5 }).status === "bad");
    t("a plain number works", s(3) && s(3).status === "warn");
    t("a list of rows works", s([{ n: 6 }]).status === "bad");
    t("bad values do not crash", s(null) === null && s({}) === null && s("x") === null && s(undefined) === null);
    t("a failing query gives no line", check.manyManagers(() => { throw new Error("x"); }) === null);
    const rr = check.managerCount();
    t("real query on a fresh database: 0 or 1 manager, no line", rr && Number(rr.n) >= 0 && check.manyManagers() === null, rr);
    const r = await check.run({ today: "2026-10-16" });
    t("real run: Shop check still works, no many-managers line", r.checks.length > 5 && !r.checks.find((c) => c.id === "managers"), r.checks.map((c) => c.id));
  } catch (e) { t("test crashed", false, String(e && e.stack || e)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  try { db.close && db.close(); } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})();
