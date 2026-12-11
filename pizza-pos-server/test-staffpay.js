// Step 247: self-test of attendance (clock in / out), advances and salary (on the REAL server.js, throw-away copy, empty database).
// Run:  node test-staffpay.js      -> PASS/FAIL lines; exit code 1 if anything fails.
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
(async () => {
  let kit;
  try {
    kit = require("./testkit-server");
    const { call, login, tmp } = kit;
    const db = require(require("path").join(tmp, "db.js"));
    const check = require(require("path").join(tmp, "check.js"));
    const mgr = await login("Owner", "135790"), cas = await login("Sara", "2468", "cashier"), cook = await login("Cook", "1111", "kitchen"), bil = await login("Bilal", "3344", "rider");
    const staff = (await call("GET", "/api/staff", null, mgr)).body, id = (n) => staff.find((s) => s.name === n).id;
    const punch = (who, pin, tok = cas) => call("POST", "/api/attendance/punch", { staff_id: id(who), pin }, tok);

    // clock in / out
    let r = await punch("Cook", "1111");
    t("Cook clocks in with his own PIN on the cashier's screen", r.code === 201 && r.body.action === "in" && r.body.name === "Cook");
    t("wrong PIN refused (403, the screen stays logged in), nothing saved", (await punch("Bilal", "0000")).code === 403 && !db.prepare("SELECT 1 FROM attendance WHERE staff_name = 'Bilal'").get());
    let codes = []; for (let i = 0; i < 5; i++) codes.push((await punch("Sara", "9999")).code);
    t("5 wrong PINs for one person: that person waits (429) even with the right PIN", codes.slice(0, 4).every((c) => c === 403) && (await punch("Sara", "2468")).code === 429, codes);
    t("another person is not blocked by that", (await punch("Bilal", "3344")).code === 201);
    let today = (await call("GET", "/api/attendance/today", null, cook)).body;
    t("Attendance screen: who is in since when (kitchen screen can see it), no salaries", today.staff.find((s) => s.name === "Cook").in_since && !today.staff.find((s) => s.name === "Owner").in_since && !JSON.stringify(today).includes("amount"));
    db.prepare("UPDATE attendance SET in_at = ? WHERE staff_name = 'Cook' AND out_at IS NULL").run(new Date(Date.now() - (8 * 60 + 30) * 6e4).toISOString());
    r = await punch("Cook", "1111");
    t("Cook clocks out: 8h 30m worked", r.body.action === "out" && Math.abs(r.body.minutes - 510) <= 1, r.body);
    t("rider can not use the attendance screen (rider wall)", (await call("GET", "/api/attendance/today", null, bil)).code === 403);
    t("clock in / out is in the activity log", !!db.prepare("SELECT 1 FROM audit_log WHERE action = 'attendance.out'").get());

    // manager fixes
    const day = new Date(); const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const month = ymd(day).slice(0, 7);
    t("only the manager adds / fixes shifts", (await call("POST", "/api/attendance", { staff_id: id("Cook"), date: ymd(day), in: "10:00", out: "18:00" }, cas)).code === 403);
    t("bad shifts refused: bad time, future day, 10:00 -> 09:00 next day (23 h, longer than 20 h)", (await call("POST", "/api/attendance", { staff_id: id("Cook"), date: ymd(day), in: "25:00" }, mgr)).code === 400 &&
      (await call("POST", "/api/attendance", { staff_id: id("Cook"), date: "2099-01-01", in: "10:00", out: "12:00" }, mgr)).code === 400 &&
      (await call("POST", "/api/attendance", { staff_id: id("Cook"), date: ymd(day), in: "10:00", out: "09:00" }, mgr)).code === 400);
    r = await call("POST", "/api/attendance", { staff_id: id("Cook"), date: ymd(new Date(Date.now() - 864e5)), in: "18:00", out: "02:00", note: "forgot card" }, mgr);
    t("night shift 18:00 -> 02:00 is 8 hours (out is the next morning)", r.code === 201 && (() => { const x = db.prepare("SELECT * FROM attendance WHERE id = ?").get(r.body.id); return (Date.parse(x.out_at) - Date.parse(x.in_at)) / 36e5 === 8; })());
    const bilOpen = db.prepare("SELECT id FROM attendance WHERE staff_name = 'Bilal' AND out_at IS NULL").get();
    db.prepare("UPDATE attendance SET in_at = ? WHERE id = ?").run(new Date(Date.now() - 18 * 36e5).toISOString(), bilOpen.id);
    const sc = check.longShifts();
    t("Shop check: Bilal still clocked in after 16 hours", sc && sc.status === "warn" && /Bilal/.test(sc.detail), sc);
    r = await call("PUT", "/api/attendance/" + bilOpen.id, { date: ymd(new Date(Date.now() - 18 * 36e5)), in: new Date(Date.now() - 18 * 36e5).toTimeString().slice(0, 5), out: new Date(Date.now() - 10 * 36e5).toTimeString().slice(0, 5) }, mgr);
    t("manager fixes the time out; the check line goes", r.code === 200 && !check.longShifts(), r.body);
    const att = (await call("GET", "/api/attendance?month=" + month, null, mgr)).body;
    t("manager's month list with minutes", att.rows.length >= 2 && att.rows.every((x) => typeof x.minutes === "number"));

    // salary + advances
    t("only the manager sets salaries", (await call("PUT", `/api/staff/${id("Cook")}/salary`, { type: "month", amount: 30000 }, cas)).code === 403);
    await call("PUT", `/api/staff/${id("Cook")}/salary`, { type: "month", amount: 30000 }, mgr);
    await call("PUT", `/api/staff/${id("Bilal")}/salary`, { type: "day", amount: 1000 }, mgr);
    t("advance from the drawer needs an open day", (await call("POST", "/api/advances", { staff_id: id("Cook"), amount: 5000, from_drawer: true }, mgr)).code === 400);
    await call("POST", "/api/cash/open", { opening_cash: 10000 }, cas);
    r = await call("POST", "/api/advances", { staff_id: id("Cook"), amount: 5000, from_drawer: true, note: "mother sick" }, mgr);
    t("advance Rs 5,000 from the drawer = a Cash out 'Salary' line", r.code === 201 && db.prepare("SELECT category, amount, reason FROM cash_moves WHERE kind = 'out'").get().category === "Salary");
    r = await call("POST", "/api/advances", { staff_id: id("Cook"), amount: 2000, method: "easypaisa" }, mgr);
    t("advance Rs 2,000 by Easypaisa = an expense 'Salary'", r.code === 201 && db.prepare("SELECT category, method FROM expenses").get().method === "easypaisa");
    t("advance with no way of paying refused", (await call("POST", "/api/advances", { staff_id: id("Cook"), amount: 100 }, mgr)).code === 400);
    let pr = (await call("GET", "/api/payroll?month=" + month, null, mgr)).body;
    let ck = pr.staff.find((s) => s.name === "Cook"), bl = pr.staff.find((s) => s.name === "Bilal");
    t("payroll: Cook monthly 30,000 - advances 7,000 = due 23,000; days and hours counted", ck.base === 30000 && ck.advances === 7000 && ck.due === 23000 && ck.presentDays >= 1 && ck.hours >= 16, ck);
    t("payroll: Bilal per day: 1,000 x days present", bl.type === "day" && bl.base === 1000 * bl.presentDays, bl);
    t("pay a different amount without a reason refused", (await call("POST", "/api/payroll/pay", { staff_id: id("Cook"), month, amount: 20000, method: "bank" }, mgr)).code === 400);
    r = await call("POST", "/api/payroll/pay", { staff_id: id("Cook"), month, amount: 23000, method: "bank" }, mgr);
    t("pay Cook the due 23,000 by bank", r.code === 201);
    t("paying the same month again asks first (409)", (await call("POST", "/api/payroll/pay", { staff_id: id("Cook"), month, amount: 1000, method: "bank", note: "bonus" }, mgr)).code === 409);
    pr = (await call("GET", "/api/payroll?month=" + month, null, mgr)).body; ck = pr.staff.find((s) => s.name === "Cook");
    t("after paying: due 0", ck.paid === 23000 && ck.due === 0);
    const salaryCost = db.prepare("SELECT COALESCE(SUM(amount),0) v FROM expenses WHERE category = 'Salary'").get().v + db.prepare("SELECT COALESCE(SUM(amount),0) v FROM cash_moves WHERE category = 'Salary'").get().v;
    t("money counted once: advances + payment = 30,000 in expenses / cash out", salaryCost === 30000, salaryCost);
    const advId = ck.advanceRows[0].id;
    t("an advance of a paid month can not be undone (undo the payment first)", (await call("DELETE", "/api/advances/" + advId, null, mgr)).code === 400);
    t("undo the payment, then the advance: the cash out line goes too", (await call("DELETE", "/api/payroll/pay/" + ck.paidRows[0].id, null, mgr)).code === 200 && (await call("DELETE", "/api/advances/" + advId, null, mgr)).code === 200 && !db.prepare("SELECT 1 FROM cash_moves WHERE kind = 'out'").get());
    t("payroll is manager only", (await call("GET", "/api/payroll", null, cas)).code === 403);
  } catch (e) { t("test ran without crashing", false, String(e && e.stack || e)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  try { require("fs").rmSync(kit.tmp, { recursive: true, force: true }); } catch {}
  process.exit(fails ? 1 : 0);
})();
