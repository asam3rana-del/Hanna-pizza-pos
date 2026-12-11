// Step 263: POWER CUT test. The real server.js takes orders, payments, edits, refunds, cash outs and status changes as fast as it
// can, and is KILLED at a random moment (SIGKILL: no clean-up, like the power going off), 20 times on the same database.
// After every kill the database is opened again and checked: not damaged, nothing half-saved (an order without its lines,
// a payment without its order, a bill whose total is not its lines, a refund without its order...), order numbers not repeated.
// Run:  node test-crash.js            (about 30 seconds)
const fs = require("fs"), os = require("os"), path = require("path"), { spawn } = require("child_process");

if (process.argv[2] === "worker") return worker(process.argv[3], process.argv[4] === "clean");
if (process.argv[2] === "settings") return settingsWorker(process.argv[3]);

// Step 263: saves the printer settings again and again (shop name "Shop 1", "Shop 2"...) until it is killed
async function settingsWorker(dir) {
  process.env.PPOS_TEST_DIR = dir;
  const { call } = require("./testkit-server");
  const T = JSON.parse(fs.readFileSync(path.join(dir, "tokens.json"), "utf8"));
  process.stdout.write("READY\n");
  for (let n = 1; ; n++) await call("PUT", "/api/settings/printers", { shopName: "Shop " + n, footer: "x".repeat(50), kitchen: { ip: "192.168.1." + (n % 250), port: 9100 } }, T.mgr);
}

async function worker(dir, clean) {
  process.env.PPOS_TEST_DIR = dir;
  const { call } = require("./testkit-server");
  const tokFile = path.join(dir, "tokens.json");
  let T;
  if (fs.existsSync(tokFile)) T = JSON.parse(fs.readFileSync(tokFile, "utf8"));
  else {
    const mgr = (await call("POST", "/api/auth/setup", { name: "Owner", pin: "135790" })).body.token;
    const staff = async (name, pin, role) => { const a = await call("POST", "/api/staff", { name, pin, role }, mgr); return (await call("POST", "/api/auth/login", { staff_id: a.body.id, pin })).body.token; };
    T = { mgr, cas: await staff("Sara", "2468", "cashier"), wai: await staff("Ali", "1122", "waiter"), kit: await staff("Cook", "1111", "kitchen") };
    fs.writeFileSync(tokFile + ".tmp", JSON.stringify(T)); fs.renameSync(tokFile + ".tmp", tokFile);
  }
  await call("POST", "/api/cash/open", { opening: 1000 }, T.cas);
  process.stdout.write("READY\n");
  const pick = (a) => a[Math.floor(Math.random() * a.length)];
  const items = () => [{ name: pick(["Fajita", "Chicken Tikka", "Cheese Lover"]), size: pick(["Small", "Medium", "Large"]), qty: 1 + Math.floor(Math.random() * 3) }, ...(Math.random() < 0.6 ? [{ name: "Fries", qty: 1 }] : [])];
  const open = [];
  for (let n = 0; clean ? n < 400 : true; n++) {
    const r = Math.random();
    try {
      if (r < 0.3 || open.length < 3) {
        const type = pick(["takeaway", "delivery", "dine-in"]);
        const o = (await call("POST", "/api/orders", { type, ...(type === "delivery" ? { phone: "0300" + (1000000 + n), address: "House " + n } : type === "dine-in" ? { table_no: "T" + (n % 9) } : {}), items: items() }, pick([T.cas, T.wai]))).body;
        if (o.id) open.push(o.id);
      } else if (r < 0.5) {
        const id = pick(open), o = (await call("GET", `/api/orders/${id}`, null, T.cas)).body;
        if (o.total > o.paid) await call("POST", `/api/orders/${id}/pay`, Math.random() < 0.5 ? { method: "cash", amount: Math.ceil(o.total - o.paid) + pick([0, 50]) } : { payments: [{ method: "card", amount: Math.round((o.total - o.paid) / 2) }, { method: "cash", amount: Math.ceil((o.total - o.paid) / 2) }] }, T.cas);
      } else if (r < 0.65) {
        const id = pick(open), o = (await call("GET", `/api/orders/${id}`, null, T.cas)).body;
        if (o.items) await call("PUT", `/api/orders/${id}`, { items: [...o.items.filter((i) => !i.parent_id).map((i) => ({ id: i.id, qty: i.qty + (Math.random() < 0.3 ? 1 : 0), note: i.note })), ...(Math.random() < 0.5 ? [{ name: "Garlic Bread", qty: 1 }] : [])] }, T.cas);
      } else if (r < 0.75) {
        await call("PATCH", `/api/orders/${pick(open)}/status`, { status: pick(["preparing", "ready"]) }, T.kit);
      } else if (r < 0.82) {
        const id = pick(open), o = (await call("GET", `/api/orders/${id}`, null, T.mgr)).body;
        if (o.paid > 0) await call("POST", `/api/orders/${id}/refund`, { reason: "cold food", amount: Math.min(100, o.paid), method: "cash" }, T.mgr);
      } else if (r < 0.88) {
        await call("PATCH", `/api/orders/${pick(open)}/status`, { status: "cancelled", reason: "customer left" }, T.cas);
      } else if (r < 0.94) {
        await call("POST", "/api/cash/move", { kind: "out", amount: 10 + (n % 50), reason: "gas", category: "Gas" }, T.cas);
      } else {
        const id = pick(open);
        await call("PATCH", `/api/orders/${id}/status`, { status: "completed" }, T.cas);
      }
    } catch (e) { /* a refused action is fine */ }
    if (open.length > 40) open.splice(0, 10);
  }
  process.exit(0);
}

