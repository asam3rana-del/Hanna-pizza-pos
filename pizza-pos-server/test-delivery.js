// Step 126: quick self-test of the delivery board's order card (no browser, no server, no database touched).
// Run:  node test-delivery.js      -> PASS/FAIL lines; exit code 1 if anything fails.
const fs = require("fs"), path = require("path"), vm = require("vm");
const html = fs.readFileSync(path.join(__dirname, "public", "delivery.html"), "utf8");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra ? "  -> " + extra : "")); if (!ok) fails++; };
const scripts = [...html.matchAll(/<script(?![^>]*src)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
t("delivery.html has an inline script", scripts.length > 0);
scripts.forEach((s, i) => { try { new vm.Script(s); t("script " + (i + 1) + " parses", true); } catch (e) { t("script " + (i + 1) + " parses", false, e.message); } });
try {
  const a = html.indexOf("function waitTag"), b = html.indexOf("function render()");
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const ctx = { esc, money: (n) => "Rs " + Math.round(n), due: () => 0, mins: (iso) => Number(iso), riders: [] };
  vm.createContext(ctx); vm.runInContext(html.slice(a, b) + ";this.card=card;this.waitTag=waitTag;", ctx);
  const o = { id: 1, order_no: 9, created_at: "5", out_at: "10", status: "ready", total: 1500, items: [
    { qty: 2, item_name: "Fajita", size: "Large", note: "no onion <b>" }, { qty: 1, item_name: "Fries", size: "Regular", note: "" }, { qty: 0, item_name: "Gone", note: "x" }] };
  const c = ctx.card(o, "w");
  t("card: items listed with size", c.includes("2× Fajita (Large)") && c.includes("1× Fries"));
  t("card: item note shown after its item, escaped", c.includes("<i>[no onion &lt;b&gt;]</i>") && !c.includes("<b>]"));
  t("card: an item without a note has no empty brackets", !c.includes("Fries <i>") && !c.includes("[]"));
  t("card: removed (0 qty) item not shown", !c.includes("Gone"));
} catch (e) { t("card code runs", false, e.message); }
// Step 136: waiting time and late "out" minutes
try {
  const a2 = html.indexOf("function waitTag"), b2 = html.indexOf("function render()");
  const ctx2 = { esc: (s) => String(s ?? ""), money: (n) => "Rs " + Math.round(n), due: () => 0, mins: (iso) => Number(iso), riders: [] };
  vm.createContext(ctx2); vm.runInContext(html.slice(a2, b2) + ";this.card=card;this.waitTag=waitTag;", ctx2);
  const base = { id: 1, order_no: 9, status: "ready", total: 100, items: [] };
  t("waiting: 5 min shown plain", ctx2.waitTag({ created_at: "5" }) === '<div class="it ">Waiting 5 min</div>');
  t("waiting: yellow from 20 min, red from 30", /warnTxt">Waiting 20 min/.test(ctx2.waitTag({ created_at: "20" })) && /it due">Waiting 30 min/.test(ctx2.waitTag({ created_at: "30" })));
  t("waiting: no time known -> nothing", ctx2.waitTag({}) === "");
  t("waiting card shows the waiting line", ctx2.card({ ...base, created_at: "12" }, "w").includes("Waiting 12 min"));
  t("out card: under 45 min plain, from 45 min red", /out 44 min</.test(ctx2.card({ ...base, out_at: "44", rider_name: "Ali" }, "o")) && /out <b class="due">45 min<\/b>/.test(ctx2.card({ ...base, out_at: "45", rider_name: "Ali" }, "o")));
} catch (e) { t("waiting code runs", false, e.message); }
// Step 140: ready-for-rider count in the tab title
try {
  const a3 = html.indexOf("function readyCount"), b3 = html.indexOf("function render()");
  const ctx3 = {}; vm.createContext(ctx3); vm.runInContext(html.slice(a3, b3) + ";this.readyCount=readyCount;this.titleFor=titleFor;", ctx3);
  const L = [{ status: "ready", delivery_status: null }, { status: "ready", delivery_status: "assigned" }, { status: "preparing", delivery_status: null }, { status: "new", delivery_status: "assigned" }, { status: "ready", delivery_status: "out" }, { status: "served", delivery_status: "failed" }];
  t("ready count: cooked orders still waiting for a rider (assigned or failed included), not out, not still cooking", ctx3.readyCount(L) === 3);
  t("title: (3 ready) Delivery, or plain Delivery when none", ctx3.titleFor(3) === "(3 ready) Delivery" && ctx3.titleFor(0) === "Delivery");
  t("render() sets the title from the waiting list", /document\.title = titleFor\(readyCount\(w\)\)/.test(html));
} catch (e) { t("title code runs", false, e.message); }
console.log(fails ? "\n" + fails + " check(s) FAILED" : "\nAll checks passed");
process.exit(fails ? 1 : 0);
