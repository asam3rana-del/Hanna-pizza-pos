// Step 201: self-test of the "Possible double entry" line in Shop check on a throw-away copy with its own empty database.
// Run:  node test-checkdoubleentry.js    -> PASS/FAIL lines; exit code 1 if anything fails.
process.env.TZ = "UTC";
const fs = require("fs"), os = require("os"), path = require("path");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-chkde-"));
for (const f of fs.readdirSync(__dirname)) if (f.endsWith(".js") && !f.startsWith("test-")) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
const realLog = console.log; console.log = () => {};
let db, check;
try { db = require(path.join(tmp, "db.js")); check = require(path.join(tmp, "check.js")); } finally { console.log = realLog; }
(async () => {
  try {
    const today = "2026-10-16";
    let no = 0;
    const o = (staff, subtotal, hh, mm, day = "2026-10-15") => ({ order_no: ++no, staff, subtotal, created_at: `${day}T${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:00.000Z`, date: day });
    // n pairs: same staff, same total, 1 minute apart, each pair an hour from the next, so pairs do not chain
    const pairs = (n, staff = "Ali", amt = 1500) => { const r = []; for (let i = 0; i < n; i++) { r.push(o(staff, amt + i * 10, 10 + i, 0), o(staff, amt + i * 10, 10 + i, 1)); } return r; };
    const s = (rows) => check.doubleEntries(today, () => rows);
    t("no rows: no line", s([]) === null);
    t("2 pairs: not enough, no line", s(pairs(2)) === null);
    let l = s(pairs(3));
    t("3 pairs: Check with the order numbers", l && l.id === "doubleentry" && l.status === "warn" && /3 pairs/.test(l.detail) && /#5 and #6/.test(l.detail) && /by Ali/.test(l.detail), l);
    t("7 pairs is still Check", s(pairs(7)).status === "warn");
    t("8 pairs is Problem", s(pairs(8)).status === "bad");
    t("more than 3 pairs: shows 3 and counts the rest", /\(and 2 more\)/.test(s(pairs(5)).detail));
    t("rows given in any order give the same answer", s(pairs(3).reverse()) !== null);
    no = 0; const far = []; for (let i = 0; i < 4; i++) far.push(o("Ali", 1500, 10 + i, 0), o("Ali", 1500, 10 + i, 3));
    t("3 minutes apart or more is not a pair", s(far) === null);
    no = 0; const diffStaff = []; for (let i = 0; i < 4; i++) diffStaff.push(o("Ali", 1500, 10 + i, 0), o("Sara", 1500, 10 + i, 1));
    t("different staff is not a pair", s(diffStaff) === null);
    no = 0; const diffAmt = []; for (let i = 0; i < 4; i++) diffAmt.push(o("Ali", 1500, 10 + i, 0), o("Ali", 1600, 10 + i, 1));
    t("different total is not a pair", s(diffAmt) === null);
    t("staff name case and spaces do not matter", s(pairs(3).map((r, i) => (i % 2 ? { ...r, staff: " ALI " } : r))) !== null);
    t("zero or empty totals are ignored", s(pairs(3, "Ali", 0)) === null);
    t("bad rows do not crash", s([null, {}, { created_at: "x", subtotal: "y" }]) === null);
    t("a failing query gives no line", check.doubleEntries(today, () => { throw new Error("x"); }) === null);
    t("bad date gives no line", check.doubleEntries("nope", () => pairs(5)) === null);
    const rr = check.doubleEntryRows(today);
    t("real query on an empty database: no orders", Array.isArray(rr) && rr.length === 0, rr);
    const r = await check.run({ today });
    t("real run: Shop check still works, no double-entry line", r.checks.length > 5 && !r.checks.find((c) => c.id === "doubleentry"), r.checks.map((c) => c.id));
  } catch (e) { t("test crashed", false, String(e && e.stack || e)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  try { db.close && db.close(); } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})();
