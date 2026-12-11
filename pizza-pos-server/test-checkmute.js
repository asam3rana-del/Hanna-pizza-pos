// Step 206: self-test of switching off Shop check lines (check-mute.json) on a throw-away copy with its own empty database.
// Run:  node test-checkmute.js    -> PASS/FAIL lines; exit code 1 if anything fails.
process.env.TZ = "UTC";
const fs = require("fs"), os = require("os"), path = require("path");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-chkmute-"));
for (const f of fs.readdirSync(__dirname)) if (f.endsWith(".js") && !f.startsWith("test-")) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
const realLog = console.log; console.log = () => {};
let db, check;
try { db = require(path.join(tmp, "db.js")); check = require(path.join(tmp, "check.js")); } finally { console.log = realLog; }
(async () => {
  try {
    const w = (name, text) => { const f = path.join(tmp, name); fs.writeFileSync(f, text); return f; };
    const c = (id, status = "warn") => ({ id, status });
    t("missing file hides nothing", check.loadMuted(path.join(tmp, "nope.json")).length === 0);
    t("broken file hides nothing", check.loadMuted(w("bad.json", "{oops")).length === 0);
    t("empty / wrong shape hides nothing", check.loadMuted(w("e.json", "{}")).length === 0 && check.loadMuted(w("n.json", "null")).length === 0 && check.loadMuted(w("s.json", '{"muted": "oddhours"}')).length === 0);
    t("{ muted: [...] } is read, trimmed and lower-cased", check.loadMuted(w("a.json", '{"muted": [" OddHours ", "alloutshare"]}')).join() === "oddhours,alloutshare");
    t("a plain list also works", check.loadMuted(w("b.json", '["oddhours"]')).join() === "oddhours");
    t("duplicates and empty names are dropped", check.loadMuted(w("d.json", '{"muted": ["oddhours", "oddhours", "", null, 5]}')).join() === "oddhours,5");
    t("the basic safety lines can not be hidden", check.loadMuted(w("m.json", '{"muted": ["db", "backup", "clock", "printers", "oddhours"]}')).join() === "oddhours");
    const list = [c("db", "ok"), c("oddhours"), c("bigorders"), c("alloutshare")];
    const r1 = check.applyMute(list, ["oddhours", "alloutshare", "nothere"]);
    t("muted lines are removed, the rest keep their order", r1.checks.map((x) => x.id).join() === "db,bigorders", r1);
    t("only ids that really hid something are reported", r1.muted.join() === "oddhours,alloutshare", r1);
    t("applyMute also refuses safety lines", check.applyMute(list, ["db"]).checks.length === 4);
    t("the original list is not changed", list.length === 4);
    t("nothing muted gives everything back", check.applyMute(list, []).checks.length === 4 && check.applyMute(list, undefined).checks.length === 4);
    t("bad input does not crash", check.applyMute(null, ["a"]).checks.length === 0 && check.applyMute([null, c("x")], ["x"]).checks.length === 1);
    const r = await check.run({ today: "2026-10-16" });
    t("real run: has a muted list and the summary matches the lines shown", Array.isArray(r.muted) && r.summary.ok + r.summary.warn + r.summary.bad === r.checks.length, r.summary);
    fs.writeFileSync(path.join(tmp, "check-mute.json"), '{"muted": ["menu", "db"]}');
    const r2 = await check.run({ today: "2026-10-16" });
    t("real run with check-mute.json: menu line hidden, database line still there", !r2.checks.find((x) => x.id === "menu") && !!r2.checks.find((x) => x.id === "db") && r2.muted.join() === "menu", { muted: r2.muted, ids: r2.checks.map((x) => x.id) });
  } catch (e) { t("test crashed", false, String(e && e.stack || e)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  try { db.close && db.close(); } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})();
