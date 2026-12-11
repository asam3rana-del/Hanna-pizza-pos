// Step 251: self-test of promo codes (REAL server.js, throw-away copy, empty database).
// Run:  node test-promo.js      -> PASS/FAIL lines; exit code 1 if anything fails.
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
(async () => {
  let kit;
  try {
    kit = require("./testkit-server");
    const { call, login, tmp } = kit;
    const promo = require(require("path").join(tmp, "promo.js"));
    const mgr = await login("Owner", "135790"), cas = await login("Sara", "2468", "cashier"), wai = await login("Ali", "1122", "waiter");
    const mk = (b) => call("POST", "/api/promos", b, mgr);
    t("only the manager makes codes", (await call("POST", "/api/promos", { code: "X1X", kind: "percent", value: 10 }, cas)).code === 403);
    t("bad codes refused: short code, 120%, 0 off, end before start, one hour only",
      (await mk({ code: "AB", value: 10 })).code === 400 && (await mk({ code: "BIG", kind: "percent", value: 120 })).code === 400 && (await mk({ code: "ZERO", kind: "amount", value: 0 })).code === 400 &&
      (await mk({ code: "DATES", value: 10, date_from: "2026-12-10", date_to: "2026-12-01" })).code === 400 && (await mk({ code: "HOURS", value: 10, hour_from: 15 })).code === 400);
    t("FRIDAY20: 20% off, at most Rs 500, order of Rs 1,000 or more (code is made upper case)", (await mk({ code: "friday20", kind: "percent", value: 20, max_off: 500, min_order: 1000 })).code === 201);
    t("the same code twice refused", (await mk({ code: "FRIDAY20", value: 5 })).code === 409);
    await mk({ code: "WELCOME", kind: "amount", value: 200, per_phone: 1 });
    await mk({ code: "LIMIT2", kind: "amount", value: 100, max_uses: 2 });
    await mk({ code: "OLD", kind: "amount", value: 100, date_to: "2020-01-01" });
    await mk({ code: "HAPPY", kind: "percent", value: 10, hour_from: 15, hour_to: 18 });
    await mk({ code: "JUMMA", kind: "percent", value: 15, weekdays: [5] });
    const order = async (qty, phone = "") => (await call("POST", "/api/orders", { type: "takeaway", phone, items: [{ name: "Fajita", size: "Large", qty }] }, cas)).body;
    const use = (o, code, tok = cas) => call("POST", `/api/orders/${o.id}/promo`, { code }, tok);

    const a = await order(2);   // 3,000
    t("waiter can not add a code", (await use(a, "FRIDAY20", wai)).code === 403);
    let r = await use(a, "friday20");
    t("FRIDAY20 on Rs 3,000: 20% = 600 but at most 500 (code typed in small letters works)", r.code === 200 && r.body.discount === 500 && r.body.total === 2500 && /Promo FRIDAY20/.test(r.body.discount_reason), r.body);
    t("a second code on the same order refused", (await use(a, "WELCOME")).code === 409);
    r = await call("PUT", "/api/orders/" + a.id, { items: [{ id: a.items[0].id, qty: 1 }] }, cas);
    let e = r.body.order || r.body;
    t("order changed to 1 pizza (1,500): the code is worked out again = 300", r.code === 200 && e.discount === 300 && e.total === 1200, { d: e.discount, t: e.total, err: r.body.error });
    r = await call("DELETE", `/api/orders/${a.id}/promo`, null, cas);
    t("remove the code: full price back, reason cleared", r.body.discount === 0 && r.body.total === 1500 && !r.body.discount_reason);
    const fr = (await call("POST", "/api/orders", { type: "takeaway", items: [{ name: "Fries", size: "Regular", qty: 1 }] }, cas)).body;
    t("Rs 250 order: FRIDAY20 refused (needs Rs 1,000)", /at least Rs 1000/.test((await use(fr, "FRIDAY20")).body.error));

    t("WELCOME needs a phone number", /phone/.test((await use(await order(1), "WELCOME")).body.error));
    t("WELCOME first time for this phone: Rs 200 off", (await use(await order(1, "0300-1234567"), "WELCOME")).body.discount === 200);
    t("same customer again (number written another way): refused", /already used/.test((await use(await order(1, "+92 300 1234567"), "WELCOME")).body.error));
    const l1 = await order(1), l2 = await order(1), l3 = await order(1);
    await use(l1, "LIMIT2"); await use(l2, "LIMIT2");
    t("LIMIT2: third use refused", /used up/.test((await use(l3, "LIMIT2")).body.error));
    await call("PATCH", `/api/orders/${l1.id}/status`, { status: "cancelled" }, cas);
    t("one of its orders cancelled: the third one works now", (await use(l3, "LIMIT2")).code === 200);
    t("OLD: ended; unknown code: not found (404)", /ended on 2020-01-01/.test((await use(await order(1), "OLD")).body.error) && (await use(await order(1), "NOPE")).code === 404);

    // weekday / hours checked with a fixed clock
    const o0 = { id: 0, subtotal: 2000, discount: 0, phone: "" };
    const ok = (code, when) => { try { promo.check(code, o0, "2026-11-13", when); return true; } catch (x) { return x.message; } };
    t("HAPPY works 15:00 to 18:00 only", ok("HAPPY", new Date(2026, 10, 13, 16, 30)) === true && /15:00 to 18:00/.test(ok("HAPPY", new Date(2026, 10, 13, 20, 0))) && /15:00/.test(ok("HAPPY", new Date(2026, 10, 13, 14, 59))));
    t("JUMMA works on Friday only", ok("JUMMA", new Date(2026, 10, 13, 12)) === true && /only on Fri/.test(ok("JUMMA", new Date(2026, 10, 16, 12))));

    // with loyalty on the same order + paid order
    await call("PUT", "/api/loyalty", { on: true, target: 2, value: 300 }, mgr);
    const p1 = await order(2, "0311-1111111"); await call("POST", `/api/orders/${p1.id}/pay`, { amount: p1.total, method: "cash" }, cas);
    const p2 = await order(2, "0311-1111111");
    await use(p2, "FRIDAY20");
    r = await call("POST", `/api/orders/${p2.id}/loyalty`, {}, cas);
    t("promo + loyalty reward on one order: 500 + 300 off, both reasons", r.body.discount === 800 && /Promo FRIDAY20/.test(r.body.discount_reason) && /Loyalty reward/.test(r.body.discount_reason), r.body);
    await call("POST", `/api/orders/${p2.id}/pay`, { amount: r.body.total, method: "cash" }, cas);
    t("paid order: code can not be removed or added", (await call("DELETE", `/api/orders/${p2.id}/promo`, null, cas)).code === 400 && (await use(p1, "WELCOME")).code === 400);

    const list = (await call("GET", "/api/promos", null, mgr)).body, fy = list.find((p) => p.code === "FRIDAY20");
    t("promo list with uses, total off and sales", fy.uses === 1 && fy.off === 500 && fy.sales === p2.total - 800, fy);
    await call("PUT", `/api/promos/${fy.id}`, { active: false }, mgr);
    t("switched off: 'not found' for the cashier", (await use(await order(2), "FRIDAY20")).code === 404);
  } catch (e) { t("test ran without crashing", false, String(e && e.stack || e)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  try { require("fs").rmSync(kit.tmp, { recursive: true, force: true }); } catch {}
  process.exit(fails ? 1 : 0);
})();
