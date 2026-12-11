// Step 142: quick self-test of the Reports screen's "Stock used" and "Per piece" tables (no browser, no server, no database touched).
// Run:  node test-reports.js      -> PASS/FAIL lines; exit code 1 if anything fails.
const fs = require("fs"), path = require("path"), vm = require("vm");
const html = fs.readFileSync(path.join(__dirname, "public", "reports.html"), "utf8");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra ? "  -> " + extra : "")); if (!ok) fails++; };
const scripts = [...html.matchAll(/<script(?![^>]*src)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
t("reports.html has an inline script", scripts.length > 0);
scripts.forEach((s, i) => { try { new vm.Script(s); t("script " + (i + 1) + " parses", true); } catch (e) { t("script " + (i + 1) + " parses", false, e.message); } });
try {
  const a = html.indexOf("const qtyText"), b = html.indexOf("function render(s){");
  const ctx = { Math, Number, String, money: (n) => "Rs " + Math.round(n).toLocaleString("en-US"), esc: (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])) };
  vm.createContext(ctx); vm.runInContext(html.slice(a, b) + ";this.stockUsedHtml=stockUsedHtml;this.perPieceHtml=perPieceHtml;", ctx);
  const su = { cost: 675, items: [{ name: "Cheese", unit: "g", used: 500, cost: 600, left: 800, low: true }, { name: "Aata", unit: "g", used: 750, cost: 75, left: 20000, low: false }, { name: "Cola <b>", unit: "pcs", used: 1, cost: 0, left: 10, low: false }] };
  const h = ctx.stockUsedHtml(su);
  t("stock used: heading, total and one row per ingredient", /Stock used/.test(h) && /Rs 675/.test(h) && (h.match(/class="tr four"/g) || []).length === 3);
  t("stock used: quantity with unit, cost, left now", /500 g/.test(h) && /Rs 600/.test(h) && /20,000 g/.test(h));
  t("stock used: low stock marked red with a warning sign, others not", /color:#B02E33;font-weight:800">800 g ⚠/.test(h) && !/20,000 g ⚠/.test(h));
  t("stock used: no cost entered shows a dash; name is escaped", />-<\/span>/.test(h) && /Cola &lt;b&gt;/.test(h) && !/Cola <b>/.test(h));
  t("stock used: nothing used -> nothing shown", ctx.stockUsedHtml(null) === "" && ctx.stockUsedHtml({ items: [] }) === "");
  const ip = { perPiece: [{ name: "Fajita", size: "Large", qty: 2, price: 1400, costEach: 270, profitEach: 1130, profit: 2260, margin: 80.7 }, { name: "Cola", size: "Regular", qty: 1, price: 100, costEach: 120, profitEach: -20, profit: -20, margin: -20 }] };
  const p = ctx.perPieceHtml(ip);
  t("per piece: item with size, sold, price, cost, profit each", /Fajita \(Large\)/.test(p) && />2<\/span>/.test(p) && /Rs 1,400/.test(p) && /Rs 270/.test(p) && /Rs 1,130/.test(p));
  t("per piece: margin and total profit under the name", /80\.7% · total Rs 2,260/.test(p));
  t("per piece: Regular size has no bracket; a loss is red", !/Cola \(Regular\)/.test(p) && /color:#B02E33;font-weight:700">Rs -20/.test(p));
  t("per piece: nothing sold -> nothing shown", ctx.perPieceHtml(null) === "" && ctx.perPieceHtml({ perPiece: [] }) === "");
  t("both tables are part of the report page", /\$\{perPieceHtml\(s\.itemProfit\)\}/.test(html) && /\$\{stockUsedHtml\(s\.stockUsed\)\}/.test(html));
} catch (e) { t("report table code runs", false, e.message); }
console.log(fails ? "\n" + fails + " check(s) FAILED" : "\nAll checks passed");
process.exit(fails ? 1 : 0);