// ---- the checks on the database after a kill ----
function inspect(file) {
  const { DatabaseSync } = require("node:sqlite");
  const d = new DatabaseSync(file);
  const one = (sql) => d.prepare(sql).get(), all = (sql) => d.prepare(sql).all();
  const out = {};
  out.integrity = all("PRAGMA integrity_check").map((r) => Object.values(r)[0]).join();
  out.orders = one("SELECT COUNT(*) n FROM orders").n;
  out.payments = one("SELECT COUNT(*) n FROM payments").n;
  out.refunds = one("SELECT COUNT(*) n FROM refunds").n;
  out.problems = [];
  const P = (label, rows) => { if (rows.length) out.problems.push(label + ": " + JSON.stringify(rows.slice(0, 3))); };
  P("line without its order", all("SELECT id, order_id FROM order_items WHERE order_id NOT IN (SELECT id FROM orders)"));
  P("extra / part without its line", all("SELECT id, parent_id FROM order_items WHERE parent_id IS NOT NULL AND parent_id NOT IN (SELECT id FROM order_items)"));
  P("order without any line", all("SELECT id, order_no FROM orders WHERE id NOT IN (SELECT order_id FROM order_items)"));
  P("payment without its order", all("SELECT id, order_id FROM payments WHERE order_id NOT IN (SELECT id FROM orders)"));
  P("refund without its order", all("SELECT id, order_id FROM refunds WHERE order_id NOT IN (SELECT id FROM orders)"));
  P("stock use without its order", all("SELECT order_id FROM order_usage WHERE order_id NOT IN (SELECT id FROM orders) LIMIT 3"));
  P("order number used twice on a day", all("SELECT order_date, order_no, COUNT(*) n FROM orders GROUP BY order_date, order_no HAVING n > 1"));
  P("bill subtotal is not the sum of its lines", all("SELECT o.id, o.subtotal, (SELECT ROUND(SUM(line_total), 2) FROM order_items i WHERE i.order_id = o.id) s FROM orders o WHERE ABS(o.subtotal - (SELECT COALESCE(SUM(line_total), 0) FROM order_items i WHERE i.order_id = o.id)) > 0.01"));
  P("marked paid but no payment saved", all("SELECT id, paid FROM orders WHERE paid > 0 AND id NOT IN (SELECT order_id FROM payments)"));
  P("payment saved but the order does not show it", all("SELECT o.id, o.paid FROM orders o WHERE o.paid = 0 AND o.id IN (SELECT order_id FROM payments)"));
  d.close();
  return out;
}

