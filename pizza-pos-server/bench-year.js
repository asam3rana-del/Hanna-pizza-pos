// Step 261: SPEED CHECK with a year of orders (developer tool, changes nothing in a real shop: works on a throw-away copy).
//   node bench-year.js                 (150 orders a day for 365 days, about 55,000 orders)
//   PER_DAY=300 DAYS=365 node bench-year.js
// Seeds by copying real orders made through the API, then times the screens a shop uses all day and shows the slowest SQL of each.
// Reference (PC, Step 261): every screen under 30 ms except Customers (~100 ms) and a 1-year report (~450 ms). A phone is 5-10x slower.
process.argv[2] = __dirname;
(async () => {
  const { call, login, tmp } = require(process.argv[2] + "/testkit-server");
  const path = require("path"), db = require(path.join(tmp, "db.js"));
  const mgr = await login("Owner", "135790"), cas = await login("Sara", "2468", "cashier");
  const proto = [];
  for (let i = 0; i < 10; i++) {
    const del = i % 3 === 0;
    const o = (await call("POST", "/api/orders", del ? { type: "delivery", phone: "0300" + String(1000000 + i), address: "House " + i, items: [{ name: "Fajita", size: "Large", qty: 1 }, { name: "Fries", qty: 2 }] }
      : { type: i % 2 ? "takeaway" : "dine-in", table_no: i % 2 ? null : "T" + i, phone: "0311" + String(2000000 + i), items: [{ name: "Fajita", size: "Medium", qty: 1 }, { name: "Garlic Bread", qty: 1 }] }, cas)).body;
    if (!o.id) { console.log("seed fail", o); process.exit(1); }
    await call("POST", `/api/orders/${o.id}/pay`, { method: "cash", amount: o.total }, cas);
    proto.push(o.id);
  }
  const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name).filter((c) => c !== "id");
  const oc = cols("orders"), ic = cols("order_items"), pc = cols("payments"), uc = cols("order_usage");
  const PER_DAY = Number(process.env.PER_DAY || 150), DAYS = Number(process.env.DAYS || 365);
  const t0 = Date.now();
  db.exec("BEGIN");
  const getO = db.prepare("SELECT * FROM orders WHERE id = ?"), its = db.prepare("SELECT * FROM order_items WHERE order_id = ? ORDER BY id"),
    pays = db.prepare("SELECT * FROM payments WHERE order_id = ?"), uses = db.prepare("SELECT * FROM order_usage WHERE order_id = ?");
  const insO = db.prepare(`INSERT INTO orders (${oc.join(",")}) VALUES (${oc.map(() => "?").join(",")})`);
  const insI = db.prepare(`INSERT INTO order_items (${ic.join(",")}) VALUES (${ic.map(() => "?").join(",")})`);
  const insP = db.prepare(`INSERT INTO payments (${pc.join(",")}) VALUES (${pc.map(() => "?").join(",")})`);
  const insU = db.prepare(`INSERT INTO order_usage (${uc.join(",")}) VALUES (${uc.map(() => "?").join(",")})`);
  const P = proto.map((id) => ({ o: getO.get(id), i: its.all(id), p: pays.all(id), u: uses.all(id) }));
  let no = 1000, n = 0;
  const today = new Date();
  for (let d = DAYS; d >= 1; d--) {
    const day = new Date(today); day.setDate(day.getDate() - d);
    const ds = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
    for (let k = 0; k < PER_DAY; k++) {
      const src = P[(k + d) % P.length];
      const at = ds + "T" + String(11 + (k % 12)).padStart(2, "0") + ":" + String(k % 60).padStart(2, "0") + ":00.000Z";
      const o = { ...src.o, order_date: ds, created_at: at, updated_at: at, order_no: ++no, status: "completed",
        phone: src.o.phone ? "03" + String(100000000 + ((k * 7919 + d * 31) % 4000)) : null };   // ~4000 different customers
      if ("track_code" in o) o.track_code = null;
      const oid = Number(insO.run(...oc.map((c) => o[c] ?? null)).lastInsertRowid);
      const map = new Map();
      for (const it of src.i) { const x = { ...it, order_id: oid, parent_id: it.parent_id ? map.get(it.parent_id) : null }; map.set(it.id, Number(insI.run(...ic.map((c) => x[c] ?? null)).lastInsertRowid)); }
      for (const p of src.p) insP.run(...pc.map((c) => ({ ...p, order_id: oid, date: ds, at })[c] ?? null));
      for (const u of src.u) insU.run(...uc.map((c) => ({ ...u, order_id: oid })[c] ?? null));
      n++;
    }
  }
  db.exec("COMMIT");
  console.log(`seeded ${n} orders, ${db.prepare("SELECT COUNT(*) n FROM order_items").get().n} lines in ${Date.now() - t0} ms`);
  const fs = require("fs"); console.log("db size MB", (fs.statSync(path.join(tmp, "pizza.db")).size / 1048576).toFixed(1));
  const td = (await call("GET", "/api/reports/pl?by=day", null, mgr)).body.today;
  const y = td.slice(0, 4), m = td.slice(0, 7);
  const ago = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return d.toISOString().slice(0, 10); };
  const tests = [
    ["cashier: open orders list", "/api/orders", cas], ["kitchen screen orders", "/api/orders?status=new,preparing", cas],
    ["customer lookup by phone", "/api/customers/lookup?phone=03100000123", cas], ["customers page", "/api/customers", mgr],
    ["reports: today", `/api/reports/summary?from=${td}&to=${td}`, mgr], ["reports: this month", `/api/reports/summary?from=${m}-01&to=${td}`, mgr],
    ["reports: 90 days", `/api/reports/summary?from=${ago(90)}&to=${td}`, mgr], ["reports: 1 year", `/api/reports/summary?from=${ago(364)}&to=${td}`, mgr],
    ["P&L daily (month)", "/api/reports/pl?by=day", mgr], ["P&L monthly (year)", `/api/reports/pl?by=month&from=${ago(364)}&to=${td}`, mgr],
    ["Z report", "/api/cash/zreport", mgr], ["cash drawer today", "/api/cash/today", cas], ["shop check", "/api/check", mgr],
    ["loyalty card", "/api/loyalty/card?phone=03100000123", cas], ["prep (dough)", "/api/prep", mgr], ["delivery board", "/api/delivery/orders", cas],
    ["stock list", "/api/stock", mgr], ["customer orders", "/api/customers/orders?phone=03100000123", cas], ["customer search", "/api/customers?q=0310000", cas], ["past orders date", `/api/orders?date=${ago(30)}`, cas], ["setup status", "/api/setup", mgr],
  ];
  const prof = new Map(); let on = false;
  const wrapS = (st, sql) => { for (const f of ["all", "get", "run"]) { const o = st[f].bind(st); st[f] = (...a) => { if (!on) return o(...a); const t = process.hrtime.bigint(); try { return o(...a); } finally { const ms = Number(process.hrtime.bigint() - t) / 1e6; const k = sql.replace(/\s+/g, " ").slice(0, 150); const x = prof.get(k) || { ms: 0, n: 0 }; x.ms += ms; x.n++; prof.set(k, x); } }; } return st; };
  const op = db.prepare.bind(db); db.prepare = (sql) => wrapS(op(sql), sql);
  for (const [name, url, tok] of tests) {
    const a = Date.now(); let r; let ms = [];
    for (let i = 0; i < 3; i++) { const s = Date.now(); r = await call("GET", url, null, tok); ms.push(Date.now() - s); }
    console.log(String(Math.min(...ms)).padStart(6) + " ms  " + (r.code !== 200 ? "[" + r.code + "] " : "") + name);
    prof.clear(); on = true; await call("GET", url, null, tok); on = false;
    for (const [k, v] of [...prof].sort((a, b) => b[1].ms - a[1].ms).slice(0, 3)) if (v.ms > 8) console.log("          " + v.ms.toFixed(0) + "ms x" + v.n + "  " + k);
  }
  // writing: a new order and a payment on a big database
  let s = Date.now(); const o = (await call("POST", "/api/orders", { type: "takeaway", items: [{ name: "Fajita", size: "Large", qty: 1 }] }, cas)).body; console.log(String(Date.now() - s).padStart(6) + " ms  NEW ORDER");
  s = Date.now(); await call("POST", `/api/orders/${o.id}/pay`, { method: "cash", amount: o.total }, cas); console.log(String(Date.now() - s).padStart(6) + " ms  PAY");
  s = Date.now(); await call("PATCH", `/api/orders/${o.id}/status`, { status: "ready" }, cas); console.log(String(Date.now() - s).padStart(6) + " ms  READY");
  process.exit(0);
})();
