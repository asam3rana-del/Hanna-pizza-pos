// Step 248: self-test of leave, weekly days off, shop holidays and the salary cut / extra (REAL server.js, throw-away copy).
// A whole past month (September 2026, 30 days, the 1st is a Tuesday) worked out by hand:
//   Cook: Rs 30,000 a month (one day = 1,000), day off Tuesday, 2 paid leaves a month, cut for absent days, extra days paid.
//   Tuesdays 1, 15, 22, 29 off (4); worked Tue 8 and the holiday on the 10th (2 extra days);
//   paid leave 3, 4 and 5 (the 3rd one is over the allowance = unpaid), unpaid leave 6, no-show on the 7th (absent).
//   Cut = 3 days (5, 6, 7) = 3,000; extra = 2,000; salary = 30,000 - 3,000 + 2,000 = 29,000.
// Run:  node test-leaves.js      -> PASS/FAIL lines; exit code 1 if anything fails.
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
(async () => {
  let kit;
  try {
    kit = require("./testkit-server");
    const { call, login, tmp } = kit;
    const db = require(require("path").join(tmp, "db.js"));
    const mgr = await login("Owner", "135790"), cas = await login("Sara", "2468", "cashier"); await login("Cook", "1111", "kitchen"); await login("Bilal", "3344", "rider");
    const staff = (await call("GET", "/api/staff", null, mgr)).body, id = (n) => staff.find((s) => s.name === n).id;
    db.prepare("UPDATE staff SET created_at = '2026-01-01T09:00:00.000Z'").run();
    const M = "2026-09", day = (d) => `${M}-${String(d).padStart(2, "0")}`;
    const shift = (who, d) => db.prepare("INSERT INTO attendance (staff_id, staff_name, date, in_at, out_at) VALUES (?, ?, ?, ?, ?)").run(id(who), who, day(d), `${day(d)}T07:00:00.000Z`, `${day(d)}T15:00:00.000Z`);
    const offTue = [1, 8, 15, 22, 29], leaveDays = [3, 4, 5, 6], absent = [7];
    for (let d = 1; d <= 30; d++) if ((!offTue.includes(d) || d === 8) && !leaveDays.includes(d) && !absent.includes(d)) shift("Cook", d);   // works the holiday (10th) and Tue 8th too

    t("salary settings: bad days off / leaves refused", (await call("PUT", `/api/staff/${id("Cook")}/salary`, { off_days: [7] }, mgr)).code === 400 && (await call("PUT", `/api/staff/${id("Cook")}/salary`, { paid_leaves: 11 }, mgr)).code === 400 && (await call("PUT", `/api/staff/${id("Cook")}/salary`, { off_days: [1, 1] }, mgr)).code === 400);
    let r = await call("PUT", `/api/staff/${id("Cook")}/salary`, { type: "month", amount: 30000, off_days: [2], paid_leaves: 2, deduct: true, extra_pay: true }, mgr);
    t("Cook: 30,000 a month, Tuesday off, 2 paid leaves, cut + extra on", r.code === 200);
    t("holiday needs a name; manager only", (await call("POST", "/api/holidays", { date: day(10) }, mgr)).code === 400 && (await call("POST", "/api/holidays", { date: day(10), name: "X" }, cas)).code === 403);
    await call("POST", "/api/holidays", { date: day(10), name: "Test holiday" }, mgr);
    for (const d of [3, 4, 5]) await call("PUT", "/api/leaves", { staff_id: id("Cook"), date: day(d), kind: "paid", note: "wedding" }, mgr);
    await call("PUT", "/api/leaves", { staff_id: id("Cook"), date: day(6), kind: "unpaid" }, mgr);
    t("leave kind must be paid / unpaid", (await call("PUT", "/api/leaves", { staff_id: id("Cook"), date: day(9), kind: "holiday" }, mgr)).code === 400);

    let pr = (await call("GET", "/api/payroll?month=" + M, null, mgr)).body, ck = pr.staff.find((s) => s.name === "Cook");
    const st = (d) => ck.calendar[d - 1].st;
    t("calendar: Tue 1 = O (off), Tue 8 worked = X (extra), 10th holiday worked = X", st(1) === "O" && st(8) === "X" && st(10) === "X" && ck.calendar[9].holiday === "Test holiday", ck.calendar.slice(0, 10).map((x) => x.st).join(""));
    t("calendar: 3, 4 paid leave (L); 5 over the allowance (U); 6 unpaid (U); 7 no-show (A); 2 present (P)", st(3) === "L" && st(4) === "L" && st(5) === "U" && st(6) === "U" && st(7) === "A" && st(2) === "P");
    t("counts: present 19, extra 2, off 4, paid leave 2, unpaid 2 (1 over the allowance), absent 1", JSON.stringify([ck.count.present, ck.count.extra, ck.count.off, ck.count.paidLeave, ck.count.unpaidLeave, ck.count.overLeave, ck.count.absent]) === "[19,2,4,2,2,1,1]", ck.count);
    t("one day = 30,000 / 30 = 1,000; cut 3,000; extra 2,000; salary 29,000", ck.perDay === 1000 && ck.cut === 3000 && ck.extra === 2000 && ck.base === 29000 && ck.due === 29000, { perDay: ck.perDay, cut: ck.cut, extra: ck.extra, base: ck.base });

    await call("PUT", `/api/staff/${id("Cook")}/salary`, { deduct: false, extra_pay: false }, mgr);
    ck = (await call("GET", "/api/payroll?month=" + M, null, mgr)).body.staff.find((s) => s.name === "Cook");
    t("cut and extra switched off: the full 30,000 (other settings kept)", ck.base === 30000 && ck.offDays.join() === "Tue" && ck.paidLeaves === 2);
    await call("PUT", `/api/staff/${id("Cook")}/salary`, { deduct: true, extra_pay: true }, mgr);

    // removing a leave: day 6 becomes absent (still cut)
    await call("PUT", "/api/leaves", { staff_id: id("Cook"), date: day(6), kind: "" }, mgr);
    ck = (await call("GET", "/api/payroll?month=" + M, null, mgr)).body.staff.find((s) => s.name === "Cook");
    t("leave removed: that day is Absent (still cut)", ck.calendar[5].st === "A" && ck.cut === 3000);

    // daily wage
    await call("PUT", `/api/staff/${id("Bilal")}/salary`, { type: "day", amount: 1200 }, mgr);
    for (const d of [1, 2, 3]) shift("Bilal", d);
    const bl = (await call("GET", "/api/payroll?month=" + M, null, mgr)).body.staff.find((s) => s.name === "Bilal");
    t("daily wage: 1,200 x 3 days worked, no cut", bl.base === 3600 && bl.cut === 0);

    // joined in the middle of the month: days before are not absent
    db.prepare("UPDATE staff SET created_at = '2026-09-20T09:00:00.000Z' WHERE name = 'Sara'").run();
    await call("PUT", `/api/staff/${id("Sara")}/salary`, { type: "month", amount: 30000, off_days: [] }, mgr);
    const sa = (await call("GET", "/api/payroll?month=" + M, null, mgr)).body.staff.find((s) => s.name === "Sara");
    t("joined on the 20th: the 19 days before are '-', not absent (absent only 20th to 30th = 11)", sa.calendar[0].st === "-" && sa.count.absent === 11, sa.count);

    // a paid month is locked for leaves
    await call("POST", "/api/payroll/pay", { staff_id: id("Cook"), month: M, amount: 29000, method: "bank" }, mgr);
    t("after paying the month, its leaves can not be changed", (await call("PUT", "/api/leaves", { staff_id: id("Cook"), date: day(12), kind: "paid" }, mgr)).code === 400);

    // the running month only counts days that have passed
    const now = new Date(), cur = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
    const cc = (await call("GET", "/api/payroll?month=" + cur, null, mgr)).body.staff.find((s) => s.name === "Cook");
    t("this month: days still to come are 'F' and not cut", cc.calendar.filter((x) => x.st === "F").length === new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate() - now.getDate());
    t("holidays list; remove", (await call("GET", "/api/holidays", null, mgr)).body.some((h) => h.date === day(10)) && (await call("DELETE", "/api/holidays/" + day(10), null, mgr)).code === 200);
  } catch (e) { t("test ran without crashing", false, String(e && e.stack || e)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  try { require("fs").rmSync(kit.tmp, { recursive: true, force: true }); } catch {}
  process.exit(fails ? 1 : 0);
})();