let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra).slice(0, 700) : "")); if (!ok) fails++; };
const runWorker = (dir, clean, killAfter, mode = "worker") => new Promise((resolve) => {
  const p = spawn(process.execPath, ["--no-warnings", __filename, mode, dir, clean ? "clean" : ""], { stdio: ["ignore", "pipe", "pipe"] });
  let ready = false, err = "";
  p.stdout.on("data", (b) => { if (!ready && String(b).includes("READY")) { ready = true; if (killAfter) setTimeout(() => p.kill("SIGKILL"), killAfter); } });
  p.stderr.on("data", (b) => { err += b; });
  p.on("exit", (code, sig) => resolve({ code, sig, ready, err }));
});

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pos-crash-"));
  try {
    const clean = await runWorker(dir, true, 0);
    let s = inspect(path.join(dir, "pizza.db"));
    t("without any crash the checks themselves hold (the test is fair)", clean.code === 0 && s.integrity === "ok" && !s.problems.length && s.orders > 50 && s.payments > 10 && s.refunds > 0, { clean: clean.err.slice(-300), s });
    const ROUNDS = Number(process.env.ROUNDS || 20);
    let bad = null, killed = 0, grew = s.orders;
    for (let i = 1; i <= ROUNDS; i++) {
      const r = await runWorker(dir, false, 40 + Math.floor(Math.random() * 500));
      if (r.sig === "SIGKILL") killed++;
      s = inspect(path.join(dir, "pizza.db"));
      if (s.integrity !== "ok" || s.problems.length) { bad = { round: i, ...s }; break; }
      if (s.orders < grew) { bad = { round: i, lost: "orders went DOWN after restart", before: grew, now: s.orders }; break; }
      grew = s.orders;
    }
    t(`${ROUNDS} power cuts in the middle of work: database never damaged, nothing half-saved`, !bad, bad);
    t("the cuts really happened while it was working (killed, not finished)", killed === ROUNDS, killed);
    t("work went on after every restart (orders kept growing)", s.orders > 200, s.orders);

    // settings files (printers.json): killed while saving, 15 times
    let badSet = null, sawShop = 0;
    for (let i = 1; i <= 15; i++) {
      const r = await runWorker(dir, false, 30 + Math.floor(Math.random() * 300), "settings");
      let j; try { j = JSON.parse(fs.readFileSync(path.join(dir, "printers.json"), "utf8")); } catch (e) { badSet = { round: i, error: e.message, text: fs.readFileSync(path.join(dir, "printers.json"), "utf8").slice(0, 120) }; break; }
      if (!/^Shop \d+$/.test(j.shopName)) { badSet = { round: i, j }; break; }
      sawShop = Number(j.shopName.slice(5));
    }
    t("printer settings killed while saving, 15 times: the file is always whole (old or new, never half)", !badSet && sawShop > 0, badSet);
    // a settings file broken by an OLD version (no safe saving then): the last good copy is used, not the defaults
    const printer = require(path.join(dir, "printer.js"));
    const good = JSON.parse(fs.readFileSync(path.join(dir, "printers.json"), "utf8"));
    fs.writeFileSync(path.join(dir, "printers.json.bak"), JSON.stringify(good));
    fs.writeFileSync(path.join(dir, "printers.json"), '{"shopName": "Sho');   // cut in the middle
    const loaded = printer.load();
    t("printers.json cut in half: the .bak copy is used (printers not forgotten)", loaded.shopName === good.shopName && loaded.kitchen.ip === good.kitchen.ip, loaded);
    const sf = require(path.join(dir, "safefile.js"));
    sf.writeJson(path.join(dir, "printers.json"), { ...good, shopName: "After fix" });
    t("the next save writes a whole file again and keeps the old good one as .bak", JSON.parse(fs.readFileSync(path.join(dir, "printers.json"), "utf8")).shopName === "After fix" && !fs.existsSync(path.join(dir, "printers.json.tmp")));
    const ups = [["apply-update.js", "KEEP"], ["install-windows.js", "SKIP"]].map(([f, v]) => { const src = fs.readFileSync(path.join(__dirname, f), "utf8"); const m = src.match(new RegExp("const " + v + " = (/.*/i?);")); return eval(m[1]); });
    t("updater and installer never replace printers.json.bak / backup.json.bak (shop data)", ups.every((re) => re.test("printers.json.bak") && re.test("backup.json.tmp") && re.test("printers.json") && !re.test("server.js")));
    const db = require("node:sqlite"); const d = new db.DatabaseSync(path.join(dir, "pizza.db"));
    d.close();
    t("database is told to write each sale to the disk at once (synchronous = FULL)", /synchronous = FULL/.test(fs.readFileSync(path.join(__dirname, "db.js"), "utf8")));
  } catch (e) { t("test ran without crashing", false, String(e && e.stack || e)); }
  fs.rmSync(dir, { recursive: true, force: true });
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  process.exit(fails ? 1 : 0);
})();
