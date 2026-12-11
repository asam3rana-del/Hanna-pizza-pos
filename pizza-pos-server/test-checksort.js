// Step 199: self-test of the sorting of Shop check lines (Problem first, then Check, then OK) on a throw-away copy with its own empty database.
// Run:  node test-checksort.js    -> PASS/FAIL lines; exit code 1 if anything fails.
process.env.TZ = "UTC";
const fs = require("fs"), os = require("os"), path = require("path");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-chksort-"));
for (const f of fs.readdirSync(__dirname)) if (f.endsWith(".js") && !f.startsWith("test-")) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
const realLog = console.log; console.log = () => {};
let db, check;
try { db = require(path.join(tmp, "db.js")); check = require(path.join(tmp, "check.js")); } finally { console.log = realLog; }
(async () => {
  try {
    const c = (id, status) => ({ id, status });
    const ids = (l) => l.map((x) => x.id).join(",");
    t("not a list gives an empty list", check.sortChecks(null).length === 0 && check.sortChecks(undefined).length === 0 && check.sortChecks("x").length === 0);
    t("empty list stays empty", check.sortChecks([]).length === 0);
    t("Problem, then Check, then OK", ids(check.sortChecks([c("a", "ok"), c("b", "warn"), c("c", "bad"), c("d", "ok")])) === "c,b,a,d");
    t("order inside a group is kept", ids(check.sortChecks([c("a", "warn"), c("b", "bad"), c("c", "warn"), c("d", "bad"), c("e", "warn")])) === "b,d,a,c,e");
    t("unknown status and bad entries go last, no crash", ids(check.sortChecks([c("a", "zzz"), c("b", "ok"), null, c("c", "bad")]).filter(Boolean)) === "c,b,a");
    const src = [c("a", "ok"), c("b", "bad")];
    check.sortChecks(src);
    t("the original list is not changed", ids(src) === "a,b");
    const r = await check.run({ today: "2026-10-16" });
    const rank = { bad: 0, warn: 1, ok: 2 };
    let sorted = true; for (let i = 1; i < r.checks.length; i++) if (rank[r.checks[i].status] < rank[r.checks[i - 1].status]) sorted = false;
    t("real run: lines come sorted Problem, Check, OK", r.checks.length > 5 && sorted, r.checks.map((x) => x.status));
    t("real run: summary counts still add up", r.summary.ok + r.summary.warn + r.summary.bad === r.checks.length, r.summary);
  } catch (e) { t("test crashed", false, String(e && e.stack || e)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  try { db.close && db.close(); } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})();
