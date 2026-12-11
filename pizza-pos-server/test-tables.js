// Step 137: quick self-test of the tables map tile (no browser, no server, no database touched).
// Run:  node test-tables.js      -> PASS/FAIL lines; exit code 1 if anything fails.
const fs = require("fs"), path = require("path"), vm = require("vm");
const html = fs.readFileSync(path.join(__dirname, "public", "tables.html"), "utf8");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra ? "  -> " + extra : "")); if (!ok) fails++; };
const scripts = [...html.matchAll(/<script(?![^>]*src)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
t("tables.html has an inline script", scripts.length > 0);
scripts.forEach((s, i) => { try { new vm.Script(s); t("script " + (i + 1) + " parses", true); } catch (e) { t("script " + (i + 1) + " parses", false, e.message); } });
try {
  const a = html.indexOf("function timeCls"), b = html.indexOf("function render()");
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const ctx = { esc, money: (n) => "Rs " + Math.round(n), mins: (x) => Number(x), hm12: (x) => x };
  vm.createContext(ctx); vm.runInContext(html.slice(a, b) + ";this.timeCls=timeCls;this.tile=tile;", ctx);
  t("time: bill 14 min plain, 15 min red", ctx.timeCls("bill", 14) === "" && ctx.timeCls("bill", 15) === "tLate");
  t("time: kitchen 29 min plain, 30 min yellow", ctx.timeCls("kitchen", 29) === "" && ctx.timeCls("kitchen", 30) === "tWarn");
  t("time: free table never coloured", ctx.timeCls("free", 500) === "");
  const tt = (state, since) => ctx.tile({ name: "4", state, since: String(since), orders: [{}], due: 100, reservation: null });
  t("tile: waiting-to-pay 20 min shows red minutes", /class="tLate">1 order · 20 min</.test(tt("bill", 20)));
  t("tile: kitchen 5 min shows plain minutes", /class="">1 order · 5 min</.test(tt("kitchen", 5)));
  t("tile: free table has no minutes line", !/min</.test(ctx.tile({ name: "5", state: "free", orders: [], reservation: null })));
  t("map redraws every minute", /setInterval\(\(\) => \{ if\(data && !tDlg\.open\) render\(\); \}, 60000\)/.test(html));
} catch (e) { t("tile code runs", false, e.message); }
console.log(fails ? "\n" + fails + " check(s) FAILED" : "\nAll checks passed");
process.exit(fails ? 1 : 0);
