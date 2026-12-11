// Step 120-131: quick self-test of the kitchen screen's cancelled-order alert, Totals bar, Ready timer, Undo and Text size (no browser, no server, no database touched).
// Run:  node test-kitchen.js      -> PASS/FAIL lines; exit code 1 if anything fails.
const fs = require("fs"), path = require("path"), vm = require("vm");
const html = fs.readFileSync(path.join(__dirname, "public", "kitchen.html"), "utf8");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra ? "  -> " + extra : "")); if (!ok) fails++; };

const scripts = [...html.matchAll(/<script(?![^>]*src)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
t("kitchen.html has an inline script", scripts.length > 0);
scripts.forEach((s, i) => { try { new vm.Script(s); t("script " + (i + 1) + " parses", true); } catch (e) { t("script " + (i + 1) + " parses", false, e.message); } });

const a = html.indexOf("const cancelled = new Map()"), b = html.indexOf("function upsert");
const box = { innerHTML: "", style: {} };
let beeps = 0;
const orders = new Map();
const ctx = { orders, Number, setTimeout: (f) => { f(); return 0; }, beep: () => { beeps++; },
  typeLabel: (o) => (o.table_no ? "Table " + o.table_no : "Takeaway"), document: { getElementById: () => box } };
vm.createContext(ctx);
try { vm.runInContext(html.slice(a, b) + ";this.noteCancelled=noteCancelled;this.renderCancelled=renderCancelled;this.cancelled=cancelled;", ctx); }
catch (e) { t("alert code loads", false, e.message); }

try {
  orders.set(12, { id: 12, order_no: 12, status: "preparing", table_no: "4" });
  t("cancelled order that was in the kitchen: alert raised", ctx.noteCancelled({ id: 12, order_no: 12, status: "cancelled", table_no: "4" }) === true);
  t("bar shows number, CANCELLED, table, stop cooking", /#12 CANCELLED · Table 4 · stop cooking/.test(box.innerHTML) && box.style.display === "block");
  t("three beeps", beeps === 3);
  orders.delete(12);
  t("the same cancel arriving again: no second alert", ctx.noteCancelled({ id: 12, order_no: 12, status: "cancelled" }) === false && beeps === 3);
  t("cancelled order the kitchen never had: no alert", ctx.noteCancelled({ id: 99, order_no: 99, status: "cancelled" }) === false);
  orders.set(13, { id: 13, status: "new" });
  t("order that is not cancelled: no alert", ctx.noteCancelled({ id: 13, order_no: 13, status: "preparing" }) === false);
  ctx.cancelled.delete(12); ctx.renderCancelled();
  t("tapping OK clears the bar", box.innerHTML === "" && box.style.display === "none");
} catch (e) { t("alert code runs", false, e.message); }

// Step 121: Totals bar
try {
  const a2 = html.indexOf("function kitchenTotals"), b2 = html.indexOf('document.getElementById("totbtn").onclick');
  const tbox = { innerHTML: "", style: {} }, tbtn = { textContent: "" };
  const orders2 = new Map();
  const c2 = { orders: orders2, Number, esc: (x) => String(x ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])),
    document: { getElementById: (id) => (id === "tot" ? tbox : tbtn) }, showTot: true };
  vm.createContext(c2);
  vm.runInContext(html.slice(a2, b2) + ";this.kitchenTotals=kitchenTotals;this.renderTotals=renderTotals;", c2);
  const L = (status, items) => ({ status, items });
  const list = [
    L("new", [{ qty: 2, item_name: "Fajita", size: "Large" }, { qty: 1, item_name: "Fries", size: "Regular" }]),
    L("preparing", [{ qty: 3, item_name: "Fajita", size: "Large" }, { qty: 0, item_name: "Gone" }]),
    L("ready", [{ qty: 9, item_name: "Fajita", size: "Large" }]),
    L("served", [{ qty: 4, item_name: "Cola", size: "Regular" }])];
  const tot = c2.kitchenTotals(list);
  t("totals: same item and size added up across New and Preparing", tot[0][0] === "Fajita (Large)" && tot[0][1] === 5);
  t("totals: Ready, served and 0-qty items not counted", tot.length === 2 && !tot.some((x) => x[0] === "Gone" || x[0] === "Cola"));
  t("totals: Regular size has no bracket", tot[1][0] === "Fries" && tot[1][1] === 1);
  list.forEach((o, i) => orders2.set(i, o)); vm.runInContext("showTot = true", c2); c2.renderTotals();
  t("totals bar: shows chips and 'Hide totals' button", /5×<\/b>Fajita \(Large\)/.test(tbox.innerHTML) && tbox.style.display === "flex" && tbtn.textContent === "Hide totals");
  orders2.clear(); c2.renderTotals();
  t("totals bar: nothing waiting message", /Nothing waiting/.test(tbox.innerHTML));
  vm.runInContext("showTot = false", c2); c2.renderTotals();
  t("totals bar: hidden when off", tbox.style.display === "none" && tbtn.textContent === "Totals");
} catch (e) { t("totals code runs", false, e.message); }

// Step 122: Ready timer counts from when the food became ready
try {
  const a3 = html.indexOf("function elapsed"), b3 = html.indexOf("function typeLabel");
  const c3 = { Math, Date }; vm.createContext(c3);
  vm.runInContext(html.slice(a3, b3) + ";this.elapsed=elapsed;", c3);
  const ago = (m) => new Date(Date.now() - m * 60000).toISOString();
  const r1 = c3.elapsed({ status: "ready", created_at: ago(40), updated_at: ago(2) });
  t("ready timer: counts from when it became ready, not from order time", r1.text === "ready 2 min" && r1.cls === "");
  t("ready timer: yellow at 5 min, red at 10 min", c3.elapsed({ status: "ready", created_at: ago(40), updated_at: ago(6) }).cls === "warn" && c3.elapsed({ status: "ready", created_at: ago(40), updated_at: ago(11) }).cls === "late");
  const r2 = c3.elapsed({ status: "preparing", created_at: ago(12), updated_at: ago(1) });
  t("new/preparing: still counts from order time (10 min yellow, 20 red)", r2.text === "12 min" && r2.cls === "warn" && c3.elapsed({ status: "new", created_at: ago(21) }).cls === "late");
  t("ready without a change time: falls back to order time", c3.elapsed({ status: "ready", created_at: ago(3) }).text === "3 min");
} catch (e) { t("ready timer code runs", false, e.message); }

// Step 124: Text size button
try {
  const a5 = html.indexOf("const ZOOMS"), b5 = html.indexOf("function render()");
  const bodyEl = { style: {} }, btnEl = { textContent: "" };
  const stored = {}; const c5 = { Number, String, document: { body: bodyEl, getElementById: () => btnEl }, localStorage: { getItem: (k) => stored[k] ?? null, setItem: (k, v) => { stored[k] = v; } } };
  vm.createContext(c5);
  vm.runInContext(html.slice(a5, b5) + ";this.nextZoom=nextZoom;this.click=document.getElementById('zoombtn').onclick;", c5);
  t("text size: cycles 100 -> 125 -> 150 -> 100 (anything odd goes back to 100)", c5.nextZoom(100) === 125 && c5.nextZoom(125) === 150 && c5.nextZoom(150) === 100 && c5.nextZoom(77) === 100);
  t("text size: starts at 100%, button says so", bodyEl.style.zoom === 1 && btnEl.textContent === "Text 100%");
  c5.click();
  t("text size: tap makes it 125%, shrinks the height to fit, remembers it", bodyEl.style.zoom === 1.25 && Math.abs(parseFloat(bodyEl.style.height) - 80) < 0.001 && stored.kZoom === "125" && btnEl.textContent === "Text 125%");
  const c6 = { Number, String, document: { body: { style: {} }, getElementById: () => ({}) }, localStorage: { getItem: () => "150", setItem() {} } };
  vm.createContext(c6); vm.runInContext(html.slice(a5, b5), c6);
  t("text size: a remembered 150% is applied on load", c6.document.body.style.zoom === 1.5);
} catch (e) { t("text size code runs", false, e.message); }

// Step 131: coloured order-type badge on the kitchen card
try {
  const a7 = html.indexOf("function elapsed"), b7 = html.indexOf("// Step 121:");
  const c7 = { Number, String, Math, Date, NEXT: { new: { to: "preparing", label: "Start cooking" } }, esc: (x) => String(x ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])), showTot: false, localStorage: { getItem: () => null, setItem() {} }, document: { getElementById: () => ({}) } };
  vm.createContext(c7);
  vm.runInContext(html.slice(a7, b7) + ";this.cardHtml=cardHtml;this.typeBadge=typeBadge;", c7);
  t("badge: dine-in is blue DINE-IN", /tb-dine">DINE-IN</.test(c7.typeBadge({ type: "dine-in" })));
  t("badge: takeaway is purple TAKEAWAY", /tb-take">TAKEAWAY</.test(c7.typeBadge({ type: "takeaway" })));
  t("badge: delivery is orange DELIVERY", /tb-del">DELIVERY</.test(c7.typeBadge({ type: "delivery" })));
  const card = c7.cardHtml({ id: 1, order_no: 12, type: "delivery", delivery_zone: "Model Town", status: "new", created_at: new Date().toISOString(), items: [{ qty: 1, item_name: "Fajita", size: "Large" }] });
  t("badge: shown on the card between the number and the table/area text", /#12<\/span><span class="tb tb-del">DELIVERY<\/span><span class="meta">Delivery · Model Town</.test(card));
  t("badge: dine-in card still shows its table", /tb-dine">DINE-IN<\/span><span class="meta">Table 4</.test(c7.cardHtml({ id: 2, order_no: 13, type: "dine-in", table_no: "4", status: "new", created_at: new Date().toISOString(), items: [] })));
} catch (e) { t("badge code runs", false, e.message); }

// Step 132: Sound on/off is remembered
try {
  const a8 = html.indexOf("function readSound"), b8 = html.indexOf("let soundOn");
  const mk = (v, boom) => { const c = { localStorage: { getItem: () => { if (boom) throw new Error("blocked"); return v; } } }; vm.createContext(c); vm.runInContext(html.slice(a8, b8) + ";this.r=readSound();", c); return c.r; };
  t("sound: nothing saved -> on", mk(null) === true);
  t("sound: saved 0 -> off after refresh", mk("0") === false);
  t("sound: saved 1 -> on", mk("1") === true);
  t("sound: storage blocked -> on, no crash", mk(null, true) === true);
  t("sound: button saves the choice and shows it on load", /setItem\("kSound", soundOn \? "1" : "0"\)/.test(html) && /getElementById\("sound"\)\.textContent = soundOn/.test(html));
} catch (e) { t("sound code runs", false, e.message); }

// Step 133: new-order count in the tab title
try {
  const a9 = html.indexOf("let baseTitle"), b9 = html.indexOf("// Step 129:");
  const orders9 = new Map(), doc = { title: "" };
  const c9 = { orders: orders9, document: doc }; vm.createContext(c9);
  vm.runInContext(html.slice(a9, b9) + ";this.updateTitle=updateTitle;this.titleFor=titleFor;this.setBase=(b)=>{baseTitle=b;};", c9);
  t("title: 0 new -> plain title", c9.titleFor("Kitchen", 0) === "Kitchen");
  t("title: 3 new -> (3 new) Kitchen", c9.titleFor("Kitchen · Roma", 3) === "(3 new) Kitchen · Roma");
  orders9.set(1, { status: "new" }); orders9.set(2, { status: "new" }); orders9.set(3, { status: "preparing" }); orders9.set(4, { status: "ready" });
  c9.updateTitle();
  t("title: only orders in New are counted", doc.title === "(2 new) Kitchen");
  orders9.clear(); c9.setBase("Kitchen · Roma"); c9.updateTitle();
  t("title: back to plain (with shop name) when nothing is new", doc.title === "Kitchen · Roma");
  t("title: render() refreshes it", /renderTotals\(\);\s*updateTitle\(\);/.test(html));
} catch (e) { t("title code runs", false, e.message); }

// Step 134: red outline on late cards
try {
  const a10 = html.indexOf("function elapsed"), b10 = html.indexOf("// Step 121:");
  const c10 = { Number, String, Math, Date, NEXT: { new: { to: "preparing", label: "Start cooking" }, ready: { to: "served", label: "Handed over" } }, esc: (x) => String(x ?? ""), showTot: false, localStorage: { getItem: () => null, setItem() {} }, document: { getElementById: () => ({}) } };
  vm.createContext(c10); vm.runInContext(html.slice(a10, b10) + ";this.cardHtml=cardHtml;", c10);
  const ago = (m) => new Date(Date.now() - m * 60000).toISOString();
  const mk = (status, created, upd) => c10.cardHtml({ id: 1, order_no: 1, type: "takeaway", status, created_at: ago(created), updated_at: ago(upd), items: [] });
  t("late card: New 5 min -> no outline", !/class="card lc"/.test(mk("new", 5, 5)));
  t("late card: New 21 min -> red outline", /class="card lc"/.test(mk("new", 21, 21)));
  t("late card: Ready 4 min (old order) -> no outline", !/class="card lc"/.test(mk("ready", 60, 4)));
  t("late card: Ready 11 min -> red outline", /class="card lc"/.test(mk("ready", 60, 11)));
  t("late card: outline style and live clock toggle exist", /\.card\.lc\{outline/.test(html) && /classList\.toggle\("lc"/.test(html));
} catch (e) { t("late card code runs", false, e.message); }

// Step 135: "Longest wait" in the header
try {
  const a11 = html.indexOf("function longestWait"), b11 = html.indexOf("// Step 121:");
  const el = { textContent: "", style: {} }, orders11 = new Map();
  const c11 = { Math, Date, orders: orders11, document: { getElementById: () => el } };
  vm.createContext(c11); vm.runInContext(html.slice(a11, b11) + ";this.longestWait=longestWait;this.renderLongest=renderLongest;", c11);
  const now = Date.now(), ago = (m) => new Date(now - m * 60000).toISOString();
  const w = c11.longestWait([{ status: "new", order_no: 5, created_at: ago(4) }, { status: "preparing", order_no: 7, created_at: ago(18) }, { status: "ready", order_no: 2, created_at: ago(90) }, { status: "served", order_no: 1, created_at: ago(200) }], now);
  t("longest wait: oldest New/Preparing order wins, Ready and served ignored", w && w.no === 7 && w.mins === 18);
  t("longest wait: nothing waiting -> null", c11.longestWait([{ status: "ready", order_no: 2, created_at: ago(30) }], now) === null);
  orders11.set(1, { status: "preparing", order_no: 7, created_at: ago(21) }); c11.renderLongest();
  t("longest wait: header text and red from 20 min", el.textContent === "Longest wait: #7 · 21 min" && el.style.color === "var(--new)");
  orders11.set(1, { status: "new", order_no: 8, created_at: ago(11) }); c11.renderLongest();
  t("longest wait: yellow from 10 min", el.style.color === "var(--prep)");
  orders11.clear(); c11.renderLongest();
  t("longest wait: empty when nothing waits", el.textContent === "");
  t("longest wait: refreshed by render() and the 20 s clock", /updateTitle\(\);\s*renderLongest\(\);/.test(html) && /renderLongest\(\);\s*\}, 20000\)/.test(html));
} catch (e) { t("longest wait code runs", false, e.message); }

function done() {
  console.log(fails ? "\n" + fails + " check(s) FAILED" : "\nAll checks passed");
  process.exit(fails ? 1 : 0);
}

// Step 123: Undo after Mark ready / Handed over
(async () => {
  try {
    const a4 = html.indexOf("const UNDO_TEXT"), b4 = html.indexOf("// Step 124");
    const els4 = {}; const el = (id) => els4[id] || (els4[id] = { style: {}, textContent: "" });
    const calls = []; const upserted = []; let rendered = 0;
    const c4 = { setTimeout: () => 1, clearTimeout() {}, JSON, Number, document: { getElementById: el }, upsert: (o) => upserted.push(o), render: () => { rendered++; },
      fetch: async (url, opt) => { calls.push({ url, body: JSON.parse(opt.body) }); return { ok: true, json: async () => ({ id: 5, order_no: 5, status: JSON.parse(opt.body).status }) }; } };
    vm.createContext(c4);
    vm.runInContext(html.slice(a4, b4) + ";this.undoInfo=undoInfo;this.showUndo=showUndo;", c4);
    t("undo: Mark ready (Preparing -> Ready) can be undone", c4.undoInfo("preparing", "ready") === "marked Ready");
    t("undo: Handed over (Ready -> served) can be undone", c4.undoInfo("ready", "served") === "handed over");
    t("undo: Start cooking (New -> Preparing) can be undone", c4.undoInfo("new", "preparing") === "started cooking");
    t("undo: no undo when the status did not change or came from elsewhere", c4.undoInfo("ready", "ready") === null && c4.undoInfo("served", "ready") === null && c4.undoInfo("new", "served") === "handed over");
    c4.showUndo({ id: 5, order_no: 5 }, "ready", "served");
    t("undo bar: shows the order number and what happened", els4.undoTxt.textContent === "#5 handed over" && els4.undo.style.display === "flex");
    await els4.undoBtn.onclick();
    t("undo: tapping Undo sets the order back to Ready and redraws", calls.length === 1 && calls[0].url === "/api/orders/5/status" && calls[0].body.status === "ready" && upserted.length === 1 && rendered === 1 && els4.undo.style.display === "none");
    await els4.undoBtn.onclick();
    t("undo: a second tap does nothing", calls.length === 1);
    c4.showUndo({ id: 6, order_no: 6 }, "new", "preparing");
    t("undo bar: shown for Start cooking, Undo sets it back to New", els4.undoTxt.textContent === "#6 started cooking" && els4.undo.style.display === "flex");
    await els4.undoBtn.onclick();
    t("undo: Start cooking undo asks the server for New", calls.length === 2 && calls[1].url === "/api/orders/6/status" && calls[1].body.status === "new");
    c4.showUndo({ id: 7, order_no: 7 }, undefined, "preparing");
    t("undo bar: not shown when the previous status is unknown", els4.undo.style.display === "none");
  } catch (e) { t("undo code runs", false, e.message); }
  done();
})();

