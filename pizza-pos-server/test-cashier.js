// Step 119: quick self-test of the cashier screen's own code (no browser, no server, no database touched).
// Run:  node test-cashier.js      -> prints PASS/FAIL lines; exit code 1 if anything fails.
const fs = require("fs"), path = require("path"), vm = require("vm");
const html = fs.readFileSync(path.join(__dirname, "public", "cashier.html"), "utf8");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra ? "  -> " + extra : "")); if (!ok) fails++; };

// 1. every inline script parses
const scripts = [...html.matchAll(/<script(?![^>]*src)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
t("cashier.html has an inline script", scripts.length > 0);
scripts.forEach((s, i) => { try { new vm.Script(s); t("script " + (i + 1) + " parses", true); } catch (e) { t("script " + (i + 1) + " parses", false, e.message); } });

// 2. pull out the helper functions and run them on sample orders
const grab = (from, to) => { const a = html.indexOf(from), b = html.indexOf(to, a); return a >= 0 && b > a ? html.slice(a, b) : ""; };
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const money = (n) => "Rs " + Math.round(n);
const els = {}; const $ = (id) => els[id] || (els[id] = {});
let printed = 0;
const placedDlg = { open: false, showModal() { this.open = true; }, close() { this.open = false; } };
const ctx = { esc, money, $, placedDlg, printOrder: () => { printed++; }, localStorage: { getItem: () => null, setItem() {} }, setTimeout, clearTimeout, Math, Date, String, isNaN };
vm.createContext(ctx);
try {
  vm.runInContext(grab("function showPlaced", "// Step 114") + grab("function orderDetail", '$("osearch").oninput'), ctx);
  vm.runInContext(grab("function shortItems", "function paintDtBtn"), ctx);
} catch (e) { t("helper functions load", false, e.message); }

const order = { order_no: 7, total: 2650, status: "new", items: [
  { qty: 2, item_name: "Fajita", size: "Large", line_total: 2400, note: "no onion <b>" }, { qty: 1, item_name: "Fries", size: "Regular", line_total: 300 }, { qty: 0, item_name: "Removed", line_total: 0 }],
  discount: 100, discount_reason: "regular", delivery_fee: 50, customer_name: "Ali", phone: "0300", address: "Gulberg", note: "ring bell",
  created_at: "2026-10-07T12:30:00Z", kitchen_changes: ["ADDED 1x Cola"], pay_summary: [{ method: "Cash", tendered: 3000, applied: 2650 }] };
try {
  const d = ctx.orderDetail(order);
  t("detail: every item on its own line with price", d.includes("2× Fajita (Large)") && d.includes(">2400<") && d.includes("1× Fries") && d.includes(">300<"));
  t("detail: removed (0 qty) line not shown", !d.includes("Removed"));
  t("detail: item note shown and escaped", d.includes("no onion &lt;b&gt;") && !d.includes("<b>"));
  t("detail: discount with reason, delivery charge", d.includes("Discount (regular)") && d.includes("-100") && d.includes("Delivery charge"));
  t("detail: customer, phone, address, order note", ["Ali", "0300", "Gulberg", "Note: ring bell"].every((x) => d.includes(x)));
  t("detail: unseen kitchen change shown", d.includes("ADDED 1x Cola"));
  t("detail: paid by cash shows the bill amount (not the cash handed over)", d.includes("Paid by Cash</span><span>2650<") && !d.includes(">3000<"));
  t("detail: cancelled order has no paid-by line", !ctx.orderDetail({ ...order, status: "cancelled" }).includes("Paid by"));
  t("detail: order with no items does not crash", ctx.orderDetail({ items: [] }).includes("(no items)"));
  t("short: one comma line", ctx.shortItems(order).includes("2× Fajita (Large), 1× Fries"));
  ctx.showPlaced(order);
  t("placed box: title, total, opens", els.plTitle.textContent === "Order #7 placed" && els.plTotal.textContent === "Rs 2650" && placedDlg.open);
  els.plPrint.onclick(); t("placed box: Print bill closes it and prints", !placedDlg.open && printed === 1);
  ctx.showPlaced(order); els.plOk.onclick(); t("placed box: OK closes it", !placedDlg.open);
  clearTimeout(ctx.showPlaced.h);
} catch (e) { t("helper functions run", false, e.message); }

console.log(fails ? "\n" + fails + " check(s) FAILED" : "\nAll checks passed");
process.exit(fails ? 1 : 0);
