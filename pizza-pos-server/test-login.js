// Step 138: quick self-test of the login page's "last used" staff (no browser, no server, no database touched).
// Run:  node test-login.js      -> PASS/FAIL lines; exit code 1 if anything fails.
const fs = require("fs"), path = require("path"), vm = require("vm");
const html = fs.readFileSync(path.join(__dirname, "public", "login.html"), "utf8");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra ? "  -> " + extra : "")); if (!ok) fails++; };
const scripts = [...html.matchAll(/<script(?![^>]*src)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
t("login.html has an inline script", scripts.length > 0);
scripts.forEach((s, i) => { try { new vm.Script(s); t("script " + (i + 1) + " parses", true); } catch (e) { t("script " + (i + 1) + " parses", false, e.message); } });
try {
  const a = html.indexOf("function readLast"), b = html.indexOf("async function init()");
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  let stored = null, boom = false;
  const ctx = { esc, String, localStorage: { getItem: () => { if (boom) throw new Error("blocked"); return stored; } } };
  vm.createContext(ctx); vm.runInContext(html.slice(a, b) + ";this.readLast=readLast;this.orderStaff=orderStaff;this.nameButton=nameButton;", ctx);
  const staff = [{ id: 1, name: "Owner", role: "manager" }, { id: 2, name: "Ali", role: "waiter" }, { id: 3, name: "Kitchen", role: "kitchen" }];
  t("order: nothing remembered -> list unchanged", ctx.orderStaff(staff, null) === staff);
  t("order: last used person moves to the top, others keep their order", ctx.orderStaff(staff, "3").map((s) => s.id).join() === "3,1,2");
  t("order: id saved as text still matches a number id", ctx.orderStaff(staff, 2).map((s) => s.id).join() === "2,1,3");
  t("order: already first or no longer exists -> unchanged", ctx.orderStaff(staff, "1").map((s) => s.id).join() === "1,2,3" && ctx.orderStaff(staff, "99").map((s) => s.id).join() === "1,2,3");
  t("order: original list not modified", staff.map((s) => s.id).join() === "1,2,3");
  t("button: last used tag only on the remembered person", /last used/.test(ctx.nameButton(staff[2], "3")) && !/last used/.test(ctx.nameButton(staff[1], "3")) && !/last used/.test(ctx.nameButton(staff[1], null)));
  t("button: staff name is escaped", /&lt;b&gt;/.test(ctx.nameButton({ id: 4, name: "<b>", role: "waiter" }, null)));
  stored = "3"; t("readLast: returns the saved id", ctx.readLast() === "3");
  boom = true; t("readLast: blocked storage -> null, no crash", ctx.readLast() === null);
  t("login saves the staff id (never the PIN) after success", /localStorage\.setItem\("lastStaff", String\(who\.id\)\)/.test(html) && !/setItem\("[^"]*",\s*pin/.test(html));
} catch (e) { t("login code runs", false, e.message); }
console.log(fails ? "\n" + fails + " check(s) FAILED" : "\nAll checks passed");
process.exit(fails ? 1 : 0);
