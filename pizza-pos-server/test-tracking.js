// Step 244: self-test of order tracking (timeline) and the customer board (on the REAL server.js, throw-away copy, empty database).
// Run:  node test-tracking.js      -> PASS/FAIL lines; exit code 1 if anything fails.
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
(async () => {
  let kit;
  try {
    kit = require("./testkit-server");
    const { call, login, tmp } = kit;
    const db = require(require("path").join(tmp, "db.js"));
    const mgr = await login("Owner", "1357"), cas = await login("Sara", "2468", "cashier"), kit1 = await login("Cook", "1111", "kitchen"), bil = await login("Bilal", "3344", "rider");
    const wai = await login("Ali", "1122", "waiter");
    const tl = async (o, tok = cas) => call("GET", `/api/orders/${o.id}/timeline`, null, tok);
    const st = (o, status, tok) => call("PATCH", `/api/orders/${o.id}/status`, { status }, tok);

    // takeaway: taken -> cooking -> ready -> paid
    const a = (await call("POST", "/api/orders", { type: "takeaway", items: [{ name: "Fries", size: "Regular", qty: 1 }] }, wai)).body;
    let b = (await call("GET", "/api/board")).body;
    t("board (no login): new takeaway order number shows under Preparing", b.preparing.some((x) => x.no === a.order_no) && !b.ready.length, b);
    t("board shows numbers only: no names, phones or money", !JSON.stringify(b).match(/total|phone|customer|Rs/));
    await st(a, "preparing", kit1);
    await call("PUT", `/api/orders/${a.id}`, { items: [{ id: a.items[0].id, qty: 2 }] }, wai);
    await st(a, "ready", kit1);
    b = (await call("GET", "/api/board")).body;
    t("board: after Ready the number moves to Ready", b.ready.some((x) => x.no === a.order_no) && !b.preparing.some((x) => x.no === a.order_no), b);
    await call("POST", `/api/orders/${a.id}/pay`, { amount: 1000, method: "cash" }, cas);
    let r = await tl(a);
    const kinds = r.body.steps.map((s) => s.kind);
    t("timeline: taken, cooking, changed, ready, paid, in that order", r.code === 200 && kinds.join() === "created,preparing,edited,ready,paid", kinds);
    t("timeline names the staff", r.body.steps[0].staff === "Ali" && r.body.steps.find((s) => s.kind === "preparing").staff === "Cook" && r.body.steps.find((s) => s.kind === "paid").staff === "Sara");
    t("timeline: labels and minutes since start; kitchen time worked out", r.body.steps[1].label === "Kitchen started cooking" && typeof r.body.steps[1].sinceStart === "number" && typeof r.body.times.kitchen === "number" && r.body.fromEvents === true);
    t("timeline: the change says what changed", /MORE Fries/.test(r.body.steps.find((s) => s.kind === "edited").detail));
    b = (await call("GET", "/api/board")).body;
    t("board: a fully paid (completed) order leaves the board", !b.ready.some((x) => x.no === a.order_no) && !b.preparing.some((x) => x.no === a.order_no), b);

    // delivery: board leaves it out; rider steps logged
    const me = (await call("GET", "/api/rider/me", null, bil)).body;
    const d = (await call("POST", "/api/orders", { type: "delivery", phone: "03001234567", address: "House 5", items: [{ name: "Fries", size: "Regular", qty: 1 }] }, cas)).body;
    t("board leaves delivery orders out", !(await call("GET", "/api/board")).body.preparing.some((x) => x.no === d.order_no));
    await st(d, "ready", kit1);
    await call("PATCH", `/api/orders/${d.id}/delivery`, { action: "assign", rider_id: me.rider.id }, cas);
    await call("POST", `/api/rider/orders/${d.id}`, { action: "out" }, bil);
    await call("POST", `/api/rider/orders/${d.id}`, { action: "delivered" }, bil);
    await call("POST", `/api/riders/${me.rider.id}/settle`, { counted: d.total }, cas);
    r = await tl(d);
    t("delivery timeline: taken, ready, given to rider, out, delivered, cash handed in", ["created", "ready", "assign", "out", "delivered", "settled"].every((k) => r.body.steps.some((s) => s.kind === k)), r.body.steps.map((s) => s.kind));
    t("delivery timeline: the rider did out / delivered himself; rider named on assign", r.body.steps.find((s) => s.kind === "delivered").staff === "Bilal" && /rider Bilal/.test(r.body.steps.find((s) => s.kind === "assign").detail));
    t("delivery: time on the road worked out", typeof r.body.times.onTheRoad === "number");

    // cancel with reason
    const c = (await call("POST", "/api/orders", { type: "takeaway", items: [{ name: "Fries", size: "Regular", qty: 1 }] }, cas)).body;
    await call("PATCH", `/api/orders/${c.id}/status`, { status: "cancelled", reason: "Customer left" }, cas);
    r = await tl(c);
    t("cancel is in the timeline with the reason", r.body.steps.some((s) => s.kind === "cancelled" && s.detail === "Customer left"));

    // older order (no events): rebuilt from the kept times
    db.prepare("DELETE FROM order_events WHERE order_id = ?").run(d.id);
    r = await tl(d);
    t("older order: story rebuilt from the kept times (taken, ready, out, delivered, payment)", r.body.fromEvents === false && ["created", "ready", "out", "delivered", "paid"].every((k) => r.body.steps.some((s) => s.kind === k)), r.body.steps.map((s) => s.kind));

    // who can see
    t("kitchen and rider can not read a timeline", (await tl(a, kit1)).code === 403 && (await tl(a, bil)).code === 403);
    t("unknown order 404", (await call("GET", "/api/orders/9999/timeline", null, cas)).code === 404);
  } catch (e) { t("test ran without crashing", false, String(e && e.stack || e)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  try { require("fs").rmSync(kit.tmp, { recursive: true, force: true }); } catch {}
  process.exit(fails ? 1 : 0);
})();
