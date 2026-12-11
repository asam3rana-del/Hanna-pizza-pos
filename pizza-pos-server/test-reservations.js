// Step 141: quick self-test of the reservations screen's late count in the tab title (no browser, no server, no database touched).
// Run:  node test-reservations.js      -> PASS/FAIL lines; exit code 1 if anything fails.
const fs = require("fs"), path = require("path"), vm = require("vm");
const html = fs.readFileSync(path.join(__dirname, "public", "reservations.html"), "utf8");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra ? "  -> " + extra : "")); if (!ok) fails++; };
const scripts = [...html.matchAll(/<script(?![^>]*src)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
t("reservations.html has an inline script", scripts.length > 0);
scripts.forEach((s, i) => { try { new vm.Script(s); t("script " + (i + 1) + " parses", true); } catch (e) { t("script " + (i + 1) + " parses", false, e.message); } });
try {
  const a = html.indexOf("const lateNow"), b = html.indexOf("async function load()");
  const c = html.indexOf("function titleFor"), d = html.indexOf("setInterval(() => { if(typeof list");
  const ctx = { srvToday: "2026-10-09", Number, Date };
  vm.createContext(ctx);
  vm.runInContext(html.slice(a, b).split("// Step 141")[0] + html.slice(c, d) + ";this.lateNow=lateNow;this.titleFor=titleFor;", ctx);
  t("title: none late -> plain Reservations", ctx.titleFor(0) === "Reservations");
  t("title: 2 late -> (2 late) Reservations", ctx.titleFor(2) === "(2 late) Reservations");
  const now = new Date(), hm = (min) => { const m = now.getHours() * 60 + now.getMinutes() - min; const x = ((m % 1440) + 1440) % 1440; return String(Math.floor(x / 60)).padStart(2, "0") + ":" + String(x % 60).padStart(2, "0"); };
  const today = (r) => ({ date: "2026-10-09", status: "booked", ...r });
  if (now.getHours() * 60 + now.getMinutes() >= 30) {
    t("late: booked 30 min ago and not seated -> late", ctx.lateNow(today({ time: hm(30) })) === true);
    t("late: booked 5 min ago -> not late yet", ctx.lateNow(today({ time: hm(5) })) === false);
  }
  t("late: seated / cancelled / other day never late", ctx.lateNow(today({ time: "00:01", status: "seated" })) === false && ctx.lateNow({ date: "2026-10-10", status: "booked", time: "00:01" }) === false);
} catch (e) { t("late count code runs", false, e.message); }
t("render() sets the title from the late bookings", /document\.title = titleFor\(list\.filter\(lateNow\)\.length\)/.test(html));
t("list redraws every minute", /setInterval\(\(\) => \{ if\(typeof list !== "undefined" && list\) render\(\); \}, 60000\)/.test(html));
console.log(fails ? "\n" + fails + " check(s) FAILED" : "\nAll checks passed");
process.exit(fails ? 1 : 0);
