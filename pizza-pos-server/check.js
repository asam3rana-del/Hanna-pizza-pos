// Step 50: "Shop check" for the manager. Looks at the things the pre-trial checklist asks about and says OK / Check / Problem for each.
// Reads only (the only thing it does is try to open a connection to each printer's IP for a moment). Nothing is changed or sent.
const fs = require("fs");
const path = require("path");
const net = require("net");
const db = require("./db");
const printer = require("./printer");
const backup = require("./backup");
const cloud = require("./cloud");
const billsMod = require("./bills");

const SAMPLE = new Set(["Chicken Tikka", "Fajita", "Cheese Lover", "Fries", "Garlic Bread", "Cold Drink"]);   // the demo menu from db.js
const ok = (id, label, detail) => ({ id, label, status: "ok", detail });
const warn = (id, label, detail) => ({ id, label, status: "warn", detail });
const bad = (id, label, detail) => ({ id, label, status: "bad", detail });

// Step 98: on a phone running the server in Termux, is there a recent copy of the backup in the phone's Downloads (Step 96)?
// Returns null when this is not a Termux phone (a PC): then the line is not shown. Reads only.
const BK_NAME = /^pizza-(\d{4})-(\d{2})-(\d{2})_(\d{2})(\d{2})(-auto)?\.db$/;
function phoneCopy(now, env = process.env) {
  const termux = String(env.PREFIX || "").includes("com.termux") || !!env.PIZZA_BACKUP_DIR;
  if (!termux) return null;
  const home = env.HOME || "";
  const dir = env.PIZZA_BACKUP_DIR || path.join(home, "storage", "downloads", "pizza-pos-backups");
  const label = "Copy on this phone (Downloads)";
  if (!env.PIZZA_BACKUP_DIR && !fs.existsSync(path.join(home, "storage", "downloads")))
    return warn("phone", label, "Phone storage is not allowed yet. In Termux run `termux-setup-storage` once (allow), then `sh copy-backup-termux.sh`.");
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => BK_NAME.test(n)); } catch {}
  if (!names.length) return warn("phone", label, "No copy in Downloads/pizza-pos-backups yet. In Termux run `sh copy-backup-termux.sh` (start-termux.sh also does it every ~6 hours).");
  names.sort();
  const m = BK_NAME.exec(names[names.length - 1]);
  const at = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]).getTime();
  const age = now - at;
  return age > 36 * 36e5
    ? warn("phone", label, `Newest copy is from a backup ${ageText(age)} old. Is start-termux.sh running? Run \`sh copy-backup-termux.sh\` now.`)
    : ok("phone", label, `Newest copy is from a backup ${ageText(age)} ago, ${names.length} kept in Downloads/pizza-pos-backups.`);
}

// Step 111: on a Termux phone, will the server start by itself after a phone restart or a flat battery? (install-termux-boot.sh, Step 95,
// writes ~/.termux/boot/pizza-pos.sh.) Warns when that file is missing, or when it points at a folder this server is not in
// (the program was moved or reinstalled). Returns null when this is not a Termux phone. Reads only. `env` and `dir` can be replaced for testing.
function bootStart(env = process.env, dir = __dirname) {
  if (!String(env.PREFIX || "").includes("com.termux")) return null;
  const label = "Start after phone restart", file = path.join(env.HOME || "", ".termux", "boot", "pizza-pos.sh");
  let txt = ""; try { txt = fs.readFileSync(file, "utf8"); } catch {
    return warn("boot", label, "The server will NOT start by itself after a phone restart or a flat battery. In Termux run `sh install-termux-boot.sh` (needs the Termux:Boot app, from the same place as Termux, opened once).");
  }
  const m = txt.match(/^cd "([^"]+)"/m);
  if (m) {
    const real = (x) => { try { return fs.realpathSync(x); } catch { return null; } };
    const there = real(m[1]), here = real(dir);
    if (!there) return warn("boot", label, `The start-at-boot file points to ${m[1]}, which is not there any more. In Termux go to the right pizza-pos-server folder and run \`sh install-termux-boot.sh\` again.`);
    if (here && there !== here) return warn("boot", label, `The start-at-boot file starts the server in ${m[1]}, not in this folder (${dir}). Run \`sh install-termux-boot.sh\` here to fix it.`);
  }
  return ok("boot", label, "Set up: the server starts by itself about 30 seconds after the phone restarts (Termux:Boot opened once, Termux battery set to Unrestricted).");
}

// Step 99: free space on the disk / phone storage the database and backups live on. A full phone stops orders from being saved.
// Returns null when this Node cannot tell (then the line is not shown). Reads only. `statfs` can be replaced for testing.
function freeSpace(dir, statfs = fs.statfsSync) {
  if (typeof statfs !== "function") return null;
  let s; try { s = statfs(dir); } catch { return null; }
  const free = Number(s.bavail) * Number(s.bsize), total = Number(s.blocks) * Number(s.bsize);
  if (!Number.isFinite(free) || !Number.isFinite(total) || total <= 0) return null;
  const MB = 1048576, label = "Free space";
  const txt = free >= 1024 * MB ? (free / 1024 / MB).toFixed(1) + " GB" : Math.round(free / MB) + " MB";
  const of = total >= 1024 * MB ? (total / 1024 / MB).toFixed(0) + " GB" : Math.round(total / MB) + " MB";
  return free < 100 * MB ? bad("space", label, `Only ${txt} free of ${of}. New orders and backups can fail. Delete photos/videos/downloads or move files to another drive now.`)
    : free < 500 * MB ? warn("space", label, `${txt} free of ${of}. Getting low: clear some files soon so backups keep working.`)
    : ok("space", label, `${txt} free of ${of}.`);
}

// Step 113: what the program itself uses on the disk / phone storage (database, backups folder, logs folder), so when "Free space"
// gets low the manager can see what is taking the room. Returns null when nothing can be read. Reads only. `dir` can be replaced for testing.
function folderSize(d) {
  let total = 0, files = 0;
  const walk = (x, depth) => {
    let ents = []; try { ents = fs.readdirSync(x, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const f = path.join(x, e.name);
      if (e.isDirectory()) { if (depth < 3) walk(f, depth + 1); }
      else { try { total += fs.statSync(f).size; files++; } catch {} }
    }
  };
  walk(d, 0);
  return { total, files };
}
function storageUse(dir = __dirname) {
  const MB = 1048576, label = "Space used by the program";
  let dbBytes = 0;
  for (const n of ["pizza.db", "pizza.db-wal", "pizza.db-shm"]) { try { dbBytes += fs.statSync(path.join(dir, n)).size; } catch {} }
  const bk = folderSize(path.join(dir, "backups")), lg = folderSize(path.join(dir, "logs"));
  if (!dbBytes && !bk.files && !lg.files) return null;
  const fmt = (b) => (b >= 1024 * MB ? (b / 1024 / MB).toFixed(1) + " GB" : b >= MB ? Math.round(b / MB) + " MB" : "under 1 MB");
  const txt = `Database ${fmt(dbBytes)}, backups ${fmt(bk.total)} (${bk.files} file${bk.files === 1 ? "" : "s"}), logs ${fmt(lg.total)} (${lg.files} file${lg.files === 1 ? "" : "s"}).`;
  if (bk.total > 2048 * MB) return warn("storage", label, txt + " The backups folder is big: delete the oldest files in the backups folder (keep the newest few) after the latest backup is safe elsewhere.");
  if (lg.total > 300 * MB) return warn("storage", label, txt + " The logs folder is big: the server may be failing again and again. Read the newest file in the logs folder.");
  return ok("storage", label, txt);
}

// Step 100: how long this server has been running. The start script (Step 94) restarts it by itself after a crash, which hides the crash:
// a very recent start that nobody asked for is worth a look. Reads only. `secs` can be replaced for testing.
// Step 265: errors saved in the last 24 hours (Home > Errors). A crash is red, other errors yellow.
function errorsLine(now = Date.now()) {
  const label = "Errors (last 24 hours)";
  try {
    const rows = db.prepare("SELECT source, message, count FROM error_log WHERE last_at >= ? ORDER BY last_at DESC").all(new Date(now - 864e5).toISOString());
    if (!rows.length) return ok("errors", label, "None.");
    const times = rows.reduce((a, r) => a + r.count, 0), crash = rows.find((r) => /^CRASH/.test(r.message));
    const txt = `${rows.length} different error${rows.length === 1 ? "" : "s"} (${times} time${times === 1 ? "" : "s"}), newest: ${rows[0].message.slice(0, 120)}. Open Home > Errors; if it keeps happening, send the support file to the seller.`;
    return crash ? bad("errors", label, "The server CRASHED and restarted. " + txt) : warn("errors", label, txt);
  } catch { return ok("errors", label, "None."); }
}
function runningFor(secs = process.uptime()) {
  const label = "Server running";
  if (!Number.isFinite(secs) || secs < 0) return null;
  const mins = Math.round(secs / 60), h = Math.floor(mins / 60);
  const txt = mins < 1 ? "less than a minute" : mins < 60 ? mins + " min" : h < 48 ? h + " h " + (mins % 60) + " min" : Math.floor(h / 24) + " days";
  return mins < 10 ? warn("uptime", label, `Started ${txt} ago. If you did not restart it yourself it may have crashed and started again: look at the newest file in the logs folder.`)
    : ok("uptime", label, `Running for ${txt} without a restart.`);
}

// Step 102: which program version is installed (version.txt is shipped in every zip with the step number).
// Returns null when the file is missing or empty. Reads only. `file` can be replaced for testing.
function version(file = path.join(__dirname, "version.txt")) {
  let t = ""; try { t = fs.readFileSync(file, "utf8"); } catch { return null; }
  t = t.replace(/\s+/g, " ").trim().slice(0, 40);
  return t ? ok("version", "Program version", `${t}. Check this matches the zip you meant to install.`) : null;
}

// Step 106: when the program was last updated (update-termux.sh adds a line to update-log.txt each time).
// Returns null when there is no log (never updated with the script, or not on the phone). Reads only.
function lastUpdate(file = path.join(__dirname, "update-log.txt")) {
  let t = ""; try { t = fs.readFileSync(file, "utf8"); } catch { return null; }
  const last = t.split(/\r?\n/).map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean).pop();
  return last ? ok("lastupdate", "Last update", last.slice(0, 120)) : null;
}

// Can this printer's IP be reached right now? (the same port the slips are sent to)
function reach(ip, port, ms = 1500) {
  return new Promise((resolve) => {
    const s = net.connect({ host: ip, port: Number(port) || 9100 });
    const done = (v) => { s.destroy(); resolve(v); };
    s.setTimeout(ms, () => done(false));
    s.once("connect", () => done(true));
    s.once("error", () => done(false));
  });
}
const ageText = (ms) => { const h = Math.round(ms / 36e5); return h < 48 ? h + " hours" : Math.round(h / 24) + " days"; };

// Step 110: is any record in the data dated AFTER "now"? That means this device's clock was wrong or went back at some point
// (a flat battery or a date reset on the phone), and new orders / reports will land on the wrong day.
// `get` returns the newest timestamps (ISO text) of the tables; replaceable for testing. Returns null when all is well. Reads only.
function newestStamps() {
  const out = [];
  for (const [sql, label] of [["SELECT MAX(created_at) m FROM orders", "an order"], ["SELECT MAX(at) m FROM audit_log", "an Activity log entry"]]) {
    try { const r = db.prepare(sql).get(); if (r && r.m) out.push({ at: String(r.m), label }); } catch {}
  }
  return out;
}
function clockVsData(now = Date.now(), get = newestStamps) {
  let rows = []; try { rows = get() || []; } catch { return null; }
  let worst = null;
  for (const r of rows) {
    const t = Date.parse(r.at);
    if (Number.isFinite(t) && t - now > 10 * 6e4 && (!worst || t > worst.t)) worst = { t, label: r.label, at: r.at };
  }
  if (!worst) return null;
  const mins = Math.round((worst.t - now) / 6e4), h = Math.round(mins / 60);
  const ahead = mins < 60 ? mins + " minutes" : h < 48 ? h + " hours" : Math.round(h / 24) + " days";
  return bad("clockdata", "Dates in the data", `${worst.label} is dated ${worst.at.slice(0, 16).replace("T", " ")} UTC, ${ahead} AHEAD of this device's clock now. The clock was probably wrong or went back (flat battery, date reset). Set the correct date and time, then look at Reports for orders on the wrong day.`);
}

// Step 161: earlier days (last 14) whose cash drawer was opened but never closed. Today is judged by the "Cash drawer" line above.
// Returns null when there are none (then the line is not shown). Reads only. `get` (rows of {date}, newest first) can be replaced for testing.
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dayNum = (ymd) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || "")); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) / 864e5 : NaN; };
const dayText = (ymd) => `${+ymd.slice(8, 10)} ${MON[+ymd.slice(5, 7) - 1]}`;
function unclosedRows(today) {
  const since = new Date((dayNum(today) - 14) * 864e5).toISOString().slice(0, 10);
  return db.prepare("SELECT date FROM cash_days WHERE (closed IS NULL OR closed = 0) AND date < ? AND date >= ? ORDER BY date DESC").all(today, since);
}
function unclosedDays(today, get = unclosedRows) {
  if (!Number.isFinite(dayNum(today))) return null;
  let rows = []; try { rows = get(today) || []; } catch { return null; }
  rows = rows.filter((r) => Number.isFinite(dayNum(r.date)) && dayNum(r.date) < dayNum(today));
  if (!rows.length) return null;
  const label = "Earlier days not closed", oldest = rows[rows.length - 1].date, age = dayNum(today) - dayNum(oldest);
  const text = rows.slice(0, 3).map((r) => dayText(r.date)).join(", ") + (rows.length > 3 ? ` (and ${rows.length - 3} more)` : "");
  const msg = `The cash drawer was opened but never closed for: ${text}. Count the cash and close the day on the Cash drawer page, so the day's difference is on record.`;
  return age > 3 ? bad("drawerold", label, msg) : warn("drawerold", label, msg);
}

// Step 162: orders from EARLIER days (last 14) that are still open (not started / being made / ready / served, never finished or cancelled).
// Today's orders are judged by the "Orders waiting" line. Returns null when there are none (then the line is not shown). Reads only.
// `get` (rows of {order_no, order_date, status}, oldest first) can be replaced for testing.
function oldOpenRows(today) {
  const since = new Date((dayNum(today) - 14) * 864e5).toISOString().slice(0, 10);
  return db.prepare("SELECT order_no, order_date, status FROM orders WHERE order_date < ? AND order_date >= ? AND status IN ('new','preparing','ready','served') ORDER BY order_date ASC, order_no ASC").all(today, since);
}
function oldOpenOrders(today, get = oldOpenRows) {
  if (!Number.isFinite(dayNum(today))) return null;
  let rows = []; try { rows = get(today) || []; } catch { return null; }
  rows = rows.filter((r) => Number.isFinite(dayNum(r.order_date)) && dayNum(r.order_date) < dayNum(today));
  if (!rows.length) return null;
  const label = "Old open orders", age = dayNum(today) - dayNum(rows[0].order_date);
  const text = rows.slice(0, 4).map((r) => `#${r.order_no} (${dayText(r.order_date)}, ${r.status})`).join("; ") + (rows.length > 4 ? ` (and ${rows.length - 4} more)` : "");
  const msg = `${rows.length} order${rows.length === 1 ? "" : "s"} from earlier days ${rows.length === 1 ? "is" : "are"} still open: ${text}. Finish or cancel ${rows.length === 1 ? "it" : "each one"}, otherwise the money and stock stay unsettled.`;
  return age > 3 ? bad("oldopen", label, msg) : warn("oldopen", label, msg);
}

// Step 163: active menu items that cannot be sold properly: no price at all, or one size priced 0 while another size has a price.
// Returns null when all is well (then the line is not shown). Reads only. `get` ({ total, noPrice: [name], zeroSizes: [{ name, size }] }) can be replaced for testing.
function menuPriceRows() {
  const total = db.prepare("SELECT COUNT(*) n FROM menu_items WHERE active = 1").get().n;
  const noPrice = db.prepare("SELECT m.name FROM menu_items m WHERE m.active = 1 AND NOT EXISTS (SELECT 1 FROM menu_prices p WHERE p.item_id = m.id AND p.price > 0) ORDER BY m.name").all().map((r) => r.name);
  const zeroSizes = db.prepare("SELECT m.name, p.size FROM menu_items m JOIN menu_prices p ON p.item_id = m.id WHERE m.active = 1 AND p.price <= 0 AND EXISTS (SELECT 1 FROM menu_prices q WHERE q.item_id = m.id AND q.price > 0) ORDER BY m.name, p.size").all();
  return { total, noPrice, zeroSizes };
}
function menuPrices(get = menuPriceRows) {
  let r; try { r = get(); } catch { return null; }
  const noPrice = (r && r.noPrice) || [], zero = (r && r.zeroSizes) || [];
  if (!noPrice.length && !zero.length) return null;
  const more = (n, k) => (n > k ? ` (and ${n - k} more)` : "");
  const parts = [];
  if (noPrice.length) parts.push(`No price: ${noPrice.slice(0, 4).join(", ")}${more(noPrice.length, 4)}`);
  if (zero.length) parts.push(`Priced at 0: ${zero.slice(0, 4).map((z) => (z.size ? `${z.name} (${z.size})` : z.name)).join(", ")}${more(zero.length, 4)}`);
  const msg = `${parts.join(". ")}. Fix the prices in the Menu editor, or hide the item if you do not sell it.`;
  return r.total > 0 && noPrice.length >= r.total ? bad("prices", "Menu prices", msg) : warn("prices", "Menu prices", msg);
}

// Step 164: stock at opening time. Out = active ingredient used in a recipe whose stock is 0 or less. Low = active ingredient with a minimum set whose stock is at or under it (but above 0).
// Returns null when all is well (then the line is not shown). Reads only. `get` ({ out: [name], low: [{ name, qty, min_qty, unit }] }) can be replaced for testing.
function stockRows() {
  const out = db.prepare("SELECT i.name FROM ingredients i WHERE i.active = 1 AND i.qty <= 0 AND EXISTS (SELECT 1 FROM recipe_lines r WHERE r.ingredient_id = i.id) ORDER BY i.name").all().map((r) => r.name);
  const low = db.prepare("SELECT i.name, i.qty, i.min_qty, i.unit FROM ingredients i WHERE i.active = 1 AND i.min_qty > 0 AND i.qty > 0 AND i.qty <= i.min_qty ORDER BY i.name").all();
  return { out, low };
}
function stockLow(get = stockRows) {
  let r; try { r = get(); } catch { return null; }
  const out = (r && r.out) || [], low = (r && r.low) || [];
  if (!out.length && !low.length) return null;
  const num = (x) => String(+(+x).toFixed(2)), more = (n, k) => (n > k ? ` (and ${n - k} more)` : "");
  const parts = [];
  if (out.length) parts.push(`Finished: ${out.slice(0, 4).join(", ")}${more(out.length, 4)}`);
  if (low.length) parts.push(`Running low: ${low.slice(0, 4).map((x) => `${x.name} ${num(x.qty)}${x.unit ? " " + x.unit : ""} (min ${num(x.min_qty)})`).join(", ")}${more(low.length, 4)}`);
  const msg = `${parts.join(". ")}. Buy or receive stock on the Stock page before service.`;
  return out.length ? bad("stocklow", "Stock", msg) : warn("stocklow", "Stock", msg);
}

// Step 165: money still owed to suppliers (udhaar). Per supplier: owed = prices written for it minus what was handed over at once minus later payments (same sums as Stock > Suppliers).
// The age is counted from the oldest purchase that is still unpaid, taking payments off the oldest udhaar first. Not shown when nothing is owed.
// Returns null when nothing is owed or on any error. Reads only. `get` ([{ supplier, owed, since: "YYYY-MM-DD" }]) can be replaced for testing.
function supplierRows() {
  const by = new Map(), m2 = (n) => Math.round(n * 100) / 100;
  const sup = (name) => { const k = name.toLowerCase(); if (!by.has(k)) by.set(k, { supplier: name, chunks: [], pay: 0 }); return by.get(k); };
  for (const r of db.prepare("SELECT supplier, date, paid, cash_paid FROM stock_moves WHERE kind = 'purchase' AND supplier IS NOT NULL AND supplier != '' AND paid IS NOT NULL ORDER BY id").all()) {
    const s = sup(r.supplier), udhaar = r.paid - (r.cash_paid === null || r.cash_paid === undefined ? r.paid : r.cash_paid);
    if (udhaar > 0.005) s.chunks.push({ date: r.date, left: udhaar });
  }
  for (const r of db.prepare("SELECT supplier, amount FROM supplier_payments ORDER BY id").all()) sup(r.supplier).pay += r.amount;
  const out = [];
  for (const s of by.values()) {
    let pay = s.pay;
    for (const c of s.chunks) { const t = Math.min(c.left, pay); c.left -= t; pay -= t; }
    const open = s.chunks.filter((c) => c.left > 0.005);
    const owed = m2(open.reduce((a, c) => a + c.left, 0));
    if (owed > 0.005) out.push({ supplier: s.supplier, owed, since: open[0].date });
  }
  return out;
}
function supplierOwed(today, get = supplierRows) {
  let rows; try { rows = get(); } catch { return null; }
  rows = (rows || []).filter((r) => r && r.owed > 0);
  if (!rows.length) return null;
  const now = dayNum(today);
  const aged = rows.map((r) => ({ ...r, days: Number.isFinite(now) && Number.isFinite(dayNum(r.since)) ? Math.max(0, Math.round(now - dayNum(r.since))) : 0 }))
    .sort((a, b) => b.days - a.days || b.owed - a.owed || a.supplier.localeCompare(b.supplier));
  const total = rows.reduce((a, r) => a + r.owed, 0), rs = (n) => "Rs " + Math.round(n).toLocaleString("en-US");
  const oldest = aged[0], more = aged.length > 4 ? ` (and ${aged.length - 4} more)` : "";
  const list = aged.slice(0, 4).map((r) => `${r.supplier} ${rs(r.owed)}${r.days > 30 ? ` (${r.days} days)` : ""}`).join(", ") + more;
  const msg = `${rs(total)} owed to ${aged.length} supplier${aged.length === 1 ? "" : "s"}: ${list}.`;
  if (oldest.days > 90) return bad("suppliers", "Supplier udhaar", `${msg} Oldest is over 90 days. Stock page > Suppliers > Pay.`);
  if (oldest.days > 30) return warn("suppliers", "Supplier udhaar", `${msg} Oldest is over 30 days. Stock page > Suppliers > Pay.`);
  return ok("suppliers", "Supplier udhaar", `${msg} All within 30 days.`);
}

// Step 166: stock that was not counted for a long time. Looks at active ingredients used in a recipe and the date of their last "count" in the stock history (the starting stock also counts).
// Returns null when every one was counted in the last 30 days, or there are none. Reads only. `get` ([{ name, last: "YYYY-MM-DD" | null }]) can be replaced for testing.
function countRows() {
  return db.prepare("SELECT i.name, (SELECT MAX(m.date) FROM stock_moves m WHERE m.ingredient_id = i.id AND m.kind = 'count') last FROM ingredients i WHERE i.active = 1 AND EXISTS (SELECT 1 FROM recipe_lines r WHERE r.ingredient_id = i.id) ORDER BY i.name").all();
}
function stockCounted(today, get = countRows) {
  let rows; try { rows = get(); } catch { return null; }
  const now = dayNum(today);
  if (!Number.isFinite(now) || !rows || !rows.length) return null;
  const old = rows.map((r) => ({ name: r.name, days: r.last && Number.isFinite(dayNum(r.last)) ? Math.max(0, Math.round(now - dayNum(r.last))) : null })).filter((r) => r.days === null || r.days > 30)
    .sort((a, b) => (b.days === null) - (a.days === null) || (b.days || 0) - (a.days || 0) || a.name.localeCompare(b.name));
  if (!old.length) return null;
  const more = old.length > 4 ? ` (and ${old.length - 4} more)` : "";
  const list = old.slice(0, 4).map((r) => `${r.name} (${r.days === null ? "never" : r.days + " days"})`).join(", ") + more;
  return warn("stockcount", "Stock count", `Not counted for over 30 days: ${list}. Count them on the Stock page (Count) so the numbers match the shelf.`);
}

// Step 167: active ingredients used in a recipe that have no cost written (cost 0 or empty). Profit and food-cost numbers in Reports treat them as free.
// Returns null when every one has a cost. Reads only. `get` ([name]) can be replaced for testing.
function costRows() {
  return db.prepare("SELECT i.name FROM ingredients i WHERE i.active = 1 AND (i.cost IS NULL OR i.cost <= 0) AND EXISTS (SELECT 1 FROM recipe_lines r WHERE r.ingredient_id = i.id) ORDER BY i.name").all().map((r) => r.name);
}
function ingredientCosts(get = costRows) {
  let rows; try { rows = get(); } catch { return null; }
  if (!rows || !rows.length) return null;
  const more = rows.length > 4 ? ` (and ${rows.length - 4} more)` : "";
  return warn("costs", "Ingredient cost", `No cost written: ${rows.slice(0, 4).join(", ")}${more}. Profit and food-cost numbers in Reports count them as free. Write the price when you receive stock (Stock > Received), or set the cost on the Stock page.`);
}

// Step 168: active menu items that have no recipe at all (so selling them uses no stock and shows no cost in profit reports).
// Only checked when the shop uses recipes (at least one recipe line exists); otherwise the line is not shown.
// Returns null when every active item has a recipe. Reads only. `get` ({ used: bool, names: [name] }) can be replaced for testing.
function recipeRows() {
  const used = db.prepare("SELECT COUNT(*) n FROM recipe_lines").get().n > 0;
  const names = used ? db.prepare("SELECT m.name FROM menu_items m WHERE m.active = 1 AND NOT EXISTS (SELECT 1 FROM recipe_lines r WHERE r.item_id = m.id) AND NOT EXISTS (SELECT 1 FROM deal_parts d WHERE d.deal_id = m.id) ORDER BY m.name").all().map((r) => r.name) : [];
  return { used, names };
}
function menuRecipes(get = recipeRows) {
  let r; try { r = get(); } catch { return null; }
  const names = (r && r.used && r.names) || [];
  if (!names.length) return null;
  const more = names.length > 4 ? ` (and ${names.length - 4} more)` : "";
  return warn("recipes", "Recipes", `No recipe: ${names.slice(0, 4).join(", ")}${more}. Selling these does not use up any stock and shows no cost in profit reports. Add a recipe in the Stock page, or ignore this for items like bottled drinks you do not track.`);
}

// Step 169: delivery orders the rider brought back (Delivered) but whose cash was never received (Delivery board > Receive cash), so the order is
// still not completed. Counts orders from the last 14 days: earlier days always, today's only when delivered more than 4 hours ago.
// Returns null when there are none (then the line is not shown). Reads only. `get` (rows of {order_no, order_date, rider_name, delivered_at}, oldest first) can be replaced for testing.
function riderCashRows(today) {
  const since = new Date((dayNum(today) - 14) * 864e5).toISOString().slice(0, 10);
  return db.prepare("SELECT order_no, order_date, rider_name, delivered_at FROM orders WHERE order_date >= ? AND order_date <= ? AND delivery_status = 'delivered' AND rider_id IS NOT NULL AND status NOT IN ('completed','cancelled') ORDER BY order_date ASC, order_no ASC").all(since, today);
}
function riderCash(today, get = riderCashRows, now = Date.now()) {
  if (!Number.isFinite(dayNum(today))) return null;
  let rows = []; try { rows = get(today) || []; } catch { return null; }
  rows = rows.filter((r) => Number.isFinite(dayNum(r.order_date)) && (dayNum(r.order_date) < dayNum(today) || (Date.parse(r.delivered_at || "") < now - 4 * 36e5)));
  if (!rows.length) return null;
  const by = new Map(); for (const r of rows) { const k = r.rider_name || "a rider"; by.set(k, (by.get(k) || 0) + 1); }
  const list = [...by.entries()], age = dayNum(today) - Math.min(...rows.map((r) => dayNum(r.order_date)));
  const text = list.slice(0, 3).map(([n, c]) => `${n} (${c} order${c === 1 ? "" : "s"})`).join(", ") + (list.length > 3 ? ` (and ${list.length - 3} more)` : "");
  const msg = `Delivered but cash not received: ${text}. On the Delivery page press Receive cash for each rider, so the money reaches the drawer and the orders complete.`;
  return age > 3 ? bad("ridercash", "Rider cash", msg) : warn("ridercash", "Rider cash", msg);
}

// Step 170: table bookings from EARLIER days (last 14) still marked "booked": the guest was never seated, marked no-show or cancelled.
// They distort the no-show report and the table's booked tile history. Returns null when there are none (then the line is not shown). Reads only.
// `get` (rows of {name, date, time}, oldest first) can be replaced for testing.
function oldBookingRows(today) {
  const since = new Date((dayNum(today) - 14) * 864e5).toISOString().slice(0, 10);
  return db.prepare("SELECT name, date, time FROM reservations WHERE date < ? AND date >= ? AND status = 'booked' ORDER BY date ASC, time ASC").all(today, since);
}
function oldBookings(today, get = oldBookingRows) {
  if (!Number.isFinite(dayNum(today))) return null;
  let rows = []; try { rows = get(today) || []; } catch { return null; }
  rows = rows.filter((r) => Number.isFinite(dayNum(r.date)) && dayNum(r.date) < dayNum(today));
  if (!rows.length) return null;
  const text = rows.slice(0, 3).map((r) => `${r.name || "guest"} (${dayText(r.date)}${r.time ? " " + r.time : ""})`).join("; ") + (rows.length > 3 ? ` (and ${rows.length - 3} more)` : "");
  const msg = `${rows.length} booking${rows.length === 1 ? "" : "s"} from earlier days still ${rows.length === 1 ? "says" : "say"} "booked": ${text}. Open Reservations and mark ${rows.length === 1 ? "it" : "each one"} No-show (or Cancel), so the no-show report is right.`;
  return warn("oldbook", "Old bookings", msg);
}

// Step 171: cash drawer days (last 14, before today) that were closed with a difference between the counted cash and what the system expected (counted minus expected, so below zero = short).
// Warns from Rs 100 (any day), Problem from Rs 500 on one day. Returns null when every closed day matched (then the line is not shown). Reads only.
// `get` (rows of {date, difference}, oldest first) can be replaced for testing.
function drawerDiffRows(today) {
  const since = new Date((dayNum(today) - 14) * 864e5).toISOString().slice(0, 10);
  return db.prepare("SELECT date, counted_cash - expected_cash AS difference FROM cash_days WHERE date < ? AND date >= ? AND closed AND counted_cash IS NOT NULL AND expected_cash IS NOT NULL ORDER BY date ASC").all(today, since);
}
function drawerDiffs(today, get = drawerDiffRows) {
  if (!Number.isFinite(dayNum(today))) return null;
  let rows = []; try { rows = get(today) || []; } catch { return null; }
  rows = rows.filter((r) => Number.isFinite(dayNum(r.date)) && dayNum(r.date) < dayNum(today) && Number.isFinite(+r.difference) && Math.abs(+r.difference) >= 100);
  if (!rows.length) return null;
  const rs = (n) => "Rs " + Math.abs(Math.round(+n)).toLocaleString("en-US");
  const one = (r) => `${dayText(r.date)} ${+r.difference < 0 ? "short" : "over"} ${rs(r.difference)}`;
  const text = rows.slice(0, 3).map(one).join("; ") + (rows.length > 3 ? ` (and ${rows.length - 3} more)` : "");
  const msg = `Cash did not match on ${rows.length} closed day${rows.length === 1 ? "" : "s"}: ${text}. Look at that day on the Cash drawer page (cash out without a reason, a refund, rider cash) and ask who handled the cash.`;
  return rows.some((r) => Math.abs(+r.difference) >= 500) ? bad("drawerdiff", "Cash difference", msg) : warn("drawerdiff", "Cash difference", msg);
}

// Step 172: refunds of the last 7 days (today included) grouped by the staff member who did them. Shows the line when one person did 3 or more
// (Problem from 5). Returns null when nobody did that many (then the line is not shown). Reads only.
// `get` (rows of {staff, n, amount}) can be replaced for testing.
function refundRows(today) {
  const since = new Date((dayNum(today) - 6) * 864e5).toISOString().slice(0, 10);
  return db.prepare("SELECT staff, COUNT(*) n, SUM(ABS(amount)) amount FROM refunds WHERE date >= ? AND date <= ? GROUP BY staff ORDER BY n DESC, amount DESC").all(since, today);
}
function manyRefunds(today, get = refundRows) {
  if (!Number.isFinite(dayNum(today))) return null;
  let rows = []; try { rows = get(today) || []; } catch { return null; }
  rows = rows.filter((r) => Number(r.n) >= 3);
  if (!rows.length) return null;
  const rs = (n) => "Rs " + Math.round(Number(n) || 0).toLocaleString("en-US");
  const text = rows.slice(0, 3).map((r) => `${r.staff || "unknown"}: ${r.n} refunds, ${rs(r.amount)}`).join("; ") + (rows.length > 3 ? ` (and ${rows.length - 3} more)` : "");
  const msg = `Many refunds in the last 7 days: ${text}. Look at the Activity log and the refund reasons (Reports > Discounts, cancels, refunds) to be sure they were all real.`;
  return rows.some((r) => Number(r.n) >= 5) ? bad("refunds", "Refunds", msg) : warn("refunds", "Refunds", msg);
}

// Step 173: discounts given in the last 7 days (today included), grouped by the staff member who took the order (orders.created_by; cancelled orders not counted).
// Shows the line when one person gave a discount on 5 or more orders AND those discounts are 10% or more of what those orders came to before discount
// (Problem from 20%). Returns null when nobody does that (then the line is not shown). Reads only.
// `get` (rows of {staff, n, discount, sales}) can be replaced for testing.
function discountRows(today) {
  const since = new Date((dayNum(today) - 6) * 864e5).toISOString().slice(0, 10);
  return db.prepare("SELECT created_by staff, COUNT(*) n, SUM(discount) discount, SUM(subtotal) sales FROM orders WHERE order_date >= ? AND order_date <= ? AND status != 'cancelled' AND discount > 0 GROUP BY created_by ORDER BY discount DESC").all(since, today);
}
function heavyDiscounts(today, get = discountRows) {
  if (!Number.isFinite(dayNum(today))) return null;
  let rows = []; try { rows = get(today) || []; } catch { return null; }
  const pct = (r) => (Number(r.sales) > 0 ? (Number(r.discount) / Number(r.sales)) * 100 : 0);
  rows = rows.filter((r) => Number(r.n) >= 5 && pct(r) >= 10).sort((a, b) => Number(b.discount) - Number(a.discount));
  if (!rows.length) return null;
  const rs = (n) => "Rs " + Math.round(Number(n) || 0).toLocaleString("en-US");
  const text = rows.slice(0, 3).map((r) => `${r.staff || "unknown"}: ${r.n} orders, ${rs(r.discount)} (${Math.round(pct(r))}%)`).join("; ") + (rows.length > 3 ? ` (and ${rows.length - 3} more)` : "");
  const msg = `Big discounts in the last 7 days: ${text}. Look at Reports > Discounts, cancels, refunds and the Activity log to be sure they were all agreed.`;
  return rows.some((r) => pct(r) >= 20) ? bad("discounts", "Discounts", msg) : warn("discounts", "Discounts", msg);
}

// Step 174: cash taken OUT of the drawer in the last 7 days (today included) under the vague category "Other" (or no category, i.e. before Step 156),
// grouped by the staff member. Shows the line when one person has 3 or more such cash-outs adding up to Rs 2,000 or more (Problem from Rs 10,000).
// Stock / supplier payments are "Ingredients" so they are not counted. Returns null when nobody does that (then the line is not shown). Reads only.
// `get` (rows of {staff, n, amount}) can be replaced for testing.
function otherOutRows(today) {
  const since = new Date((dayNum(today) - 6) * 864e5).toISOString().slice(0, 10);
  return db.prepare("SELECT staff, COUNT(*) n, SUM(ABS(amount)) amount FROM cash_moves WHERE date >= ? AND date <= ? AND LOWER(kind) LIKE '%out%' AND (category IS NULL OR TRIM(category) = '' OR LOWER(category) = 'other') GROUP BY staff ORDER BY amount DESC").all(since, today);
}
function vagueCashOut(today, get = otherOutRows) {
  if (!Number.isFinite(dayNum(today))) return null;
  let rows = []; try { rows = get(today) || []; } catch { return null; }
  rows = rows.filter((r) => Number(r.n) >= 3 && Number(r.amount) >= 2000).sort((a, b) => Number(b.amount) - Number(a.amount));
  if (!rows.length) return null;
  const rs = (n) => "Rs " + Math.round(Number(n) || 0).toLocaleString("en-US");
  const text = rows.slice(0, 3).map((r) => `${r.staff || "unknown"}: ${r.n} cash-outs, ${rs(r.amount)}`).join("; ") + (rows.length > 3 ? ` (and ${rows.length - 3} more)` : "");
  const msg = `Cash taken out as "Other" in the last 7 days: ${text}. Look at the reasons on the Cash drawer page and Reports > Expenses by category, and ask for a proper category / receipt.`;
  return rows.some((r) => Number(r.amount) >= 10000) ? bad("otherout", "Other cash out", msg) : warn("otherout", "Other cash out", msg);
}

// Step 175: orders CANCELLED in the last 7 days (today included), grouped by the staff member who took the order (orders.created_by).
// Shows the line when one person has 5 or more cancelled orders (Problem from 10). Returns null when nobody does (then the line is not shown). Reads only.
// `get` (rows of {staff, n, amount}) can be replaced for testing.
function cancelRows(today) {
  const since = new Date((dayNum(today) - 6) * 864e5).toISOString().slice(0, 10);
  return db.prepare("SELECT created_by staff, COUNT(*) n, SUM(subtotal) amount FROM orders WHERE order_date >= ? AND order_date <= ? AND status = 'cancelled' GROUP BY created_by ORDER BY n DESC, amount DESC").all(since, today);
}
function manyCancels(today, get = cancelRows) {
  if (!Number.isFinite(dayNum(today))) return null;
  let rows = []; try { rows = get(today) || []; } catch { return null; }
  rows = rows.filter((r) => Number(r.n) >= 5).sort((a, b) => Number(b.n) - Number(a.n) || Number(b.amount) - Number(a.amount));
  if (!rows.length) return null;
  const rs = (n) => "Rs " + Math.round(Number(n) || 0).toLocaleString("en-US");
  const text = rows.slice(0, 3).map((r) => `${r.staff || "unknown"}: ${r.n} cancelled, ${rs(r.amount)}`).join("; ") + (rows.length > 3 ? ` (and ${rows.length - 3} more)` : "");
  const msg = `Many cancelled orders in the last 7 days (orders taken by): ${text}. Look at Reports > Discounts, cancels, refunds and the Activity log to be sure the cancels were real (customer left, wrong order) and not hidden sales.`;
  return rows.some((r) => Number(r.n) >= 10) ? bad("cancels", "Cancelled orders", msg) : warn("cancels", "Cancelled orders", msg);
}

// Step 176: orders that came to NOTHING (total after discount is zero or less, not cancelled) in the last 7 days (today included),
// grouped by the staff member who took the order (orders.created_by). Shows the line when one person has 3 or more such orders
// (Problem from 6). "amount" is what the menu prices added up to (subtotal), i.e. the food given free. Returns null when nobody does (then no line). Reads only.
// `get` (rows of {staff, n, amount}) can be replaced for testing.
function freeOrderRows(today) {
  const since = new Date((dayNum(today) - 6) * 864e5).toISOString().slice(0, 10);
  return db.prepare("SELECT created_by staff, COUNT(*) n, SUM(subtotal) amount FROM orders WHERE order_date >= ? AND order_date <= ? AND status != 'cancelled' AND (COALESCE(subtotal, 0) - COALESCE(discount, 0)) <= 0 GROUP BY created_by ORDER BY n DESC, amount DESC").all(since, today);
}
function freeOrders(today, get = freeOrderRows) {
  if (!Number.isFinite(dayNum(today))) return null;
  let rows = []; try { rows = get(today) || []; } catch { return null; }
  rows = rows.filter((r) => Number(r.n) >= 3).sort((a, b) => Number(b.n) - Number(a.n) || Number(b.amount) - Number(a.amount));
  if (!rows.length) return null;
  const rs = (n) => "Rs " + Math.round(Number(n) || 0).toLocaleString("en-US");
  const text = rows.slice(0, 3).map((r) => `${r.staff || "unknown"}: ${r.n} free orders, ${rs(r.amount)} of food`).join("; ") + (rows.length > 3 ? ` (and ${rows.length - 3} more)` : "");
  const msg = `Orders with nothing to pay in the last 7 days (orders taken by): ${text}. Look at Reports > Discounts, cancels, refunds and the Activity log to be sure they were really free (staff meal, owner's guest, remake) and not given away.`;
  return rows.some((r) => Number(r.n) >= 6) ? bad("freeorders", "Free orders", msg) : warn("freeorders", "Free orders", msg);
}

// Step 177: DELIVERY orders cancelled AFTER they had gone out with a rider (status cancelled, delivery_status "out", out_at filled) in the last 7 days
// (today included), grouped by the staff member who took the order (orders.created_by). Food and cash have already left the shop, so this is the
// classic way to hide a sale. Shows the line when one person has 2 or more such orders (Problem from 4). Returns null when nobody does. Reads only.
// `get` (rows of {staff, n, amount}) can be replaced for testing.
function lateCancelRows(today) {
  const since = new Date((dayNum(today) - 6) * 864e5).toISOString().slice(0, 10);
  return db.prepare("SELECT created_by staff, COUNT(*) n, SUM(subtotal) amount FROM orders WHERE order_date >= ? AND order_date <= ? AND status = 'cancelled' AND delivery_status = 'out' GROUP BY created_by ORDER BY n DESC, amount DESC").all(since, today);
}
function lateCancels(today, get = lateCancelRows) {
  if (!Number.isFinite(dayNum(today))) return null;
  let rows = []; try { rows = get(today) || []; } catch { return null; }
  rows = rows.filter((r) => Number(r.n) >= 2).sort((a, b) => Number(b.n) - Number(a.n) || Number(b.amount) - Number(a.amount));
  if (!rows.length) return null;
  const rs = (n) => "Rs " + Math.round(Number(n) || 0).toLocaleString("en-US");
  const text = rows.slice(0, 3).map((r) => `${r.staff || "unknown"}: ${r.n} orders, ${rs(r.amount)}`).join("; ") + (rows.length > 3 ? ` (and ${rows.length - 3} more)` : "");
  const msg = `Delivery orders cancelled after the rider had already taken them in the last 7 days (orders taken by): ${text}. Ask what happened to the food and the cash, and look at the Activity log and the Riders page.`;
  return rows.some((r) => Number(r.n) >= 4) ? bad("latecancels", "Cancelled after going out", msg) : warn("latecancels", "Cancelled after going out", msg);
}

// Step 178: single BIG cash-outs from the drawer in the last 7 days (today included): any one cash-out of Rs 5,000 or more (Problem from Rs 20,000),
// whatever its category. Shows the biggest 3 with who took it, the category and the day. Returns null when there is none. Reads only.
// `get` (rows of {staff, date, category, amount}) can be replaced for testing.
function bigOutRows(today) {
  const since = new Date((dayNum(today) - 6) * 864e5).toISOString().slice(0, 10);
  return db.prepare("SELECT staff, date, category, ABS(amount) amount FROM cash_moves WHERE date >= ? AND date <= ? AND LOWER(kind) LIKE '%out%' AND ABS(amount) >= 5000 ORDER BY ABS(amount) DESC").all(since, today);
}
function bigCashOut(today, get = bigOutRows) {
  if (!Number.isFinite(dayNum(today))) return null;
  let rows = []; try { rows = get(today) || []; } catch { return null; }
  rows = rows.filter((r) => Number(r.amount) >= 5000).sort((a, b) => Number(b.amount) - Number(a.amount));
  if (!rows.length) return null;
  const rs = (n) => "Rs " + Math.round(Number(n) || 0).toLocaleString("en-US");
  const when = (d) => (Number.isFinite(dayNum(d)) ? ", " + dayText(d) : "");
  const text = rows.slice(0, 3).map((r) => `${rs(r.amount)} by ${r.staff || "unknown"} (${String(r.category || "").trim() || "no category"}${when(r.date)})`).join("; ") + (rows.length > 3 ? ` (and ${rows.length - 3} more)` : "");
  const msg = `Big cash taken out of the drawer in the last 7 days: ${text}. Match each one with a receipt or a reason on the Cash drawer page.`;
  return rows.some((r) => Number(r.amount) >= 20000) ? bad("bigout", "Big cash out", msg) : warn("bigout", "Big cash out", msg);
}

// Step 179: single BIG refunds in the last 7 days (today included): any one refund of Rs 3,000 or more (Problem from Rs 10,000).
// Shows the biggest 3 with who did it and the day. Returns null when there is none. Reads only.
// `get` (rows of {staff, date, amount}) can be replaced for testing.
function bigRefundRows(today) {
  const since = new Date((dayNum(today) - 6) * 864e5).toISOString().slice(0, 10);
  return db.prepare("SELECT staff, date, ABS(amount) amount FROM refunds WHERE date >= ? AND date <= ? AND ABS(amount) >= 3000 ORDER BY ABS(amount) DESC").all(since, today);
}
function bigRefunds(today, get = bigRefundRows) {
  if (!Number.isFinite(dayNum(today))) return null;
  let rows = []; try { rows = get(today) || []; } catch { return null; }
  rows = rows.filter((r) => Number(r.amount) >= 3000).sort((a, b) => Number(b.amount) - Number(a.amount));
  if (!rows.length) return null;
  const rs = (n) => "Rs " + Math.round(Number(n) || 0).toLocaleString("en-US");
  const when = (d) => (Number.isFinite(dayNum(d)) ? " on " + dayText(d) : "");
  const text = rows.slice(0, 3).map((r) => `${rs(r.amount)} by ${r.staff || "unknown"}${when(r.date)}`).join("; ") + (rows.length > 3 ? ` (and ${rows.length - 3} more)` : "");
  const msg = `Big refunds in the last 7 days: ${text}. Look at the Activity log and the refund reason (Reports > Discounts, cancels, refunds) to be sure each one was real.`;
  return rows.some((r) => Number(r.amount) >= 10000) ? bad("bigrefund", "Big refund", msg) : warn("bigrefund", "Big refund", msg);
}

// Step 180: single orders with a BIG discount in the last 7 days (today included; cancelled orders not counted): a discount of Rs 500 or more that is
// 30% or more of the order's total before discount. Problem when the discount is Rs 1,000 or more AND 50% or more. Shows the biggest 3 (by rupees) with
// order number, who took it and the day. Returns null when there is none. Reads only.
// `get` (rows of {order_no, staff, date, subtotal, discount}) can be replaced for testing.
function bigDiscountRows(today) {
  const since = new Date((dayNum(today) - 6) * 864e5).toISOString().slice(0, 10);
  return db.prepare("SELECT order_no, created_by staff, order_date date, subtotal, discount FROM orders WHERE order_date >= ? AND order_date <= ? AND status != 'cancelled' AND discount >= 500 AND discount >= subtotal * 0.3 ORDER BY discount DESC").all(since, today);
}
function bigOrderDiscounts(today, get = bigDiscountRows) {
  if (!Number.isFinite(dayNum(today))) return null;
  let rows = []; try { rows = get(today) || []; } catch { return null; }
  const pct = (r) => (Number(r.subtotal) > 0 ? (Number(r.discount) / Number(r.subtotal)) * 100 : 100);
  rows = rows.filter((r) => Number(r.discount) >= 500 && pct(r) >= 30).sort((a, b) => Number(b.discount) - Number(a.discount));
  if (!rows.length) return null;
  const rs = (n) => "Rs " + Math.round(Number(n) || 0).toLocaleString("en-US");
  const when = (d) => (Number.isFinite(dayNum(d)) ? ", " + dayText(d) : "");
  const text = rows.slice(0, 3).map((r) => `#${r.order_no ?? "?"} ${rs(r.discount)} off ${rs(r.subtotal)} (${Math.round(pct(r))}%) by ${r.staff || "unknown"}${when(r.date)}`).join("; ") + (rows.length > 3 ? ` (and ${rows.length - 3} more)` : "");
  const msg = `Big discounts on single orders in the last 7 days: ${text}. Look at the Activity log and the discount reason to be sure each one was agreed.`;
  return rows.some((r) => Number(r.discount) >= 1000 && pct(r) >= 50) ? bad("bigdiscount", "Big discount on one order", msg) : warn("bigdiscount", "Big discount on one order", msg);
}

// Step 181: days in the last 7 (EARLIER than today) when the cash drawer day was opened but not a single order (cancelled ones not counted) was recorded.
// Either the shop was shut and the day should have been closed with nothing in it, or orders went missing / the PC clock was wrong. Check only, never Problem.
// Returns null when there is no such day. Reads only.
// `get` (rows of {date}) can be replaced for testing.
function emptyDayRows(today) {
  const since = new Date((dayNum(today) - 6) * 864e5).toISOString().slice(0, 10);
  return db.prepare("SELECT date FROM cash_days WHERE date >= ? AND date < ? AND NOT EXISTS (SELECT 1 FROM orders WHERE order_date = cash_days.date AND status != 'cancelled') ORDER BY date DESC").all(since, today);
}
function emptyDays(today, get = emptyDayRows) {
  if (!Number.isFinite(dayNum(today))) return null;
  let rows = []; try { rows = get(today) || []; } catch { return null; }
  const days = [...new Set(rows.map((r) => r && r.date).filter((d) => Number.isFinite(dayNum(d)) && dayNum(d) < dayNum(today) && dayNum(d) >= dayNum(today) - 6))].sort().reverse();
  if (!days.length) return null;
  const text = days.slice(0, 3).map(dayText).join(", ") + (days.length > 3 ? ` (and ${days.length - 3} more)` : "");
  return warn("emptydays", "Day opened, no orders", `The cash drawer was opened but no order was recorded on: ${text}. If the shop was shut, fine. If it was open, check the PC date/time and the orders list for those days.`);
}

// Step 182: YESTERDAY's sales (orders not cancelled, total before discount minus discount) compared with the usual: the average of the earlier days
// (the 7 days before yesterday) that had any sales. Shows a Check when yesterday was under half of that average. Needs at least 3 earlier days with sales
// and an average of Rs 3,000 or more, and yesterday must have at least one order (a day with no orders at all is Step 181's job). Check only, never Problem. Reads only.
// `get` (rows of {date, sales}, for the 8 days up to yesterday) can be replaced for testing.
function dailySalesRows(today) {
  const since = new Date((dayNum(today) - 8) * 864e5).toISOString().slice(0, 10), until = new Date((dayNum(today) - 1) * 864e5).toISOString().slice(0, 10);
  return db.prepare("SELECT order_date date, SUM(COALESCE(subtotal, 0) - COALESCE(discount, 0)) sales FROM orders WHERE order_date >= ? AND order_date <= ? AND status != 'cancelled' GROUP BY order_date").all(since, until);
}
function salesDrop(today, get = dailySalesRows) {
  if (!Number.isFinite(dayNum(today))) return null;
  let rows = []; try { rows = get(today) || []; } catch { return null; }
  const yd = dayNum(today) - 1, by = new Map();
  for (const r of rows) { const n = r && dayNum(r.date); if (Number.isFinite(n) && n >= yd - 7 && n <= yd && !by.has(n)) by.set(n, Number(r.sales) || 0); }
  if (!by.has(yd)) return null;
  const earlier = [...by].filter(([n, v]) => n < yd && v > 0).map(([, v]) => v);
  if (earlier.length < 3) return null;
  const avg = earlier.reduce((a, b) => a + b, 0) / earlier.length, y = by.get(yd);
  if (avg < 3000 || y >= avg * 0.5) return null;
  const rs = (n) => "Rs " + Math.round(Number(n) || 0).toLocaleString("en-US");
  const ymd = new Date(yd * 864e5).toISOString().slice(0, 10);
  return warn("salesdrop", "Sales dropped", `Yesterday (${dayText(ymd)}) sales were ${rs(y)}, about ${Math.round((y / avg) * 100)}% of the usual ${rs(avg)} (average of ${earlier.length} earlier days). If it was a slow day, fine; otherwise look at the orders and the Cash drawer for that day.`);
}

// Step 183: orders (not cancelled) in the last 7 days (today included) with NO staff name on them (orders.created_by empty). The staff lines above (refunds,
// discounts, cancels, free orders ...) group by that name, so such orders are invisible to them. Shows a Check when there is at least one. Check only, never Problem.
// Returns null when there is none. Reads only.
// `get` (a row or rows of {n, amount}) can be replaced for testing.
function noNameRows(today) {
  const since = new Date((dayNum(today) - 6) * 864e5).toISOString().slice(0, 10);
  return db.prepare("SELECT COUNT(*) n, SUM(subtotal) amount FROM orders WHERE order_date >= ? AND order_date <= ? AND status != 'cancelled' AND (created_by IS NULL OR TRIM(created_by) = '')").all(since, today);
}
function ordersWithoutName(today, get = noNameRows) {
  if (!Number.isFinite(dayNum(today))) return null;
  let rows = []; try { rows = get(today) || []; } catch { return null; }
  if (!Array.isArray(rows)) rows = [rows];
  const n = rows.reduce((a, r) => a + (Number(r && r.n) || 0), 0), amount = rows.reduce((a, r) => a + (Number(r && r.amount) || 0), 0);
  if (n < 1) return null;
  const rs = (x) => "Rs " + Math.round(Number(x) || 0).toLocaleString("en-US");
  return warn("noname", "Orders without a name", `${n} order${n === 1 ? "" : "s"} (${rs(amount)}) in the last 7 days have no staff name on them, so the staff checks cannot see who took them. Ask everyone to log in with their own PIN before taking orders.`);
}

// Step 184: single big cash put IN to the drawer in the last 7 days (today included) under the vague category "Other" (or no category): any one cash-in of
// Rs 5,000 or more (Problem from Rs 20,000). Money appearing in the drawer with no clear source can cover a shortage. Shows the biggest 3 with who did it,
// the category and the day. Returns null when there is none. Reads only.
// `get` (rows of {staff, date, category, amount}) can be replaced for testing.
function bigInRows(today) {
  const since = new Date((dayNum(today) - 6) * 864e5).toISOString().slice(0, 10);
  return db.prepare("SELECT staff, date, category, ABS(amount) amount FROM cash_moves WHERE date >= ? AND date <= ? AND LOWER(kind) LIKE '%in%' AND LOWER(kind) NOT LIKE '%out%' AND (category IS NULL OR TRIM(category) = '' OR LOWER(category) = 'other') AND ABS(amount) >= 5000 ORDER BY ABS(amount) DESC").all(since, today);
}
function bigCashIn(today, get = bigInRows) {
  if (!Number.isFinite(dayNum(today))) return null;
  let rows = []; try { rows = get(today) || []; } catch { return null; }
  rows = rows.filter((r) => Number(r.amount) >= 5000).sort((a, b) => Number(b.amount) - Number(a.amount));
  if (!rows.length) return null;
  const rs = (n) => "Rs " + Math.round(Number(n) || 0).toLocaleString("en-US");
  const when = (d) => (Number.isFinite(dayNum(d)) ? ", " + dayText(d) : "");
  const text = rows.slice(0, 3).map((r) => `${rs(r.amount)} by ${r.staff || "unknown"} (${String(r.category || "").trim() || "no category"}${when(r.date)})`).join("; ") + (rows.length > 3 ? ` (and ${rows.length - 3} more)` : "");
  const msg = `Big cash put into the drawer as "Other" in the last 7 days: ${text}. Ask where the money came from and write a clear reason on the Cash drawer page.`;
  return rows.some((r) => Number(r.amount) >= 20000) ? bad("bigin", "Big cash in", msg) : warn("bigin", "Big cash in", msg);
}

// Step 185: how many ACTIVE logins have the manager role. A manager PIN can refund, change prices, see all reports and reset other PINs, so the fewer the better.
// Shows a Check when there are 3 or more (Problem from 5). Returns null with 1 or 2 managers. Reads only.
// `get` (a number, or a row / rows of {n}) can be replaced for testing.
function managerCount() {
  return db.prepare("SELECT COUNT(*) n FROM staff WHERE active = 1 AND role = 'manager'").get();
}
function manyManagers(get = managerCount) {
  let v; try { v = get(); } catch { return null; }
  if (Array.isArray(v)) v = v[0];
  const n = Math.floor(Number(v && typeof v === "object" ? v.n : v));
  if (!Number.isFinite(n) || n < 3) return null;
  const msg = `${n} logins have the manager role. A manager PIN can refund, change prices, see every report and reset other PINs. Keep it to the owner and one trusted person, and give everyone else the cashier / waiter role (Staff page).`;
  return n >= 5 ? bad("managers", "Many managers", msg) : warn("managers", "Many managers", msg);
}

// Step 186: the kitchen screen needs somebody to log in as "kitchen" (or a manager). Shows a Check when the shop already has a cashier login and
// orders in the last 7 days but NO active login with the kitchen role. Not shown on a fresh set-up (no cashier yet / no orders). Check only. Reads only.
// `get` (an object {roles: {manager: n, cashier: n, ...}, orders: n}) can be replaced for testing.
function kitchenLoginInfo(today) {
  const since = new Date((dayNum(today) - 6) * 864e5).toISOString().slice(0, 10);
  const roles = Object.fromEntries(db.prepare("SELECT role, COUNT(*) n FROM staff WHERE active = 1 GROUP BY role").all().map((r) => [r.role, r.n]));
  const orders = db.prepare("SELECT COUNT(*) n FROM orders WHERE order_date >= ? AND order_date <= ? AND status != 'cancelled'").get(since, today);
  return { roles, orders: Number(orders && orders.n) || 0 };
}
function noKitchenLogin(today, get = kitchenLoginInfo) {
  if (!Number.isFinite(dayNum(today))) return null;
  let info; try { info = get(today); } catch { return null; }
  const roles = (info && info.roles) || {}, orders = Number(info && info.orders) || 0;
  if (!(Number(roles.cashier) > 0) || orders < 1 || Number(roles.kitchen) > 0) return null;
  return warn("nokitchen", "No kitchen login", `${orders} order${orders === 1 ? "" : "s"} in the last 7 days but no active login with the kitchen role. If the kitchen screen is used under a manager or cashier login, fine; otherwise add a kitchen login (Staff page) so the kitchen screen has its own PIN.`);
}

// Step 187: the same order number used twice on the same day, in the last 7 days (today included; cancelled orders count too, as they keep their number).
// Two orders with one number mix up kitchen slips, bills and reports, and usually point to a clock or database problem. Shows a Problem when there is any.
// Returns null when every number is unique. Reads only.
// `get` (rows of {date, order_no, n}) can be replaced for testing.
function duplicateOrderRows(today) {
  const since = new Date((dayNum(today) - 6) * 864e5).toISOString().slice(0, 10);
  return db.prepare("SELECT order_date date, order_no, COUNT(*) n FROM orders WHERE order_date >= ? AND order_date <= ? AND order_no IS NOT NULL GROUP BY order_date, order_no HAVING COUNT(*) > 1 ORDER BY order_date DESC, order_no").all(since, today);
}
function duplicateOrderNumbers(today, get = duplicateOrderRows) {
  if (!Number.isFinite(dayNum(today))) return null;
  let rows = []; try { rows = get(today) || []; } catch { return null; }
  rows = rows.filter((r) => r && Number(r.n) > 1);
  if (!rows.length) return null;
  const when = (d) => (Number.isFinite(dayNum(d)) ? ", " + dayText(d) : "");
  const text = rows.slice(0, 4).map((r) => `#${r.order_no} used ${r.n} times${when(r.date)}`).join("; ") + (rows.length > 4 ? ` (and ${rows.length - 4} more)` : "");
  return bad("dupnumbers", "Duplicate order numbers", `${text}. Two orders share a number, so slips, bills and reports can be mixed up. Check the PC date/time, look at those orders in the cashier's list, and take a backup (Backup now).`);
}

// Step 188: single VERY BIG orders in the last 7 days (today included; cancelled orders not counted): any one order whose total before discount is
// Rs 20,000 or more. It may be a real party / catering order, or a typing mistake (an extra zero in a quantity or price). Shows the biggest 3 with order
// number, amount, who took it and the day. Check only, never Problem. Returns null when there is none. Reads only.
// `get` (rows of {order_no, staff, date, subtotal}) can be replaced for testing.
function bigOrderRows(today) {
  const since = new Date((dayNum(today) - 6) * 864e5).toISOString().slice(0, 10);
  return db.prepare("SELECT order_no, created_by staff, order_date date, subtotal FROM orders WHERE order_date >= ? AND order_date <= ? AND status != 'cancelled' AND subtotal >= 20000 ORDER BY subtotal DESC").all(since, today);
}
function veryBigOrders(today, get = bigOrderRows) {
  if (!Number.isFinite(dayNum(today))) return null;
  let rows = []; try { rows = get(today) || []; } catch { return null; }
  rows = rows.filter((r) => r && Number(r.subtotal) >= 20000).sort((a, b) => Number(b.subtotal) - Number(a.subtotal));
  if (!rows.length) return null;
  const rs = (n) => "Rs " + Math.round(Number(n) || 0).toLocaleString("en-US");
  const when = (d) => (Number.isFinite(dayNum(d)) ? ", " + dayText(d) : "");
  const text = rows.slice(0, 3).map((r) => `#${r.order_no ?? "?"} ${rs(r.subtotal)} by ${r.staff || "unknown"}${when(r.date)}`).join("; ") + (rows.length > 3 ? ` (and ${rows.length - 3} more)` : "");
  return warn("bigorders", "Very big order", `Orders of Rs 20,000 or more in the last 7 days: ${text}. If they were real party / catering orders, fine. If not, look for a typing mistake (an extra zero in a quantity or a price).`);
}

// Step 189: the SHARE of cancelled orders over the whole shop in the last 7 days (today included). The per-person line (Step 175) misses cancels spread over
// many people. Shows the line when there are at least 20 orders in total and 20% or more of them were cancelled (Problem from 35%). Returns null otherwise. Reads only.
// `get` (a row or rows of {total, cancelled}) can be replaced for testing.
function cancelShareRows(today) {
  const since = new Date((dayNum(today) - 6) * 864e5).toISOString().slice(0, 10);
  return db.prepare("SELECT COUNT(*) total, SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END) cancelled FROM orders WHERE order_date >= ? AND order_date <= ?").all(since, today);
}
function cancelRate(today, get = cancelShareRows) {
  if (!Number.isFinite(dayNum(today))) return null;
  let rows = []; try { rows = get(today) || []; } catch { return null; }
  if (!Array.isArray(rows)) rows = [rows];
  const total = rows.reduce((a, r) => a + (Number(r && r.total) || 0), 0), cancelled = rows.reduce((a, r) => a + (Number(r && r.cancelled) || 0), 0);
  if (total < 20 || cancelled > total) return null;
  const pct = (cancelled / total) * 100;
  if (pct < 20) return null;
  const msg = `${cancelled} of ${total} orders (${Math.round(pct)}%) in the last 7 days were cancelled. A few cancels are normal; this many is worth a look. Check Reports > Discounts, cancels, refunds and the Activity log for the reasons.`;
  return pct >= 35 ? bad("cancelrate", "Cancel rate", msg) : warn("cancelrate", "Cancel rate", msg);
}

// Step 190: the SHARE of discounts over the whole shop in the last 7 days (today included; cancelled orders not counted): all discounts given divided by what the orders
// came to before discount. The per-person and per-order lines (Steps 173, 180) miss small discounts that add up across many people and orders.
// Shows the line when the orders came to at least Rs 20,000 and discounts are 8% or more of that (Problem from 15%). Returns null otherwise. Reads only.
// `get` (a row or rows of {sales, discount}) can be replaced for testing.
function discountShareRows(today) {
  const since = new Date((dayNum(today) - 6) * 864e5).toISOString().slice(0, 10);
  return db.prepare("SELECT SUM(COALESCE(subtotal, 0)) sales, SUM(COALESCE(discount, 0)) discount FROM orders WHERE order_date >= ? AND order_date <= ? AND status != 'cancelled'").all(since, today);
}
function discountShare(today, get = discountShareRows) {
  if (!Number.isFinite(dayNum(today))) return null;
  let rows = []; try { rows = get(today) || []; } catch { return null; }
  if (!Array.isArray(rows)) rows = [rows];
  const sales = rows.reduce((a, r) => a + (Number(r && r.sales) || 0), 0), discount = rows.reduce((a, r) => a + (Number(r && r.discount) || 0), 0);
  if (sales < 20000 || discount <= 0 || discount > sales) return null;
  const pct = (discount / sales) * 100;
  if (pct < 8) return null;
  const rs = (n) => "Rs " + Math.round(Number(n) || 0).toLocaleString("en-US");
  const msg = `Discounts in the last 7 days came to ${rs(discount)} on ${rs(sales)} of orders (${Math.round(pct)}%). Some discount is normal; this much is worth a look. Check Reports > Discounts, cancels, refunds to see who gave them and why.`;
  return pct >= 15 ? bad("discountshare", "Discount share", msg) : warn("discountshare", "Discount share", msg);
}

// Step 191: the SHARE of refunds over the whole shop in the last 7 days (today included): all refunds given divided by the shop's sales (orders not cancelled, total before
// discount minus discount). The per-person and single-refund lines (Steps 172, 179) miss small refunds spread over many people and orders.
// Shows the line when sales were at least Rs 20,000 and refunds are 3% or more of that (Problem from 6%). Returns null otherwise. Reads only.
// `get` (a row or rows of {sales, refunds}) can be replaced for testing.
function refundShareRows(today) {
  const since = new Date((dayNum(today) - 6) * 864e5).toISOString().slice(0, 10);
  const sales = db.prepare("SELECT SUM(COALESCE(subtotal, 0) - COALESCE(discount, 0)) sales FROM orders WHERE order_date >= ? AND order_date <= ? AND status != 'cancelled'").get(since, today);
  const ref = db.prepare("SELECT SUM(ABS(COALESCE(amount, 0))) refunds FROM refunds WHERE date >= ? AND date <= ?").get(since, today);
  return [{ sales: sales && sales.sales, refunds: ref && ref.refunds }];
}
function refundShare(today, get = refundShareRows) {
  if (!Number.isFinite(dayNum(today))) return null;
  let rows = []; try { rows = get(today) || []; } catch { return null; }
  if (!Array.isArray(rows)) rows = [rows];
  const sales = rows.reduce((a, r) => a + (Number(r && r.sales) || 0), 0), refunds = rows.reduce((a, r) => a + (Number(r && r.refunds) || 0), 0);
  if (sales < 20000 || refunds <= 0 || refunds > sales) return null;
  const pct = (refunds / sales) * 100;
  if (pct < 3) return null;
  const rs = (n) => "Rs " + Math.round(Number(n) || 0).toLocaleString("en-US");
  const msg = `Refunds in the last 7 days came to ${rs(refunds)} on ${rs(sales)} of sales (${Math.round(pct)}%). A few refunds are normal; this much is worth a look. Check the Activity log and Reports > Discounts, cancels, refunds to see who did them and why.`;
  return pct >= 6 ? bad("refundshare", "Refund share", msg) : warn("refundshare", "Refund share", msg);
}

// Step 192: the SHARE of free orders over the whole shop in the last 7 days (today included): orders that came to nothing to pay (total after discount zero or less,
// not cancelled) out of all orders not cancelled. The per-person line (Step 176) misses free orders spread over many people.
// Shows the line when there are at least 20 such orders in total and 10% or more of them were free (Problem from 20%). Returns null otherwise. Reads only.
// `get` (a row or rows of {total, free}) can be replaced for testing.
function freeShareRows(today) {
  const since = new Date((dayNum(today) - 6) * 864e5).toISOString().slice(0, 10);
  return db.prepare("SELECT COUNT(*) total, SUM(CASE WHEN (COALESCE(subtotal, 0) - COALESCE(discount, 0)) <= 0 THEN 1 ELSE 0 END) free FROM orders WHERE order_date >= ? AND order_date <= ? AND status != 'cancelled'").all(since, today);
}
function freeShare(today, get = freeShareRows) {
  if (!Number.isFinite(dayNum(today))) return null;
  let rows = []; try { rows = get(today) || []; } catch { return null; }
  if (!Array.isArray(rows)) rows = [rows];
  const total = rows.reduce((a, r) => a + (Number(r && r.total) || 0), 0), free = rows.reduce((a, r) => a + (Number(r && r.free) || 0), 0);
  if (total < 20 || free <= 0 || free > total) return null;
  const pct = (free / total) * 100;
  if (pct < 10) return null;
  const msg = `${free} of ${total} orders (${Math.round(pct)}%) in the last 7 days had nothing to pay. A few staff meals or remakes are normal; this many is worth a look. Check Reports > Discounts, cancels, refunds and the Activity log to see who gave them and why.`;
  return pct >= 20 ? bad("freeshare", "Free order share", msg) : warn("freeshare", "Free order share", msg);
}

// Step 193: the SHARE of vague cash-outs over the whole shop in the last 7 days (today included): all cash taken OUT of the drawer under the category "Other"
// (or no category) divided by the shop's sales (orders not cancelled, total before discount minus discount). The per-person line (Step 174) misses small cash-outs
// spread over many people. Shows the line when sales were at least Rs 20,000 and those cash-outs are 3% or more of that (Problem from 6%). Returns null otherwise. Reads only.
// `get` (a row or rows of {sales, out}) can be replaced for testing.
function otherOutShareRows(today) {
  const since = new Date((dayNum(today) - 6) * 864e5).toISOString().slice(0, 10);
  const sales = db.prepare("SELECT SUM(COALESCE(subtotal, 0) - COALESCE(discount, 0)) sales FROM orders WHERE order_date >= ? AND order_date <= ? AND status != 'cancelled'").get(since, today);
  const o = db.prepare("SELECT SUM(ABS(COALESCE(amount, 0))) out FROM cash_moves WHERE date >= ? AND date <= ? AND LOWER(kind) LIKE '%out%' AND (category IS NULL OR TRIM(category) = '' OR LOWER(category) = 'other')").get(since, today);
  return [{ sales: sales && sales.sales, out: o && o.out }];
}
function otherOutShare(today, get = otherOutShareRows) {
  if (!Number.isFinite(dayNum(today))) return null;
  let rows = []; try { rows = get(today) || []; } catch { return null; }
  if (!Array.isArray(rows)) rows = [rows];
  const sales = rows.reduce((a, r) => a + (Number(r && r.sales) || 0), 0), out = rows.reduce((a, r) => a + (Number(r && r.out) || 0), 0);
  if (sales < 20000 || out <= 0 || out > sales) return null;
  const pct = (out / sales) * 100;
  if (pct < 3) return null;
  const rs = (n) => "Rs " + Math.round(Number(n) || 0).toLocaleString("en-US");
  const msg = `Cash taken out as "Other" in the last 7 days came to ${rs(out)} on ${rs(sales)} of sales (${Math.round(pct)}%). Some small cash-outs are normal; this much with no clear category is worth a look. Check the reasons on the Cash drawer page and Reports > Expenses by category, and ask for a proper category / receipt.`;
  return pct >= 6 ? bad("otheroutshare", "Other cash out share", msg) : warn("otheroutshare", "Other cash out share", msg);
}

// Step 194: the SHARE of vague cash-ins over the whole shop in the last 7 days (today included): all cash put IN to the drawer under the category "Other"
// (or no category) divided by the shop's sales (orders not cancelled, total before discount minus discount). The per-person line (Step 184 only looks at single big ones) misses small cash-ins
// spread over many people. Shows the line when sales were at least Rs 20,000 and those cash-ins are 3% or more of that (Problem from 6%). Returns null otherwise. Reads only.
// `get` (a row or rows of {sales, out}) can be replaced for testing.
function otherInShareRows(today) {
  const since = new Date((dayNum(today) - 6) * 864e5).toISOString().slice(0, 10);
  const sales = db.prepare("SELECT SUM(COALESCE(subtotal, 0) - COALESCE(discount, 0)) sales FROM orders WHERE order_date >= ? AND order_date <= ? AND status != 'cancelled'").get(since, today);
  const o = db.prepare("SELECT SUM(ABS(COALESCE(amount, 0))) out FROM cash_moves WHERE date >= ? AND date <= ? AND LOWER(kind) LIKE '%in%' AND LOWER(kind) NOT LIKE '%out%' AND (category IS NULL OR TRIM(category) = '' OR LOWER(category) = 'other')").get(since, today);
  return [{ sales: sales && sales.sales, out: o && o.out }];
}
function otherInShare(today, get = otherInShareRows) {
  if (!Number.isFinite(dayNum(today))) return null;
  let rows = []; try { rows = get(today) || []; } catch { return null; }
  if (!Array.isArray(rows)) rows = [rows];
  const sales = rows.reduce((a, r) => a + (Number(r && r.sales) || 0), 0), out = rows.reduce((a, r) => a + (Number(r && r.out) || 0), 0);
  if (sales < 20000 || out <= 0 || out > sales) return null;
  const pct = (out / sales) * 100;
  if (pct < 3) return null;
  const rs = (n) => "Rs " + Math.round(Number(n) || 0).toLocaleString("en-US");
  const msg = `Cash put into the drawer as "Other" in the last 7 days came to ${rs(out)} on ${rs(sales)} of sales (${Math.round(pct)}%). Some small cash-ins are normal; this much with no clear category is worth a look. Ask where the money came from and write a clear reason on the Cash drawer page: extra money with no source can cover a shortage.`;
  return pct >= 6 ? bad("otherinshare", "Other cash in share", msg) : warn("otherinshare", "Other cash in share", msg);
}

// Step 195: the TOTAL cash SHORTAGE of the last 14 days (before today) compared with the shop's sales of those days. Step 171 looks at one day at a time and only from Rs 100,
// so many small shortages (Rs 50-90 a day) pass unnoticed. Adds up only the closed days where the counted cash was BELOW what the system expected (overs are not taken off).
// Shows the line when sales were at least Rs 20,000 and the shortages are 1% or more of that (Problem from 3%). Returns null otherwise. Reads only.
// `get` (a row or rows of {sales, short, days}) can be replaced for testing.
function cashShortRows(today) {
  const since = new Date((dayNum(today) - 14) * 864e5).toISOString().slice(0, 10);
  const sales = db.prepare("SELECT SUM(COALESCE(subtotal, 0) - COALESCE(discount, 0)) sales FROM orders WHERE order_date >= ? AND order_date < ? AND status != 'cancelled'").get(since, today);
  const sh = db.prepare("SELECT SUM(expected_cash - counted_cash) short, COUNT(*) days FROM cash_days WHERE date >= ? AND date < ? AND closed AND counted_cash IS NOT NULL AND expected_cash IS NOT NULL AND counted_cash < expected_cash").get(since, today);
  return [{ sales: sales && sales.sales, short: sh && sh.short, days: sh && sh.days }];
}
function cashShortShare(today, get = cashShortRows) {
  if (!Number.isFinite(dayNum(today))) return null;
  let rows = []; try { rows = get(today) || []; } catch { return null; }
  if (!Array.isArray(rows)) rows = [rows];
  const sales = rows.reduce((a, r) => a + (Number(r && r.sales) || 0), 0), short = rows.reduce((a, r) => a + (Number(r && r.short) || 0), 0), days = rows.reduce((a, r) => a + (Number(r && r.days) || 0), 0);
  if (sales < 20000 || short <= 0 || short > sales) return null;
  const pct = (short / sales) * 100;
  if (pct < 1) return null;
  const rs = (n) => "Rs " + Math.round(Number(n) || 0).toLocaleString("en-US");
  const msg = `The cash drawer was short by ${rs(short)} in total over the last 14 days${days ? ` (${days} day${days === 1 ? "" : "s"})` : ""}, ${pct < 10 ? pct.toFixed(1) : Math.round(pct)}% of ${rs(sales)} of sales. Even if each day is small, it adds up. Look at the Cash drawer page for those days (cash out without a reason, a refund, rider cash) and ask who handled the cash.`;
  return pct >= 3 ? bad("cashshort", "Cash shortage total", msg) : warn("cashshort", "Cash shortage total", msg);
}

// Step 196: the SHARE of delivery orders that were cancelled AFTER the rider had taken them, over all delivery orders that went out with a rider, in the last 7 days
// (today included). The per-person line (Step 177) misses this when it is spread over many people. Shows the line when at least 10 delivery orders went out and
// 10% or more of them were cancelled afterwards (Problem from 20%). Returns null otherwise. Reads only.
// `get` (a row or rows of {total, cancelled}) can be replaced for testing.
function lateCancelShareRows(today) {
  const since = new Date((dayNum(today) - 6) * 864e5).toISOString().slice(0, 10);
  return db.prepare("SELECT COUNT(*) total, SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END) cancelled FROM orders WHERE order_date >= ? AND order_date <= ? AND (delivery_status = 'out' OR out_at IS NOT NULL)").all(since, today);
}
function lateCancelShare(today, get = lateCancelShareRows) {
  if (!Number.isFinite(dayNum(today))) return null;
  let rows = []; try { rows = get(today) || []; } catch { return null; }
  if (!Array.isArray(rows)) rows = [rows];
  const total = rows.reduce((a, r) => a + (Number(r && r.total) || 0), 0), cancelled = rows.reduce((a, r) => a + (Number(r && r.cancelled) || 0), 0);
  if (total < 10 || cancelled <= 0 || cancelled > total) return null;
  const pct = (cancelled / total) * 100;
  if (pct < 10) return null;
  const msg = `${cancelled} of ${total} delivery orders (${Math.round(pct)}%) that went out with a rider in the last 7 days were cancelled afterwards. Food and cash have already left the shop, so this is worth a look. Ask what happened to the food and the cash, and check the Activity log and the Riders page.`;
  return pct >= 20 ? bad("latecancelshare", "Cancelled after going out (share)", msg) : warn("latecancelshare", "Cancelled after going out (share)", msg);
}

// Step 197: YESTERDAY's sales far ABOVE the usual (the mirror of Step 182): more than 2.5 times the average of the 7 days before yesterday that had sales.
// A real rush is fine, but it can also be a typing mistake (an extra zero), orders entered twice, or a wrong PC date putting two days into one. Needs at least 3 earlier
// days with sales and an average of Rs 3,000 or more. Check only, never Problem. Returns null otherwise. Reads only. Uses the same rows as Step 182 (`get` can be replaced for testing).
function salesJump(today, get = dailySalesRows) {
  if (!Number.isFinite(dayNum(today))) return null;
  let rows = []; try { rows = get(today) || []; } catch { return null; }
  const yd = dayNum(today) - 1, by = new Map();
  for (const r of rows) { const n = r && dayNum(r.date); if (Number.isFinite(n) && n >= yd - 7 && n <= yd && !by.has(n)) by.set(n, Number(r.sales) || 0); }
  if (!by.has(yd)) return null;
  const earlier = [...by].filter(([n, v]) => n < yd && v > 0).map(([, v]) => v);
  if (earlier.length < 3) return null;
  const avg = earlier.reduce((a, b) => a + b, 0) / earlier.length, y = by.get(yd);
  if (avg < 3000 || y <= avg * 2.5) return null;
  const rs = (n) => "Rs " + Math.round(Number(n) || 0).toLocaleString("en-US");
  const ymd = new Date(yd * 864e5).toISOString().slice(0, 10);
  return warn("salesjump", "Sales jumped", `Yesterday (${dayText(ymd)}) sales were ${rs(y)}, about ${Math.round((y / avg) * 100)}% of the usual ${rs(avg)} (average of ${earlier.length} earlier days). If it was a real rush or a big party order, fine; otherwise look for a typing mistake (an extra zero), an order entered twice, or a wrong PC date.`);
}

// Step 198: the SHARE of ORDERS that got any discount, over the whole shop in the last 7 days (today included; cancelled orders not counted). Step 190 looks at the rupees;
// this looks at how often: a discount on almost every order is a habit (or a "free" way to take money), even when each one is small.
// Shows the line when there are at least 20 orders and 40% or more had a discount (Problem from 60%). Returns null otherwise. Reads only.
// `get` (a row or rows of {total, discounted}) can be replaced for testing.
function discountedOrderRows(today) {
  const since = new Date((dayNum(today) - 6) * 864e5).toISOString().slice(0, 10);
  return db.prepare("SELECT COUNT(*) total, SUM(CASE WHEN COALESCE(discount, 0) > 0 THEN 1 ELSE 0 END) discounted FROM orders WHERE order_date >= ? AND order_date <= ? AND status != 'cancelled'").all(since, today);
}
function discountedOrders(today, get = discountedOrderRows) {
  if (!Number.isFinite(dayNum(today))) return null;
  let rows = []; try { rows = get(today) || []; } catch { return null; }
  if (!Array.isArray(rows)) rows = [rows];
  const total = rows.reduce((a, r) => a + (Number(r && r.total) || 0), 0), n = rows.reduce((a, r) => a + (Number(r && r.discounted) || 0), 0);
  if (total < 20 || n <= 0 || n > total) return null;
  const pct = (n / total) * 100;
  if (pct < 40) return null;
  const msg = `${n} of ${total} orders (${Math.round(pct)}%) in the last 7 days had a discount. If you run an offer, fine; otherwise discounts have become a habit. Check Reports > Discounts, cancels, refunds to see who gives them and why.`;
  return pct >= 60 ? bad("discountedorders", "Discounted orders", msg) : warn("discountedorders", "Discounted orders", msg);
}

// Step 199: the Shop check now has many lines, so the ones that need action come first: Problem (red), then Check (yellow), then OK (green).
// Inside each group the order stays as it was (stable). Returns a new list; unknown statuses go last. `list` can be anything (not a list gives []).
const STATUS_RANK = { bad: 0, warn: 1, ok: 2 };
// Step 206: lines the manager has switched off. The file check-mute.json (next to this program) holds {"muted": ["oddhours", "alloutshare"]} with the ids of the lines to hide
// (the ids of all lines are listed in the plan document, Step 206). The basic safety lines can NOT be hidden: clock, clockdata, db, backup,
// usb, cloud, printers, staff, drawer, waiting, dupnumbers. A missing / broken file hides nothing. Reads only. `file` can be replaced for testing.
const NEVER_MUTE = new Set(["license", "clock", "clockdata", "db", "backup", "usb", "cloud", "printers", "staff", "drawer", "waiting", "dupnumbers"]);
function loadMuted(file = path.join(__dirname, "check-mute.json")) {
  let j; try { j = JSON.parse(fs.readFileSync(file, "utf8")); } catch { return []; }
  const list = Array.isArray(j) ? j : j && Array.isArray(j.muted) ? j.muted : [];
  return [...new Set(list.map((x) => String(x || "").trim().toLowerCase()).filter((x) => x && !NEVER_MUTE.has(x)))];
}
// Returns { checks, muted }: the lines left, and the ids that really hid something. The original list is not changed.
function applyMute(list, muted) {
  const set = new Set(muted || []), hidden = new Set(), keep = [];
  for (const c of Array.isArray(list) ? list : []) {
    if (c && set.has(String(c.id).toLowerCase()) && !NEVER_MUTE.has(String(c.id).toLowerCase())) hidden.add(String(c.id).toLowerCase());
    else keep.push(c);
  }
  return { checks: keep, muted: [...hidden] };
}

function sortChecks(list) {
  if (!Array.isArray(list)) return [];
  const rank = (c) => (c && Object.prototype.hasOwnProperty.call(STATUS_RANK, c.status) ? STATUS_RANK[c.status] : 3);
  return list.map((c, i) => ({ c, i })).sort((a, b) => rank(a.c) - rank(b.c) || a.i - b.i).map((x) => x.c);
}

// Step 200: the SHARE of ALL cash-outs (any category: ingredients, gas, salaries, rider fuel ...) over the whole shop in the last 7 days (today included): all cash taken OUT of the drawer divided by the shop's sales (orders not cancelled, total before discount minus discount). Steps 174 and 193 only look at the vague "Other" category; this shows how much of the day's takings leave the drawer in total. Shows the line when sales were at least Rs 20,000 and those cash-outs are 50% or more of that (Problem from 80%). Returns null otherwise. Reads only.
// `get` (a row or rows of {sales, out}) can be replaced for testing.
function allOutShareRows(today) {
  const since = new Date((dayNum(today) - 6) * 864e5).toISOString().slice(0, 10);
  const sales = db.prepare("SELECT SUM(COALESCE(subtotal, 0) - COALESCE(discount, 0)) sales FROM orders WHERE order_date >= ? AND order_date <= ? AND status != 'cancelled'").get(since, today);
  const o = db.prepare("SELECT SUM(ABS(COALESCE(amount, 0))) out FROM cash_moves WHERE date >= ? AND date <= ? AND LOWER(kind) LIKE '%out%'").get(since, today);
  return [{ sales: sales && sales.sales, out: o && o.out }];
}
function allOutShare(today, get = allOutShareRows) {
  if (!Number.isFinite(dayNum(today))) return null;
  let rows = []; try { rows = get(today) || []; } catch { return null; }
  if (!Array.isArray(rows)) rows = [rows];
  const sales = rows.reduce((a, r) => a + (Number(r && r.sales) || 0), 0), out = rows.reduce((a, r) => a + (Number(r && r.out) || 0), 0);
  if (sales < 20000 || out <= 0 || out > sales) return null;
  const pct = (out / sales) * 100;
  if (pct < 50) return null;
  const rs = (n) => "Rs " + Math.round(Number(n) || 0).toLocaleString("en-US");
  const msg = `Cash taken out of the drawer in the last 7 days (all categories) came to ${rs(out)} on ${rs(sales)} of sales (${Math.round(pct)}%). Buying stock and paying bills is normal, but when half the sales walk out again it is worth a look. Check Reports > Expenses by category and the reasons on the Cash drawer page.`;
  return pct >= 80 ? bad("alloutshare", "Cash out share (all)", msg) : warn("alloutshare", "Cash out share (all)", msg);
}

// Step 201: orders that look ENTERED TWICE: the same staff member, the same total (above Rs 0) and less than 3 minutes apart, in the last 7 days (today included;
// cancelled orders not counted). One pair is easy to explain (two guests ordering the same thing), so the line shows from 3 pairs (Problem from 8).
// Shows the latest 3 pairs (order numbers, amount, who, day). Returns null when there are fewer. Reads only.
// `get` (rows of {order_no, staff, subtotal, created_at, date}, any order) can be replaced for testing.
function doubleEntryRows(today) {
  const since = new Date((dayNum(today) - 6) * 864e5).toISOString().slice(0, 10);
  return db.prepare("SELECT order_no, created_by staff, subtotal, created_at, order_date date FROM orders WHERE order_date >= ? AND order_date <= ? AND status != 'cancelled' AND subtotal > 0 ORDER BY created_at").all(since, today);
}
function doubleEntries(today, get = doubleEntryRows) {
  if (!Number.isFinite(dayNum(today))) return null;
  let rows = []; try { rows = get(today) || []; } catch { return null; }
  rows = rows.filter((r) => r && Number(r.subtotal) > 0 && Number.isFinite(Date.parse(r.created_at))).map((r) => ({ ...r, t: Date.parse(r.created_at) })).sort((a, b) => a.t - b.t);
  const last = new Map(), pairs = [];
  for (const r of rows) {
    const key = String(r.staff || "").trim().toLowerCase() + "|" + Number(r.subtotal), p = last.get(key);
    if (p && r.t - p.t < 3 * 6e4) pairs.push({ a: p, b: r });
    last.set(key, r);
  }
  if (pairs.length < 3) return null;
  const rs = (n) => "Rs " + Math.round(Number(n) || 0).toLocaleString("en-US");
  const when = (d) => (Number.isFinite(dayNum(d)) ? ", " + dayText(d) : "");
  const text = pairs.slice(-3).reverse().map(({ a, b }) => `#${a.order_no ?? "?"} and #${b.order_no ?? "?"} ${rs(b.subtotal)} by ${b.staff || "unknown"}${when(b.date)}`).join("; ") + (pairs.length > 3 ? ` (and ${pairs.length - 3} more)` : "");
  const msg = `${pairs.length} pairs of orders in the last 7 days look entered twice (same person, same total, under 3 minutes apart): ${text}. If they were two real guests, fine. If not, cancel the extra one so the kitchen does not make it twice and the sales are not counted double.`;
  return pairs.length >= 8 ? bad("doubleentry", "Possible double entry", msg) : warn("doubleentry", "Possible double entry", msg);
}

// Step 202: the SAME cash-out amount taken again and again by the same staff member in the last 7 days (today included): any amount of Rs 500 or more that one person took out
// of the drawer 3 or more times (Problem from 6 times). Real bills repeat too (a daily gas cylinder), but a repeated round amount is also how padded or invented expenses look.
// Shows the 3 most repeated (who, amount, times, total). Returns null when there is none. Reads only.
// `get` (rows of {staff, amount, n}) can be replaced for testing.
function repeatOutRows(today) {
  const since = new Date((dayNum(today) - 6) * 864e5).toISOString().slice(0, 10);
  return db.prepare("SELECT staff, ABS(amount) amount, COUNT(*) n FROM cash_moves WHERE date >= ? AND date <= ? AND LOWER(kind) LIKE '%out%' AND ABS(amount) >= 500 GROUP BY staff, ABS(amount) HAVING COUNT(*) >= 3 ORDER BY COUNT(*) DESC, ABS(amount) DESC").all(since, today);
}
function repeatedCashOut(today, get = repeatOutRows) {
  if (!Number.isFinite(dayNum(today))) return null;
  let rows = []; try { rows = get(today) || []; } catch { return null; }
  rows = rows.filter((r) => r && Number(r.n) >= 3 && Number(r.amount) >= 500).sort((a, b) => Number(b.n) - Number(a.n) || Number(b.amount) - Number(a.amount));
  if (!rows.length) return null;
  const rs = (n) => "Rs " + Math.round(Number(n) || 0).toLocaleString("en-US");
  const text = rows.slice(0, 3).map((r) => `${r.staff || "unknown"}: ${rs(r.amount)} x ${r.n} (${rs(Number(r.amount) * Number(r.n))})`).join("; ") + (rows.length > 3 ? ` (and ${rows.length - 3} more)` : "");
  const msg = `The same cash-out amount was taken again and again in the last 7 days: ${text}. A regular bill (gas, rider fuel) is fine. If there is no receipt each time, ask what it was for on the Cash drawer page.`;
  return rows.some((r) => Number(r.n) >= 6) ? bad("repeatout", "Repeated cash-out amount", msg) : warn("repeatout", "Repeated cash-out amount", msg);
}

// Step 203: the SAME discount amount given again and again by the same staff member in the last 7 days (today included; cancelled orders not counted): any discount of
// Rs 100 or more that one person gave on 5 or more orders (Problem from 10). A fixed offer repeats by design, but a fixed round discount from one person can also be a habit
// or a deal with regular guests that the owner never agreed. Shows the 3 most repeated (who, amount, times, total). Returns null when there is none. Reads only.
// `get` (rows of {staff, discount, n}) can be replaced for testing.
function repeatDiscountRows(today) {
  const since = new Date((dayNum(today) - 6) * 864e5).toISOString().slice(0, 10);
  return db.prepare("SELECT created_by staff, discount, COUNT(*) n FROM orders WHERE order_date >= ? AND order_date <= ? AND status != 'cancelled' AND discount >= 100 GROUP BY created_by, discount HAVING COUNT(*) >= 5 ORDER BY COUNT(*) DESC, discount DESC").all(since, today);
}
function repeatedDiscount(today, get = repeatDiscountRows) {
  if (!Number.isFinite(dayNum(today))) return null;
  let rows = []; try { rows = get(today) || []; } catch { return null; }
  rows = rows.filter((r) => r && Number(r.n) >= 5 && Number(r.discount) >= 100).sort((a, b) => Number(b.n) - Number(a.n) || Number(b.discount) - Number(a.discount));
  if (!rows.length) return null;
  const rs = (n) => "Rs " + Math.round(Number(n) || 0).toLocaleString("en-US");
  const text = rows.slice(0, 3).map((r) => `${r.staff || "unknown"}: ${rs(r.discount)} off x ${r.n} (${rs(Number(r.discount) * Number(r.n))})`).join("; ") + (rows.length > 3 ? ` (and ${rows.length - 3} more)` : "");
  const msg = `The same discount amount was given again and again in the last 7 days: ${text}. If it is an agreed offer, fine. If not, ask who agreed it, and look at Reports > Discounts, cancels, refunds.`;
  return rows.some((r) => Number(r.n) >= 10) ? bad("repeatdiscount", "Repeated discount amount", msg) : warn("repeatdiscount", "Repeated discount amount", msg);
}

// Step 204: the SAME refund amount given again and again by the same staff member in the last 7 days (today included): any refund of Rs 200 or more that one person gave
// 3 or more times (Problem from 6). Real refunds seldom match to the rupee that often; a repeated amount can mean refunds made up to take cash out. Shows the 3 most
// repeated (who, amount, times, total). Returns null when there is none. Reads only.
// `get` (rows of {staff, amount, n}) can be replaced for testing.
function repeatRefundRows(today) {
  const since = new Date((dayNum(today) - 6) * 864e5).toISOString().slice(0, 10);
  return db.prepare("SELECT staff, ABS(amount) amount, COUNT(*) n FROM refunds WHERE date >= ? AND date <= ? AND ABS(amount) >= 200 GROUP BY staff, ABS(amount) HAVING COUNT(*) >= 3 ORDER BY COUNT(*) DESC, ABS(amount) DESC").all(since, today);
}
function repeatedRefund(today, get = repeatRefundRows) {
  if (!Number.isFinite(dayNum(today))) return null;
  let rows = []; try { rows = get(today) || []; } catch { return null; }
  rows = rows.filter((r) => r && Number(r.n) >= 3 && Number(r.amount) >= 200).sort((a, b) => Number(b.n) - Number(a.n) || Number(b.amount) - Number(a.amount));
  if (!rows.length) return null;
  const rs = (n) => "Rs " + Math.round(Number(n) || 0).toLocaleString("en-US");
  const text = rows.slice(0, 3).map((r) => `${r.staff || "unknown"}: ${rs(r.amount)} x ${r.n} (${rs(Number(r.amount) * Number(r.n))})`).join("; ") + (rows.length > 3 ? ` (and ${rows.length - 3} more)` : "");
  const msg = `The same refund amount was given again and again in the last 7 days: ${text}. Look at the Activity log and the refund reasons (Reports > Discounts, cancels, refunds) to be sure each one was a real refund.`;
  return rows.some((r) => Number(r.n) >= 6) ? bad("repeatrefund", "Repeated refund amount", msg) : warn("repeatrefund", "Repeated refund amount", msg);
}

// Step 205: orders taken at ODD HOURS: between 03:00 and 07:59 by this PC's clock (a pizza shop is normally shut then), in the last 7 days (today included; cancelled orders
// not counted). Either the shop really stays open that late, or someone is using a login after hours, or the PC / phone clock is wrong. Shows the line from 3 such orders
// (Problem from 10). Shows the latest 3 (order number, time, who, day). Returns null when there are fewer. Reads only.
// `get` (rows of {order_no, staff, created_at, date}) can be replaced for testing. The hour is read in the clock of this PC (the same one that makes the order dates).
function oddHourRows(today) {
  const since = new Date((dayNum(today) - 6) * 864e5).toISOString().slice(0, 10);
  return db.prepare("SELECT order_no, created_by staff, created_at, order_date date FROM orders WHERE order_date >= ? AND order_date <= ? AND status != 'cancelled' ORDER BY created_at").all(since, today);
}
function oddHourOrders(today, get = oddHourRows) {
  if (!Number.isFinite(dayNum(today))) return null;
  let rows = []; try { rows = get(today) || []; } catch { return null; }
  const odd = rows.filter((r) => r && Number.isFinite(Date.parse(r.created_at))).map((r) => ({ ...r, t: Date.parse(r.created_at) }))
    .filter((r) => { const h = new Date(r.t).getHours(); return h >= 3 && h < 8; }).sort((a, b) => a.t - b.t);
  if (odd.length < 3) return null;
  const hm = (t) => { const d = new Date(t); return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0"); };
  const when = (d) => (Number.isFinite(dayNum(d)) ? ", " + dayText(d) : "");
  const text = odd.slice(-3).reverse().map((r) => `#${r.order_no ?? "?"} at ${hm(r.t)} by ${r.staff || "unknown"}${when(r.date)}`).join("; ") + (odd.length > 3 ? ` (and ${odd.length - 3} more)` : "");
  const msg = `${odd.length} orders in the last 7 days were taken between 03:00 and 08:00: ${text}. If the shop really is open then, fine. If not, someone may be using a login after hours, or the PC / phone clock is wrong (Check PC date and time).`;
  return odd.length >= 10 ? bad("oddhours", "Orders at odd hours", msg) : warn("oddhours", "Orders at odd hours", msg);
}

// Step 206: days WITH ORDERS but NO cash drawer opened: in the last 7 days before today, a day that has at least one order (cancelled not counted) but no cash drawer day at all.
// The cash that came in on such a day is not counted anywhere, so a shortage cannot show. Shows the line from 1 such day (Problem from 3). Shows the latest 3 days with their
// order counts. Returns null when there is none. Reads only. Today is not looked at (the drawer may still be opened; there is a line for that).
// `get` (rows of {date, n}) can be replaced for testing.
function noDrawerRows(today) {
  const since = new Date((dayNum(today) - 7) * 864e5).toISOString().slice(0, 10);
  return db.prepare("SELECT order_date date, COUNT(*) n FROM orders WHERE order_date >= ? AND order_date < ? AND status != 'cancelled' AND NOT EXISTS (SELECT 1 FROM cash_days WHERE cash_days.date = orders.order_date) GROUP BY order_date ORDER BY order_date DESC").all(since, today);
}
function noDrawerDays(today, get = noDrawerRows) {
  if (!Number.isFinite(dayNum(today))) return null;
  let rows = []; try { rows = get(today) || []; } catch { return null; }
  rows = rows.filter((r) => r && Number.isFinite(dayNum(r.date)) && dayNum(r.date) < dayNum(today) && dayNum(r.date) >= dayNum(today) - 7 && Number(r.n) > 0).sort((a, b) => dayNum(b.date) - dayNum(a.date));
  if (!rows.length) return null;
  const text = rows.slice(0, 3).map((r) => `${dayText(r.date)} (${r.n} order${Number(r.n) === 1 ? "" : "s"})`).join("; ") + (rows.length > 3 ? ` (and ${rows.length - 3} more)` : "");
  const msg = `${rows.length} day${rows.length === 1 ? "" : "s"} in the last 7 had orders but the cash drawer was never opened: ${text}. The cash from those days is not counted anywhere. Open the drawer every day (Cash drawer page).`;
  return rows.length >= 3 ? bad("nodrawer", "Orders without a cash drawer", msg) : warn("nodrawer", "Orders without a cash drawer", msg);
}

// Step 207: MONEY with NO STAFF NAME: refunds and cash in / cash out of the drawer in the last 7 days (today included) where the staff name is empty. Money that moved with
// nobody's name on it cannot be asked about later. Shows the line from 1 such entry (Problem from 5). Shows the latest 3 (what, amount, day). Returns null when there is none.
// Reads only. `get` (rows of {what, amount, date}) can be replaced for testing.
function noStaffMoneyRows(today) {
  const since = new Date((dayNum(today) - 6) * 864e5).toISOString().slice(0, 10);
  const blank = "(staff IS NULL OR TRIM(staff) = '')";
  const r = db.prepare(`SELECT 'Refund' what, ABS(amount) amount, date FROM refunds WHERE date >= ? AND date <= ? AND ${blank}`).all(since, today);
  const c = db.prepare(`SELECT CASE WHEN LOWER(kind) LIKE '%out%' THEN 'Cash out' ELSE 'Cash in' END what, ABS(amount) amount, date FROM cash_moves WHERE date >= ? AND date <= ? AND ${blank}`).all(since, today);
  return r.concat(c);
}
function noStaffMoney(today, get = noStaffMoneyRows) {
  if (!Number.isFinite(dayNum(today))) return null;
  let rows = []; try { rows = get(today) || []; } catch { return null; }
  rows = rows.filter((r) => r && Number.isFinite(dayNum(r.date))).sort((a, b) => dayNum(b.date) - dayNum(a.date));
  if (!rows.length) return null;
  const rs = (n) => "Rs " + Math.round(Number(n) || 0).toLocaleString("en-US");
  const text = rows.slice(0, 3).map((r) => `${r.what || "Entry"} ${rs(r.amount)}, ${dayText(r.date)}`).join("; ") + (rows.length > 3 ? ` (and ${rows.length - 3} more)` : "");
  const msg = `${rows.length} refund / cash in-out entr${rows.length === 1 ? "y" : "ies"} in the last 7 days ha${rows.length === 1 ? "s" : "ve"} no staff name: ${text}. Without a name nobody can be asked about it later. Look at the Activity log and make sure everyone logs in with their own PIN.`;
  return rows.length >= 5 ? bad("nostaffmoney", "Money without a staff name", msg) : warn("nostaffmoney", "Money without a staff name", msg);
}

// Step 208: GAPS in the order numbers: in the last 7 days (today included), a day whose order numbers skip a number between its first and its last (all orders counted, cancelled
// ones too, because a cancelled order keeps its number). A missing number means an order was removed from the database (or a restore went wrong). Shows the line from 1 missing
// number (Problem from 5 in all). Shows the latest 3 days with the first missing numbers. Returns null when there is no gap. Reads only.
// `get` (rows of {date, order_no}) can be replaced for testing.
function orderGapRows(today) {
  const since = new Date((dayNum(today) - 6) * 864e5).toISOString().slice(0, 10);
  return db.prepare("SELECT order_date date, order_no FROM orders WHERE order_date >= ? AND order_date <= ? AND order_no IS NOT NULL ORDER BY order_date, order_no").all(since, today);
}
function orderGaps(today, get = orderGapRows) {
  if (!Number.isFinite(dayNum(today))) return null;
  let rows = []; try { rows = get(today) || []; } catch { return null; }
  const days = new Map();
  for (const r of rows) {
    const n = Number(r && r.order_no);
    if (!r || !Number.isInteger(n) || n < 0 || !Number.isFinite(dayNum(r.date))) continue;
    if (!days.has(r.date)) days.set(r.date, new Set());
    days.get(r.date).add(n);
  }
  const gaps = [];
  for (const [date, set] of days) {
    const nums = [...set].sort((a, b) => a - b), lo = nums[0], hi = nums[nums.length - 1];
    if (hi - lo > 5000) continue;
    const missing = []; for (let k = lo; k <= hi; k++) if (!set.has(k)) missing.push(k);
    if (missing.length) gaps.push({ date, missing });
  }
  if (!gaps.length) return null;
  gaps.sort((a, b) => dayNum(b.date) - dayNum(a.date));
  const total = gaps.reduce((a, g) => a + g.missing.length, 0);
  const show = (g) => `${dayText(g.date)}: ${g.missing.slice(0, 4).map((n) => "#" + n).join(", ")}${g.missing.length > 4 ? ` (and ${g.missing.length - 4} more)` : ""}`;
  const text = gaps.slice(0, 3).map(show).join("; ") + (gaps.length > 3 ? ` (and ${gaps.length - 3} more day${gaps.length - 3 === 1 ? "" : "s"})` : "");
  const msg = `${total} order number${total === 1 ? " is" : "s are"} missing in the last 7 days: ${text}. A cancelled order keeps its number, so a missing number means an order was removed from the database or a backup restore went wrong. Look at the Activity log.`;
  return total >= 5 ? bad("ordergaps", "Missing order numbers", msg) : warn("ordergaps", "Missing order numbers", msg);
}

// Step 209: the SAME staff name written in different ways: in the last 30 days (today included) orders, refunds and cash in/out carry a staff name; when "Ali", "ali" and "Ali "
// (different capital letters or extra spaces) are all used, one person's work is split in the reports, and it can hide a shared or copied login. Shows the line from 1 such
// name (never Problem, only Check). Shows the first 3 names with each spelling and its count. Returns null when every name is written one way. Reads only.
// `get` (rows of {name, n}) can be replaced for testing.
function staffSpellingRows(today) {
  const since = new Date((dayNum(today) - 29) * 864e5).toISOString().slice(0, 10);
  const q = (sql) => db.prepare(sql).all(since, today);
  return q("SELECT created_by name, COUNT(*) n FROM orders WHERE order_date >= ? AND order_date <= ? AND created_by IS NOT NULL AND TRIM(created_by) != '' GROUP BY created_by")
    .concat(q("SELECT staff name, COUNT(*) n FROM refunds WHERE date >= ? AND date <= ? AND staff IS NOT NULL AND TRIM(staff) != '' GROUP BY staff"))
    .concat(q("SELECT staff name, COUNT(*) n FROM cash_moves WHERE date >= ? AND date <= ? AND staff IS NOT NULL AND TRIM(staff) != '' GROUP BY staff"));
}
function staffSpellings(today, get = staffSpellingRows) {
  if (!Number.isFinite(dayNum(today))) return null;
  let rows = []; try { rows = get(today) || []; } catch { return null; }
  const groups = new Map();
  for (const r of rows) {
    if (!r || typeof r.name !== "string" || !r.name.trim() || !(Number(r.n) > 0)) continue;
    const key = r.name.trim().replace(/\s+/g, " ").toLowerCase();
    if (!groups.has(key)) groups.set(key, new Map());
    const g = groups.get(key); g.set(r.name, (g.get(r.name) || 0) + Number(r.n));
  }
  const dup = [...groups.values()].filter((g) => g.size >= 2).map((g) => [...g.entries()].sort((a, b) => b[1] - a[1]));
  if (!dup.length) return null;
  dup.sort((a, b) => b.reduce((x, y) => x + y[1], 0) - a.reduce((x, y) => x + y[1], 0));
  const text = dup.slice(0, 3).map((g) => g.map(([name, n]) => `"${name}" (${n})`).join(" / ")).join("; ") + (dup.length > 3 ? ` (and ${dup.length - 3} more)` : "");
  return warn("staffspelling", "Staff name written differently", `${dup.length} staff name${dup.length === 1 ? " is" : "s are"} written in more than one way in the last 30 days: ${text}. One person's work is split in the reports. Check Staff that everyone has one name, and that nobody shares a login.`);
}

// Step 210: the drawer ALWAYS counts out EXACTLY right: in the last 14 days (today not included) at least 7 closed cash drawer days were counted, and every one of them matched the
// expected cash to the rupee (difference under Rs 1). Real counting of notes and coins is seldom perfect that many days running; it can mean the counted amount is just typed
// from the screen instead of really counted. Shows a yellow Check only (never Problem). Returns null when fewer than 7 counted days, or when any day was off. Reads only.
// `get` (rows of {date, difference}) can be replaced for testing.
function perfectDrawerRows(today) {
  const since = new Date((dayNum(today) - 14) * 864e5).toISOString().slice(0, 10);
  return db.prepare("SELECT date, counted_cash - expected_cash AS difference FROM cash_days WHERE date < ? AND date >= ? AND closed AND counted_cash IS NOT NULL AND expected_cash IS NOT NULL ORDER BY date DESC").all(today, since);
}
function perfectDrawer(today, get = perfectDrawerRows) {
  if (!Number.isFinite(dayNum(today))) return null;
  let rows = []; try { rows = get(today) || []; } catch { return null; }
  rows = rows.filter((r) => r && Number.isFinite(dayNum(r.date)) && dayNum(r.date) < dayNum(today) && dayNum(r.date) >= dayNum(today) - 14 && Number.isFinite(Number(r.difference)) && r.difference !== null && r.difference !== "");
  if (rows.length < 7 || rows.some((r) => Math.abs(Number(r.difference)) >= 1)) return null;
  return warn("perfectdrawer", "Cash always exactly right", `The counted cash matched the expected cash to the rupee on all ${rows.length} closed days in the last 14. That is very rare with real notes and coins. Make sure the cash is really counted at closing, not typed from the screen.`);
}

// Step 211: CANCELLED orders at ODD HOURS: orders that were taken between 03:00 and 07:59 by this PC's clock and then cancelled, in the last 7 days (today included). The
// "Orders at odd hours" line leaves cancelled orders out; an order made after hours and cancelled at once can hide a sale taken in cash and wiped from the books. Shows the line
// from 2 such orders (Problem from 5). Shows the latest 3 (order number, time, who, day). Returns null when there are fewer. Reads only.
// `get` (rows of {order_no, staff, created_at, date}) can be replaced for testing. The hour is read in the clock of this PC.
function oddCancelRows(today) {
  const since = new Date((dayNum(today) - 6) * 864e5).toISOString().slice(0, 10);
  return db.prepare("SELECT order_no, created_by staff, created_at, order_date date FROM orders WHERE order_date >= ? AND order_date <= ? AND status = 'cancelled' ORDER BY created_at").all(since, today);
}
function oddHourCancels(today, get = oddCancelRows) {
  if (!Number.isFinite(dayNum(today))) return null;
  let rows = []; try { rows = get(today) || []; } catch { return null; }
  const odd = rows.filter((r) => r && Number.isFinite(Date.parse(r.created_at))).map((r) => ({ ...r, t: Date.parse(r.created_at) }))
    .filter((r) => { const h = new Date(r.t).getHours(); return h >= 3 && h < 8; }).sort((a, b) => a.t - b.t);
  if (odd.length < 2) return null;
  const hm = (t) => { const d = new Date(t); return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0"); };
  const when = (d) => (Number.isFinite(dayNum(d)) ? ", " + dayText(d) : "");
  const text = odd.slice(-3).reverse().map((r) => `#${r.order_no ?? "?"} at ${hm(r.t)} by ${r.staff || "unknown"}${when(r.date)}`).join("; ") + (odd.length > 3 ? ` (and ${odd.length - 3} more)` : "");
  const msg = `${odd.length} cancelled orders in the last 7 days were taken between 03:00 and 08:00: ${text}. An order made after hours and then cancelled can hide a sale that was taken in cash. Look at the Activity log and the cancel reasons.`;
  return odd.length >= 5 ? bad("oddcancels", "Cancelled orders at odd hours", msg) : warn("oddcancels", "Cancelled orders at odd hours", msg);
}

// Step 212: ONE person gives (almost) all the REFUNDS: in the last 7 days (today included) at least 5 refunds were given and one staff name gave 80% or more of them, while at least
// 2 staff names took orders in those days (so someone else could have given some). Shows a yellow Check (Problem when that person gave 95% or more of at least 10 refunds).
// A refund can be a real kindness to a guest or a way to take cash out; the line only asks to look. Returns null when refunds are few or spread. Reads only.
// `get` (returns {refunds: [{staff, n}], staff: number of staff names that took orders}) can be replaced for testing.
function refundConcentrationRows(today) {
  const since = new Date((dayNum(today) - 6) * 864e5).toISOString().slice(0, 10);
  const refunds = db.prepare("SELECT staff, COUNT(*) n FROM refunds WHERE date >= ? AND date <= ? GROUP BY staff").all(since, today);
  const st = db.prepare("SELECT COUNT(DISTINCT LOWER(TRIM(created_by))) c FROM orders WHERE order_date >= ? AND order_date <= ? AND created_by IS NOT NULL AND TRIM(created_by) != ''").get(since, today);
  return { refunds, staff: st ? Number(st.c) || 0 : 0 };
}
function refundConcentration(today, get = refundConcentrationRows) {
  if (!Number.isFinite(dayNum(today))) return null;
  let g = null; try { g = get(today); } catch { return null; }
  if (!g || !Array.isArray(g.refunds) || !(Number(g.staff) >= 2)) return null;
  const rows = g.refunds.filter((r) => r && Number(r.n) > 0 && typeof (r.staff === null || r.staff === undefined ? "" : r.staff) === "string")
    .map((r) => ({ name: String(r.staff || "").trim(), n: Number(r.n) }));
  const total = rows.reduce((a, r) => a + r.n, 0);
  if (total < 5) return null;
  const by = new Map(); for (const r of rows) if (r.name) { const k = r.name.replace(/\s+/g, " ").toLowerCase(); const e = by.get(k) || { name: r.name, n: 0 }; e.n += r.n; by.set(k, e); }
  const top = [...by.values()].sort((a, b) => b.n - a.n)[0];
  if (!top) return null;
  const share = Math.round((top.n / total) * 100);
  if (share < 80) return null;
  const msg = `${top.name} gave ${top.n} of the ${total} refunds in the last 7 days (${share}%), while ${g.staff} staff names took orders. Look at the Activity log and the refund reasons (Reports > Discounts, cancels, refunds) to be sure each one was a real refund.`;
  return share >= 95 && total >= 10 ? bad("refundconc", "Refunds from one person", msg) : warn("refundconc", "Refunds from one person", msg);
}

// Step 213: ONE person takes (almost) all the CASH OUTS: in the last 7 days (today included) at least 5 cash-outs from the drawer were made and one staff name made 80% or more of
// them, while at least 2 staff names took orders in those days. Shows a yellow Check (Problem when that person made 95% or more of at least 10 cash-outs). Cash-outs are often
// one person's job (buying supplies), so the line only asks to look. Returns null when cash-outs are few or spread. Reads only.
// `get` (returns {moves: [{staff, n}], staff: number of staff names that took orders}) can be replaced for testing.
function cashOutConcentrationRows(today) {
  const since = new Date((dayNum(today) - 6) * 864e5).toISOString().slice(0, 10);
  const moves = db.prepare("SELECT staff, COUNT(*) n FROM cash_moves WHERE date >= ? AND date <= ? AND LOWER(kind) LIKE '%out%' GROUP BY staff").all(since, today);
  const st = db.prepare("SELECT COUNT(DISTINCT LOWER(TRIM(created_by))) c FROM orders WHERE order_date >= ? AND order_date <= ? AND created_by IS NOT NULL AND TRIM(created_by) != ''").get(since, today);
  return { moves, staff: st ? Number(st.c) || 0 : 0 };
}
function cashOutConcentration(today, get = cashOutConcentrationRows) {
  if (!Number.isFinite(dayNum(today))) return null;
  let g = null; try { g = get(today); } catch { return null; }
  if (!g || !Array.isArray(g.moves) || !(Number(g.staff) >= 2)) return null;
  const rows = g.moves.filter((r) => r && Number(r.n) > 0 && typeof (r.staff === null || r.staff === undefined ? "" : r.staff) === "string")
    .map((r) => ({ name: String(r.staff || "").trim(), n: Number(r.n) }));
  const total = rows.reduce((a, r) => a + r.n, 0);
  if (total < 5) return null;
  const by = new Map(); for (const r of rows) if (r.name) { const k = r.name.replace(/\s+/g, " ").toLowerCase(); const e = by.get(k) || { name: r.name, n: 0 }; e.n += r.n; by.set(k, e); }
  const top = [...by.values()].sort((a, b) => b.n - a.n)[0];
  if (!top) return null;
  const share = Math.round((top.n / total) * 100);
  if (share < 80) return null;
  const msg = `${top.name} made ${top.n} of the ${total} cash-outs in the last 7 days (${share}%), while ${g.staff} staff names took orders. Look at the Cash drawer page and make sure each cash-out has a real reason and a bill.`;
  return share >= 95 && total >= 10 ? bad("cashoutconc", "Cash-outs from one person", msg) : warn("cashoutconc", "Cash-outs from one person", msg);
}

// Step 217: ONE person takes (almost) all the CASH INS: in the last 7 days (today included) at least 5 cash-ins into the drawer were made and one staff name made 80% or more of
// them, while at least 2 staff names took orders in those days. Shows a yellow Check (Problem when that person made 95% or more of at least 10 cash-ins). Cash-ins (float, top-up, money
// brought in) are often one person's job, so the line only asks to look. Returns null when cash-ins are few or spread. Reads only.
// `get` (returns {moves: [{staff, n}], staff: number of staff names that took orders}) can be replaced for testing.
function cashInConcentrationRows(today) {
  const since = new Date((dayNum(today) - 6) * 864e5).toISOString().slice(0, 10);
  const moves = db.prepare("SELECT staff, COUNT(*) n FROM cash_moves WHERE date >= ? AND date <= ? AND LOWER(kind) NOT LIKE '%out%' GROUP BY staff").all(since, today);
  const st = db.prepare("SELECT COUNT(DISTINCT LOWER(TRIM(created_by))) c FROM orders WHERE order_date >= ? AND order_date <= ? AND created_by IS NOT NULL AND TRIM(created_by) != ''").get(since, today);
  return { moves, staff: st ? Number(st.c) || 0 : 0 };
}
function cashInConcentration(today, get = cashInConcentrationRows) {
  if (!Number.isFinite(dayNum(today))) return null;
  let g = null; try { g = get(today); } catch { return null; }
  if (!g || !Array.isArray(g.moves) || !(Number(g.staff) >= 2)) return null;
  const rows = g.moves.filter((r) => r && Number(r.n) > 0 && typeof (r.staff === null || r.staff === undefined ? "" : r.staff) === "string")
    .map((r) => ({ name: String(r.staff || "").trim(), n: Number(r.n) }));
  const total = rows.reduce((a, r) => a + r.n, 0);
  if (total < 5) return null;
  const by = new Map(); for (const r of rows) if (r.name) { const k = r.name.replace(/\s+/g, " ").toLowerCase(); const e = by.get(k) || { name: r.name, n: 0 }; e.n += r.n; by.set(k, e); }
  const top = [...by.values()].sort((a, b) => b.n - a.n)[0];
  if (!top) return null;
  const share = Math.round((top.n / total) * 100);
  if (share < 80) return null;
  const msg = `${top.name} made ${top.n} of the ${total} cash-ins in the last 7 days (${share}%), while ${g.staff} staff names took orders. Look at the Cash drawer page and make sure each cash-in has a real reason.`;
  return share >= 95 && total >= 10 ? bad("cashinconc", "Cash-ins from one person", msg) : warn("cashinconc", "Cash-ins from one person", msg);
}

// Step 214: MONEY on a day with NO ORDERS: in the last 7 days before today, a day that has a refund or a cash in / cash out entry but not one single order (any status). Money that
// moves on a day the shop sold nothing is either a wrong date or something to ask about. Shows the line from 1 such day (Problem from 3). Shows the latest 3 days with the
// number of entries and the amount. Returns null when there is none. Today is not looked at (the first order may not be in yet). Reads only.
// `get` (rows of {date, n, amount}) can be replaced for testing.
function moneyNoOrdersRows(today) {
  const since = new Date((dayNum(today) - 7) * 864e5).toISOString().slice(0, 10);
  return db.prepare("SELECT date, COUNT(*) n, SUM(ABS(amount)) amount FROM (SELECT date, amount FROM refunds UNION ALL SELECT date, amount FROM cash_moves) m WHERE date >= ? AND date < ? AND NOT EXISTS (SELECT 1 FROM orders WHERE orders.order_date = m.date) GROUP BY date ORDER BY date DESC").all(since, today);
}
function moneyNoOrders(today, get = moneyNoOrdersRows) {
  if (!Number.isFinite(dayNum(today))) return null;
  let rows = []; try { rows = get(today) || []; } catch { return null; }
  rows = rows.filter((r) => r && Number.isFinite(dayNum(r.date)) && dayNum(r.date) < dayNum(today) && dayNum(r.date) >= dayNum(today) - 7 && Number(r.n) > 0).sort((a, b) => dayNum(b.date) - dayNum(a.date));
  if (!rows.length) return null;
  const rs = (n) => "Rs " + Math.round(Number(n) || 0).toLocaleString("en-US");
  const text = rows.slice(0, 3).map((r) => `${dayText(r.date)} (${r.n} entr${Number(r.n) === 1 ? "y" : "ies"}, ${rs(r.amount)})`).join("; ") + (rows.length > 3 ? ` (and ${rows.length - 3} more)` : "");
  const msg = `${rows.length} day${rows.length === 1 ? "" : "s"} in the last 7 had refunds or cash in / out but not one order: ${text}. Either the date is wrong or the money needs a question. Look at the Activity log.`;
  return rows.length >= 3 ? bad("moneynoorders", "Money on a day with no orders", msg) : warn("moneynoorders", "Money on a day with no orders", msg);
}

// Step 215: ONE person gives (almost) all the DISCOUNTS: in the last 7 days (today included) at least 5 orders with a discount (cancelled not counted) were taken and one staff
// name took 80% or more of them, while at least 2 staff names took orders in those days. Shows a yellow Check (Problem when that person took 95% or more of at least 10).
// A discount can be a kindness to a regular guest or a way to pocket the difference; the line only asks to look. Returns null when discounts are few or spread. Reads only.
// `get` (returns {orders: [{staff, n}], staff: number of staff names that took orders}) can be replaced for testing.
function discountConcentrationRows(today) {
  const since = new Date((dayNum(today) - 6) * 864e5).toISOString().slice(0, 10);
  const orders = db.prepare("SELECT created_by staff, COUNT(*) n FROM orders WHERE order_date >= ? AND order_date <= ? AND status != 'cancelled' AND COALESCE(discount, 0) > 0 GROUP BY created_by").all(since, today);
  const st = db.prepare("SELECT COUNT(DISTINCT LOWER(TRIM(created_by))) c FROM orders WHERE order_date >= ? AND order_date <= ? AND created_by IS NOT NULL AND TRIM(created_by) != ''").get(since, today);
  return { orders, staff: st ? Number(st.c) || 0 : 0 };
}
function discountConcentration(today, get = discountConcentrationRows) {
  if (!Number.isFinite(dayNum(today))) return null;
  let g = null; try { g = get(today); } catch { return null; }
  if (!g || !Array.isArray(g.orders) || !(Number(g.staff) >= 2)) return null;
  const rows = g.orders.filter((r) => r && Number(r.n) > 0 && typeof (r.staff === null || r.staff === undefined ? "" : r.staff) === "string")
    .map((r) => ({ name: String(r.staff || "").trim(), n: Number(r.n) }));
  const total = rows.reduce((a, r) => a + r.n, 0);
  if (total < 5) return null;
  const by = new Map(); for (const r of rows) if (r.name) { const k = r.name.replace(/\s+/g, " ").toLowerCase(); const e = by.get(k) || { name: r.name, n: 0 }; e.n += r.n; by.set(k, e); }
  const top = [...by.values()].sort((a, b) => b.n - a.n)[0];
  if (!top) return null;
  const share = Math.round((top.n / total) * 100);
  if (share < 80) return null;
  const msg = `${top.name} took ${top.n} of the ${total} discounted orders in the last 7 days (${share}%), while ${g.staff} staff names took orders. Look at the Reports discounts list and ask if each discount was agreed.`;
  return share >= 95 && total >= 10 ? bad("discountconc", "Discounts from one person", msg) : warn("discountconc", "Discounts from one person", msg);
}

// Step 216: ONE person gives (almost) all the CANCELLED ORDERS: in the last 7 days (today included) at least 5 orders were cancelled and one staff
// name took 80% or more of them, while at least 2 staff names took orders in those days. Shows a yellow Check (Problem when that person took 95% or more of at least 10).
// A cancelled order can be a real mistake at the till or a sale taken in cash and wiped; the line only asks to look. Returns null when cancels are few or spread. Reads only.
// `get` (returns {orders: [{staff, n}], staff: number of staff names that took orders}) can be replaced for testing.
function cancelConcentrationRows(today) {
  const since = new Date((dayNum(today) - 6) * 864e5).toISOString().slice(0, 10);
  const orders = db.prepare("SELECT created_by staff, COUNT(*) n FROM orders WHERE order_date >= ? AND order_date <= ? AND status = 'cancelled' GROUP BY created_by").all(since, today);
  const st = db.prepare("SELECT COUNT(DISTINCT LOWER(TRIM(created_by))) c FROM orders WHERE order_date >= ? AND order_date <= ? AND created_by IS NOT NULL AND TRIM(created_by) != ''").get(since, today);
  return { orders, staff: st ? Number(st.c) || 0 : 0 };
}
function cancelConcentration(today, get = cancelConcentrationRows) {
  if (!Number.isFinite(dayNum(today))) return null;
  let g = null; try { g = get(today); } catch { return null; }
  if (!g || !Array.isArray(g.orders) || !(Number(g.staff) >= 2)) return null;
  const rows = g.orders.filter((r) => r && Number(r.n) > 0 && typeof (r.staff === null || r.staff === undefined ? "" : r.staff) === "string")
    .map((r) => ({ name: String(r.staff || "").trim(), n: Number(r.n) }));
  const total = rows.reduce((a, r) => a + r.n, 0);
  if (total < 5) return null;
  const by = new Map(); for (const r of rows) if (r.name) { const k = r.name.replace(/\s+/g, " ").toLowerCase(); const e = by.get(k) || { name: r.name, n: 0 }; e.n += r.n; by.set(k, e); }
  const top = [...by.values()].sort((a, b) => b.n - a.n)[0];
  if (!top) return null;
  const share = Math.round((top.n / total) * 100);
  if (share < 80) return null;
  const msg = `${top.name} took ${top.n} of the ${total} cancelled orders in the last 7 days (${share}%), while ${g.staff} staff names took orders. Look at the Activity log and the cancel reasons to be sure each one was a real cancel.`;
  return share >= 95 && total >= 10 ? bad("cancelconc", "Cancelled orders from one person", msg) : warn("cancelconc", "Cancelled orders from one person", msg);
}

// Step 218: the SAME CASH DIFFERENCE again and again: in the last 14 days (today not included) the same amount short (or over) at drawer closing on 3 or more closed days, counted to
// the rupee and not zero (for example Rs 200 short on 4 different days). One real mistake does not repeat to the rupee; a fixed amount that goes missing can. Shows the line from
// 3 such days (Problem from 5). Shows the amount that repeats most, how many days and the latest days. Returns null when no amount repeats 3 times. Reads only.
// `get` (rows of {date, difference}) can be replaced for testing.
function repeatDiffRows(today) {
  const since = new Date((dayNum(today) - 14) * 864e5).toISOString().slice(0, 10);
  return db.prepare("SELECT date, counted_cash - expected_cash AS difference FROM cash_days WHERE date < ? AND date >= ? AND closed AND counted_cash IS NOT NULL AND expected_cash IS NOT NULL ORDER BY date DESC").all(today, since);
}
function repeatedCashDiff(today, get = repeatDiffRows) {
  if (!Number.isFinite(dayNum(today))) return null;
  let rows = []; try { rows = get(today) || []; } catch { return null; }
  const by = new Map();
  for (const r of rows) {
    if (!r || !Number.isFinite(dayNum(r.date)) || dayNum(r.date) >= dayNum(today) || dayNum(r.date) < dayNum(today) - 14 || r.difference === null || r.difference === "" || !Number.isFinite(Number(r.difference))) continue;
    const d = Math.round(Number(r.difference));
    if (d === 0) continue;
    if (!by.has(d)) by.set(d, new Set());
    by.get(d).add(r.date);
  }
  const top = [...by.entries()].map(([d, set]) => ({ d, days: [...set].sort((a, b) => dayNum(b) - dayNum(a)) })).filter((g) => g.days.length >= 3)
    .sort((a, b) => b.days.length - a.days.length || Math.abs(b.d) - Math.abs(a.d))[0];
  if (!top) return null;
  const rs = (n) => "Rs " + Math.abs(n).toLocaleString("en-US");
  const text = top.days.slice(0, 3).map(dayText).join(", ") + (top.days.length > 3 ? ` (and ${top.days.length - 3} more)` : "");
  const msg = `The drawer was ${rs(top.d)} ${top.d < 0 ? "short" : "over"} on ${top.days.length} different days in the last 14: ${text}. The same amount to the rupee again and again is not a normal counting mistake. Check the cash drawer days and who closed them.`;
  return top.days.length >= 5 ? bad("repeatdiff", "Same cash difference again and again", msg) : warn("repeatdiff", "Same cash difference again and again", msg);
}

// Step 219: orders with a WRONG DAY: in the last 7 days (today included) an order whose day (order_date) is not the day it was really entered (created_at, by this PC's clock):
// entered 2 or more days after its day, entered 1 day after its day but after 06:00 (after-midnight orders may belong to the day before), or entered on an earlier day than its day.
// An order pushed into another day can move cash between days, so the reports and the drawer stop matching. Shows the line from 1 such order (Problem from 3). Shows the latest 3
// (order number, its day, the day it was entered, who). Returns null when there is none. Reads only.
// `get` (rows of {order_no, staff, created_at, date}) can be replaced for testing.
function wrongDayRows(today) {
  const since = new Date((dayNum(today) - 7) * 864e5).toISOString().slice(0, 10);
  return db.prepare("SELECT order_no, created_by staff, created_at, order_date date FROM orders WHERE order_date >= ? OR created_at >= ? ORDER BY created_at").all(since, since);
}
function wrongDayOrders(today, get = wrongDayRows) {
  if (!Number.isFinite(dayNum(today))) return null;
  let rows = []; try { rows = get(today) || []; } catch { return null; }
  const ymd = (d) => d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  const bad1 = [];
  for (const r of rows) {
    if (!r || !Number.isFinite(dayNum(r.date)) || !Number.isFinite(Date.parse(r.created_at))) continue;
    const t = new Date(Date.parse(r.created_at)), made = ymd(t), diff = dayNum(made) - dayNum(r.date);
    if (!(diff >= 2 || diff <= -1 || (diff === 1 && t.getHours() >= 6))) continue;
    if (dayNum(made) < dayNum(today) - 6 && dayNum(r.date) < dayNum(today) - 6) continue;
    bad1.push({ ...r, made, t: t.getTime() });
  }
  if (!bad1.length) return null;
  bad1.sort((a, b) => b.t - a.t);
  const text = bad1.slice(0, 3).map((r) => `#${r.order_no ?? "?"} dated ${dayText(r.date)} but entered ${dayText(r.made)} by ${r.staff || "unknown"}`).join("; ") + (bad1.length > 3 ? ` (and ${bad1.length - 3} more)` : "");
  const msg = `${bad1.length} order${bad1.length === 1 ? " is" : "s are"} on a different day than the day ${bad1.length === 1 ? "it was" : "they were"} really entered: ${text}. An order moved to another day moves its cash too, so the reports and the drawer stop matching. Look at the Activity log and check this PC's date.`;
  return bad1.length >= 3 ? bad("wrongday", "Orders on the wrong day", msg) : warn("wrongday", "Orders on the wrong day", msg);
}

// Step 220: EXPECTED cash BELOW ZERO: in the last 7 days (today included) a cash drawer day whose expected cash is below zero (more went out than came in). A drawer cannot hold
// less than nothing, so cash that came in (sales, float, top-up) was never written down, or a cash-out was written twice. Shows the line from 1 such day (Problem from 3). Shows
// the latest 3 days with the amount. Returns null when there is none. Reads only.
// `get` (rows of {date, expected}) can be replaced for testing.
function negativeExpectedRows(today) {
  const since = new Date((dayNum(today) - 6) * 864e5).toISOString().slice(0, 10);
  return db.prepare("SELECT date, expected_cash expected FROM cash_days WHERE date >= ? AND date <= ? AND expected_cash IS NOT NULL AND expected_cash < 0 ORDER BY date DESC").all(since, today);
}
function negativeExpected(today, get = negativeExpectedRows) {
  if (!Number.isFinite(dayNum(today))) return null;
  let rows = []; try { rows = get(today) || []; } catch { return null; }
  rows = rows.filter((r) => r && Number.isFinite(dayNum(r.date)) && dayNum(r.date) <= dayNum(today) && dayNum(r.date) >= dayNum(today) - 6 && r.expected !== null && r.expected !== "" && Math.round(Number(r.expected)) < 0).sort((a, b) => dayNum(b.date) - dayNum(a.date));
  if (!rows.length) return null;
  const rs = (n) => "Rs " + Math.abs(Math.round(Number(n))).toLocaleString("en-US");
  const text = rows.slice(0, 3).map((r) => `${dayText(r.date)} (minus ${rs(r.expected)})`).join("; ") + (rows.length > 3 ? ` (and ${rows.length - 3} more)` : "");
  const msg = `${rows.length} cash drawer day${rows.length === 1 ? "" : "s"} in the last 7 ${rows.length === 1 ? "has" : "have"} expected cash below zero: ${text}. A drawer cannot hold less than nothing: some cash that came in was never written down, or a cash-out was written twice. Check the Cash drawer page for those days.`;
  return rows.length >= 3 ? bad("negexpected", "Expected cash below zero", msg) : warn("negexpected", "Expected cash below zero", msg);
}

// Step 222: BIG CANCELLED orders: in the last 7 days (today included) cancelled orders of Rs 10,000 or more. A big order that is cancelled can be a typing mistake caught in time
// (an extra zero) or a real sale that was taken in cash and wiped. Shows the line from 1 such order (Problem from 3). Shows the 3 biggest (order number, amount, who, day).
// Returns null when there is none. Reads only. `get` (rows of {order_no, staff, date, subtotal}) can be replaced for testing.
const BIG_CANCEL = 10000;
function bigCancelRows(today) {
  const since = new Date((dayNum(today) - 6) * 864e5).toISOString().slice(0, 10);
  return db.prepare("SELECT order_no, created_by staff, order_date date, subtotal FROM orders WHERE order_date >= ? AND order_date <= ? AND status = 'cancelled' AND subtotal >= ? ORDER BY subtotal DESC").all(since, today, BIG_CANCEL);
}
function bigCancels(today, get = bigCancelRows) {
  if (!Number.isFinite(dayNum(today))) return null;
  let rows = []; try { rows = get(today) || []; } catch { return null; }
  rows = rows.filter((r) => r && Number(r.subtotal) >= BIG_CANCEL).sort((a, b) => Number(b.subtotal) - Number(a.subtotal));
  if (!rows.length) return null;
  const rs = (n) => "Rs " + Math.round(Number(n) || 0).toLocaleString("en-US");
  const when = (d) => (Number.isFinite(dayNum(d)) ? ", " + dayText(d) : "");
  const text = rows.slice(0, 3).map((r) => `#${r.order_no ?? "?"} ${rs(r.subtotal)} by ${r.staff || "unknown"}${when(r.date)}`).join("; ") + (rows.length > 3 ? ` (and ${rows.length - 3} more)` : "");
  const msg = `${rows.length} cancelled order${rows.length === 1 ? "" : "s"} of Rs 10,000 or more in the last 7 days: ${text}. A typing mistake caught in time is fine; a real sale taken in cash and cancelled is not. Look at the Activity log and the cancel reason.`;
  return rows.length >= 3 ? bad("bigcancels", "Big cancelled orders", msg) : warn("bigcancels", "Big cancelled orders", msg);
}

// Step 223: the TOTAL cash SURPLUS of the last 14 days (before today) compared with the shop's sales of those days, the twin of the shortage line (Step 195). Adds up only the closed
// days where the counted cash was ABOVE what the system expected (shortages are not taken off). Cash that is more than expected, day after day, usually means sales that were taken
// in cash but never typed into the system (the money is in the drawer, the order is not in the books). Shows the line when sales were at least Rs 20,000 and the surpluses are
// 1% or more of that (Problem from 3%). Returns null otherwise. Reads only. `get` (a row or rows of {sales, over, days}) can be replaced for testing.
function cashOverRows(today) {
  const since = new Date((dayNum(today) - 14) * 864e5).toISOString().slice(0, 10);
  const sales = db.prepare("SELECT SUM(COALESCE(subtotal, 0) - COALESCE(discount, 0)) sales FROM orders WHERE order_date >= ? AND order_date < ? AND status != 'cancelled'").get(since, today);
  const ov = db.prepare("SELECT SUM(counted_cash - expected_cash) surplus, COUNT(*) days FROM cash_days WHERE date >= ? AND date < ? AND closed AND counted_cash IS NOT NULL AND expected_cash IS NOT NULL AND counted_cash > expected_cash").get(since, today);
  return [{ sales: sales && sales.sales, over: ov && ov.surplus, days: ov && ov.days }];
}
function cashOverShare(today, get = cashOverRows) {
  if (!Number.isFinite(dayNum(today))) return null;
  let rows = []; try { rows = get(today) || []; } catch { return null; }
  if (!Array.isArray(rows)) rows = [rows];
  const sales = rows.reduce((a, r) => a + (Number(r && r.sales) || 0), 0), over = rows.reduce((a, r) => a + (Number(r && r.over) || 0), 0), days = rows.reduce((a, r) => a + (Number(r && r.days) || 0), 0);
  if (sales < 20000 || over <= 0 || over > sales) return null;
  const pct = (over / sales) * 100;
  if (pct < 1) return null;
  const rs = (n) => "Rs " + Math.round(Number(n) || 0).toLocaleString("en-US");
  const msg = `The cash drawer was over by ${rs(over)} in total over the last 14 days${days ? ` (${days} day${days === 1 ? "" : "s"})` : ""}, ${pct < 10 ? pct.toFixed(1) : Math.round(pct)}% of ${rs(sales)} of sales. More cash than expected, day after day, often means sales taken in cash but not typed in as orders. Look at the Cash drawer page for those days (a cash-in not written down, a forgotten order) and ask who handled the cash.`;
  return pct >= 3 ? bad("cashover", "Cash surplus total", msg) : warn("cashover", "Cash surplus total", msg);
}

// Step 224: closed days where the counted cash is ZERO (or empty-looking) although the system expected at least Rs 1,000, in the last 14 days (before today). Closing the drawer
// with 0 counted is almost always a forgotten count (the box was saved without typing the cash) and it hides the real difference: the day looks like a huge shortage but nobody can tell
// what was really in the drawer. Shows the line from 1 such day (Problem from 3). Shows the 3 latest days (day, expected amount). Returns null when there is none. Reads only.
// `get` (rows of {date, expected, counted}) can be replaced for testing.
const ZERO_COUNT_MIN = 1000;
function zeroCountRows(today) {
  const since = new Date((dayNum(today) - 14) * 864e5).toISOString().slice(0, 10);
  return db.prepare("SELECT date, expected_cash expected, counted_cash counted FROM cash_days WHERE date >= ? AND date < ? AND closed AND counted_cash IS NOT NULL AND counted_cash <= 0 AND expected_cash >= ? ORDER BY date DESC").all(since, today, ZERO_COUNT_MIN);
}
function zeroCountDays(today, get = zeroCountRows) {
  const t = dayNum(today);
  if (!Number.isFinite(t)) return null;
  let rows = []; try { rows = get(today) || []; } catch { return null; }
  if (!Array.isArray(rows)) return null;
  const seen = new Set();
  rows = rows.filter((r) => {
    if (!r || !Number.isFinite(dayNum(r.date)) || seen.has(r.date)) return false;
    const age = t - dayNum(r.date);
    if (age < 1 || age > 14) return false;
    if (r.counted === null || r.counted === undefined || r.counted === "" || !(Number(r.counted) <= 0)) return false;
    if (!(Number(r.expected) >= ZERO_COUNT_MIN)) return false;
    seen.add(r.date); return true;
  }).sort((a, b) => dayNum(b.date) - dayNum(a.date));
  if (!rows.length) return null;
  const rs = (n) => "Rs " + Math.round(Number(n) || 0).toLocaleString("en-US");
  const text = rows.slice(0, 3).map((r) => `${dayText(r.date)} (expected ${rs(r.expected)})`).join(", ") + (rows.length > 3 ? ` (and ${rows.length - 3} more)` : "");
  const msg = `The cash drawer was closed with 0 counted cash on ${rows.length} day${rows.length === 1 ? "" : "s"} in the last 14 days: ${text}. This is usually a count that was not typed in, not a real empty drawer. Open the Cash drawer page for those days and fix the counted cash, otherwise the shortage in the reports is wrong.`;
  return rows.length >= 3 ? bad("zerocount", "Closed with 0 counted", msg) : warn("zerocount", "Closed with 0 counted", msg);
}

// Step 225: orders where the DISCOUNT is MORE than the order total, in the last 7 days (today included, cancelled orders left out). The bill would be below zero, which cannot be a real
// sale: it is a typing mistake (an extra zero in the discount) or a way to put money out of the books. Shows the line from 1 such order (Problem from 3). Shows the 3 biggest
// (order number, discount against total, who, day). Returns null when there is none. Reads only. `get` (rows of {order_no, staff, date, subtotal, discount}) can be replaced for testing.
function overDiscountRows(today) {
  const since = new Date((dayNum(today) - 6) * 864e5).toISOString().slice(0, 10);
  return db.prepare("SELECT order_no, created_by staff, order_date date, subtotal, discount FROM orders WHERE order_date >= ? AND order_date <= ? AND status != 'cancelled' AND COALESCE(discount, 0) > COALESCE(subtotal, 0) ORDER BY COALESCE(discount, 0) - COALESCE(subtotal, 0) DESC").all(since, today);
}
function overDiscounts(today, get = overDiscountRows) {
  const t = dayNum(today);
  if (!Number.isFinite(t)) return null;
  let rows = []; try { rows = get(today) || []; } catch { return null; }
  if (!Array.isArray(rows)) return null;
  rows = rows.filter((r) => r && Number.isFinite(dayNum(r.date)) && t - dayNum(r.date) >= 0 && t - dayNum(r.date) <= 6 && r.status !== "cancelled" && Number(r.discount) > (Number(r.subtotal) || 0))
    .sort((a, b) => (Number(b.discount) - (Number(b.subtotal) || 0)) - (Number(a.discount) - (Number(a.subtotal) || 0)));
  if (!rows.length) return null;
  const rs = (n) => "Rs " + Math.round(Number(n) || 0).toLocaleString("en-US");
  const text = rows.slice(0, 3).map((r) => `#${r.order_no ?? "?"} discount ${rs(r.discount)} on a total of ${rs(r.subtotal)} by ${r.staff || "unknown"}, ${dayText(r.date)}`).join("; ") + (rows.length > 3 ? ` (and ${rows.length - 3} more)` : "");
  const msg = `${rows.length} order${rows.length === 1 ? "" : "s"} in the last 7 days had a discount bigger than the order total: ${text}. A bill cannot be below zero: this is a typing mistake (an extra zero) or money kept out of the books. Open the order and the Activity log and fix it.`;
  return rows.length >= 3 ? bad("overdiscount", "Discount above total", msg) : warn("overdiscount", "Discount above total", msg);
}

// Step 226: TINY orders: in the last 7 days (today included, cancelled orders left out) orders with a total of Rs 1 to Rs 19. No real pizza-shop sale is that small; they are mostly
// test orders (Rs 1, Rs 5) left in the books, which spoil the reports and the order count. Shows the line from 2 such orders (Problem from 5). Shows the 3 latest (order number,
// amount, who, day). Returns null when there are fewer than 2. Reads only. `get` (rows of {order_no, staff, date, subtotal}) can be replaced for testing.
const TINY_ORDER = 20;
function tinyOrderRows(today) {
  const since = new Date((dayNum(today) - 6) * 864e5).toISOString().slice(0, 10);
  return db.prepare("SELECT order_no, created_by staff, order_date date, subtotal FROM orders WHERE order_date >= ? AND order_date <= ? AND status != 'cancelled' AND subtotal >= 1 AND subtotal < ? ORDER BY order_date DESC, id DESC").all(since, today, TINY_ORDER);
}
function tinyOrders(today, get = tinyOrderRows) {
  const t = dayNum(today);
  if (!Number.isFinite(t)) return null;
  let rows = []; try { rows = get(today) || []; } catch { return null; }
  if (!Array.isArray(rows)) return null;
  rows = rows.filter((r) => r && Number.isFinite(dayNum(r.date)) && t - dayNum(r.date) >= 0 && t - dayNum(r.date) <= 6 && r.status !== "cancelled" && Number(r.subtotal) >= 1 && Number(r.subtotal) < TINY_ORDER);
  if (rows.length < 2) return null;
  rows = rows.slice().sort((a, b) => dayNum(b.date) - dayNum(a.date));
  const rs = (n) => "Rs " + Math.round(Number(n) || 0).toLocaleString("en-US");
  const text = rows.slice(0, 3).map((r) => `#${r.order_no ?? "?"} ${rs(r.subtotal)} by ${r.staff || "unknown"}, ${dayText(r.date)}`).join("; ") + (rows.length > 3 ? ` (and ${rows.length - 3} more)` : "");
  const msg = `${rows.length} orders of less than Rs ${TINY_ORDER} in the last 7 days: ${text}. These are mostly test orders left in the books. Cancel them (or keep them only if they were real sales) so the reports and the order count stay right.`;
  return rows.length >= 5 ? bad("tinyorders", "Tiny orders", msg) : warn("tinyorders", "Tiny orders", msg);
}

// Step 227: MONEY entries WITHOUT A NAME: in the last 7 days (today included) cash-ins, cash-outs and refunds that have no staff name on them. The twin of the "Orders without a name" line
// for the money side: nobody can be asked about these entries and the staff money checks cannot see them. Shows the line from 1 such entry (Problem from 3). Shows what they are (counts per kind,
// total amount) and the latest day. Returns null when there is none. Reads only. `get` (rows of {kind: "cash in" | "cash out" | "refund", date, amount}) can be replaced for testing.
function noNameMoneyRows(today) {
  const since = new Date((dayNum(today) - 6) * 864e5).toISOString().slice(0, 10);
  const blank = "(staff IS NULL OR TRIM(staff) = '')";
  const moves = db.prepare(`SELECT CASE WHEN LOWER(kind) LIKE '%out%' THEN 'cash out' ELSE 'cash in' END kind, date, ABS(COALESCE(amount, 0)) amount FROM cash_moves WHERE date >= ? AND date <= ? AND ${blank}`).all(since, today);
  const refs = db.prepare(`SELECT 'refund' kind, date, ABS(COALESCE(amount, 0)) amount FROM refunds WHERE date >= ? AND date <= ? AND ${blank}`).all(since, today);
  return moves.concat(refs);
}
function noNameMoney(today, get = noNameMoneyRows) {
  const t = dayNum(today);
  if (!Number.isFinite(t)) return null;
  let rows = []; try { rows = get(today) || []; } catch { return null; }
  if (!Array.isArray(rows)) return null;
  const kinds = ["cash in", "cash out", "refund"];
  rows = rows.filter((r) => r && kinds.includes(r.kind) && Number.isFinite(dayNum(r.date)) && t - dayNum(r.date) >= 0 && t - dayNum(r.date) <= 6);
  if (!rows.length) return null;
  const rs = (n) => "Rs " + Math.round(Number(n) || 0).toLocaleString("en-US");
  const total = rows.reduce((a, r) => a + (Number(r.amount) || 0), 0);
  const last = rows.map((r) => r.date).sort().pop();
  const parts = kinds.map((k) => [k, rows.filter((r) => r.kind === k).length]).filter(([, n]) => n > 0).map(([k, n]) => `${n} ${k}${n === 1 || k !== "refund" ? "" : "s"}`).join(", ");
  const msg = `${rows.length} money entr${rows.length === 1 ? "y" : "ies"} (${rs(total)}) in the last 7 days ha${rows.length === 1 ? "s" : "ve"} no staff name on ${rows.length === 1 ? "it" : "them"}: ${parts}, the latest on ${dayText(last)}. Nobody can be asked about ${rows.length === 1 ? "it" : "them"} and the staff money checks cannot see ${rows.length === 1 ? "it" : "them"}. Open the Cash drawer page and the Activity log and find out who made ${rows.length === 1 ? "it" : "them"}.`;
  return rows.length >= 3 ? bad("nonamemoney", "Money without a name", msg) : warn("nonamemoney", "Money without a name", msg);
}

// Step 228: the SAME AMOUNT taken OUT and put back IN on the same day: in the last 14 days (today not included) a day on which the same amount of Rs 2,000 or more went out of the drawer as a
// cash-out and came back as a cash-in. Sometimes it is real (money taken for change and returned), but repeated again and again it can hide a shortage or a loan from the drawer. Shows the
// line from 2 such cases (Problem from 5). Shows the 3 latest (day, amount). Returns null when there are fewer than 2. Reads only. `get` (rows of {kind: "in" | "out", date, amount}) can be replaced for testing.
const ROUND_TRIP_MIN = 2000;
function roundTripRows(today) {
  const since = new Date((dayNum(today) - 14) * 864e5).toISOString().slice(0, 10);
  return db.prepare("SELECT CASE WHEN LOWER(kind) LIKE '%out%' THEN 'out' ELSE 'in' END kind, date, ABS(amount) amount FROM cash_moves WHERE date >= ? AND date < ? AND ABS(COALESCE(amount, 0)) >= ?").all(since, today, ROUND_TRIP_MIN);
}
function roundTrips(today, get = roundTripRows) {
  const t = dayNum(today);
  if (!Number.isFinite(t)) return null;
  let rows = []; try { rows = get(today) || []; } catch { return null; }
  if (!Array.isArray(rows)) return null;
  const sides = new Map();
  for (const r of rows) {
    if (!r || (r.kind !== "in" && r.kind !== "out") || !Number.isFinite(dayNum(r.date))) continue;
    const age = t - dayNum(r.date), amount = Math.round(Number(r.amount));
    if (age < 1 || age > 14 || !(amount >= ROUND_TRIP_MIN)) continue;
    const key = r.date + "|" + amount;
    const e = sides.get(key) || { date: r.date, amount, in: false, out: false };
    e[r.kind] = true; sides.set(key, e);
  }
  const hits = [...sides.values()].filter((e) => e.in && e.out).sort((a, b) => dayNum(b.date) - dayNum(a.date) || b.amount - a.amount);
  if (hits.length < 2) return null;
  const rs = (n) => "Rs " + Math.round(Number(n) || 0).toLocaleString("en-US");
  const text = hits.slice(0, 3).map((e) => `${dayText(e.date)} (${rs(e.amount)})`).join(", ") + (hits.length > 3 ? ` (and ${hits.length - 3} more)` : "");
  const msg = `The same amount went out of the drawer and came back in on the same day ${hits.length} times in the last 14 days: ${text}. Sometimes this is real (money taken for change), but when it repeats it can hide a shortage or a loan from the drawer. Open the Cash drawer page for those days and ask what the money was for.`;
  return hits.length >= 5 ? bad("roundtrip", "Money out and back in", msg) : warn("roundtrip", "Money out and back in", msg);
}

// Step 229: money entries of Rs 0: in the last 7 days (today included) cash-ins, cash-outs and refunds whose amount is 0 or empty. Such an entry means nothing in the drawer and is usually a
// slip (the amount was not typed, or a test entry was saved) that makes the entries list and the counts wrong. Shows the line from 2 such entries (Problem from 6). Shows what they are
// (count per kind) and the latest day. Returns null when there are fewer than 2. Reads only. `get` (rows of {kind: "cash in" | "cash out" | "refund", date, amount}) can be replaced for testing.
function zeroMoneyRows(today) {
  const since = new Date((dayNum(today) - 6) * 864e5).toISOString().slice(0, 10);
  const moves = db.prepare("SELECT CASE WHEN LOWER(kind) LIKE '%out%' THEN 'cash out' ELSE 'cash in' END kind, date, amount FROM cash_moves WHERE date >= ? AND date <= ? AND COALESCE(amount, 0) = 0").all(since, today);
  const refs = db.prepare("SELECT 'refund' kind, date, amount FROM refunds WHERE date >= ? AND date <= ? AND COALESCE(amount, 0) = 0").all(since, today);
  return moves.concat(refs);
}
function zeroMoney(today, get = zeroMoneyRows) {
  const t = dayNum(today);
  if (!Number.isFinite(t)) return null;
  let rows = []; try { rows = get(today) || []; } catch { return null; }
  if (!Array.isArray(rows)) return null;
  const kinds = ["cash in", "cash out", "refund"];
  rows = rows.filter((r) => r && kinds.includes(r.kind) && Number.isFinite(dayNum(r.date)) && t - dayNum(r.date) >= 0 && t - dayNum(r.date) <= 6 && !(Math.abs(Number(r.amount) || 0) > 0));
  if (rows.length < 2) return null;
  const last = rows.map((r) => r.date).sort().pop();
  const parts = kinds.map((k) => [k, rows.filter((r) => r.kind === k).length]).filter(([, n]) => n > 0).map(([k, n]) => `${n} ${k}${n === 1 || k !== "refund" ? "" : "s"}`).join(", ");
  const msg = `${rows.length} money entries of Rs 0 in the last 7 days: ${parts}, the latest on ${dayText(last)}. An entry without an amount is usually a slip (the amount was not typed, or a test entry was saved) and makes the lists and counts wrong. Open the Cash drawer page and the Activity log and remove or fix them.`;
  return rows.length >= 6 ? bad("zeromoney", "Money entries of Rs 0", msg) : warn("zeromoney", "Money entries of Rs 0", msg);
}

// Step 230: order BURSTS: in the last 7 days (today included, cancelled orders left out) one staff name that entered 8 or more orders inside 2 minutes. A real counter cannot take orders that
// fast: it means orders were typed in later from paper or memory (so the times and the kitchen/waiting numbers are wrong), or the same order was pushed many times. Shows the line from 1 burst
// (Problem from 3). Shows the 3 latest (who, how many, day). Returns null when there is none. Reads only. `get` (rows of {order_no, staff, created_at, date}, any order) can be replaced for testing.
const BURST_ORDERS = 8, BURST_MS = 2 * 6e4;
function burstRows(today) {
  const since = new Date((dayNum(today) - 6) * 864e5).toISOString().slice(0, 10);
  return db.prepare("SELECT order_no, created_by staff, created_at, order_date date FROM orders WHERE order_date >= ? AND order_date <= ? AND status != 'cancelled' ORDER BY created_at").all(since, today);
}
function orderBursts(today, get = burstRows) {
  const td = dayNum(today);
  if (!Number.isFinite(td)) return null;
  let rows = []; try { rows = get(today) || []; } catch { return null; }
  if (!Array.isArray(rows)) return null;
  const by = new Map();
  for (const r of rows) {
    if (!r || r.status === "cancelled" || !Number.isFinite(Date.parse(r.created_at))) continue;
    const age = td - dayNum(r.date);
    if (!Number.isFinite(age) || age < 0 || age > 6) continue;
    const who = String(r.staff || "").trim() || "unknown", key = who.toLowerCase();
    if (!by.has(key)) by.set(key, { who, list: [] });
    by.get(key).list.push({ ...r, t: Date.parse(r.created_at) });
  }
  const bursts = [];
  for (const { who, list } of by.values()) {
    list.sort((a, b) => a.t - b.t);
    for (let i = 0; i < list.length;) {
      let j = i;
      while (j + 1 < list.length && list[j + 1].t - list[i].t <= BURST_MS) j++;
      if (j - i + 1 >= BURST_ORDERS) { bursts.push({ who, n: j - i + 1, date: list[i].date, t: list[i].t }); i = j + 1; } else i++;
    }
  }
  if (!bursts.length) return null;
  bursts.sort((a, b) => b.t - a.t);
  const text = bursts.slice(0, 3).map((b) => `${b.who} ${b.n} orders, ${dayText(b.date)}`).join("; ") + (bursts.length > 3 ? ` (and ${bursts.length - 3} more)` : "");
  const msg = `${bursts.length} burst${bursts.length === 1 ? "" : "s"} of ${BURST_ORDERS} or more orders inside 2 minutes by one staff name in the last 7 days: ${text}. A counter cannot take orders that fast: they were probably typed in later from paper, or one order was pushed many times. The order times and the waiting numbers of those days are not true. Check those orders with the staff member.`;
  return bursts.length >= 3 ? bad("orderbursts", "Orders entered in a burst", msg) : warn("orderbursts", "Orders entered in a burst", msg);
}

// Step 231: REFUNDS bigger than the SALES of the same day: in the last 7 days before today a day on which the refunds given add up to Rs 1,000 or more and to MORE than that day's sales (orders after discount,
// cancelled orders left out). A refund is for a sale, so refunds above a whole day's sales mean refunds for old days, refunds without a real sale, or sales that were not entered. Days with no sales at all
// are left to the "Money on a day with no orders" line. Shows the line from 1 such day (Problem from 3). Shows the 3 latest days (refunds against sales). Returns null when there is none. Reads only.
// `get` (rows of {date, refunds, sales}) can be replaced for testing.
const REFUND_OVER_MIN = 1000;
function refundOverSalesRows(today) {
  const since = new Date((dayNum(today) - 7) * 864e5).toISOString().slice(0, 10);
  return db.prepare("SELECT r.date date, r.refunds refunds, o.sales sales FROM (SELECT date, SUM(ABS(COALESCE(amount, 0))) refunds FROM refunds WHERE date >= ? AND date < ? GROUP BY date) r JOIN (SELECT order_date date, SUM(COALESCE(subtotal, 0) - COALESCE(discount, 0)) sales FROM orders WHERE order_date >= ? AND order_date < ? AND status != 'cancelled' GROUP BY order_date) o ON o.date = r.date").all(since, today, since, today);
}
function refundsOverSales(today, get = refundOverSalesRows) {
  const t = dayNum(today);
  if (!Number.isFinite(t)) return null;
  let rows = []; try { rows = get(today) || []; } catch { return null; }
  if (!Array.isArray(rows)) return null;
  const seen = new Set();
  rows = rows.filter((r) => {
    if (!r || !Number.isFinite(dayNum(r.date)) || seen.has(r.date)) return false;
    const age = t - dayNum(r.date), ref = Number(r.refunds), sales = Number(r.sales);
    if (age < 1 || age > 7 || !(ref >= REFUND_OVER_MIN) || !(sales > 0) || !(ref > sales)) return false;
    seen.add(r.date); return true;
  }).sort((a, b) => dayNum(b.date) - dayNum(a.date));
  if (!rows.length) return null;
  const rs = (n) => "Rs " + Math.round(Number(n) || 0).toLocaleString("en-US");
  const text = rows.slice(0, 3).map((r) => `${dayText(r.date)} (refunds ${rs(r.refunds)}, sales ${rs(r.sales)})`).join(", ") + (rows.length > 3 ? ` (and ${rows.length - 3} more)` : "");
  const msg = `Refunds were bigger than the whole day's sales on ${rows.length} day${rows.length === 1 ? "" : "s"} in the last 7 days: ${text}. A refund belongs to a sale, so this means refunds for old days, refunds without a real sale, or sales that were not entered. Open the Refunds list and the Activity log for those days.`;
  return rows.length >= 3 ? bad("refundoversales", "Refunds above sales", msg) : warn("refundoversales", "Refunds above sales", msg);
}

// opts.clientNow: the browser's clock (ISO text), to compare with this PC's clock. opts.today: business date (YYYY-MM-DD).
// Step 245: is the POS open for staff on the internet? (Online page). Shown only when it is open, or when tracking links can not be made.
function onlineLine(s) {
  let o = s; if (!o) { try { o = require("./online").settings(); } catch { return null; } }
  if (!o) return null;
  if (o.staff === "all") return warn("online", "Online", "ALL staff can log in from the internet. Keep it only if needed, and give everyone a 6-digit PIN. Online page.");
  if (o.staff === "manager") return ok("online", "Online", "The manager can use the POS from the internet; other staff only on the shop's Wi-Fi. Give the manager a 6-digit PIN.");
  return null;
}
// Step 247: staff still clocked in after 16 hours (forgot to clock out): their hours and salary come out wrong. Check from 1, Problem from 3.
function longShifts(now = Date.now(), rows) {
  let r = rows; if (!r) { try { r = db.prepare("SELECT staff_name, in_at FROM attendance WHERE out_at IS NULL").all(); } catch { return null; } }
  const long = (r || []).filter((x) => x && now - Date.parse(x.in_at) > 16 * 36e5);
  if (!long.length) return null;
  const text = long.slice(0, 4).map((x) => `${x.staff_name} (since ${new Date(x.in_at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })})`).join(", ") + (long.length > 4 ? ` (and ${long.length - 4} more)` : "");
  return (long.length >= 3 ? bad : warn)("attendance", "Forgot to clock out", `Still clocked in after 16 hours: ${text}. Attendance page > fix the time out.`);
}
// Step 238: license / trial line. `st` can be given for testing. Never hidden by check-mute.json.
function licenseLine(st) {
  let s = st; if (!s) { try { s = require("./license").status(); } catch { return null; } }
  if (!s || !s.state) return null;
  const L = "License";
  if (!s.sellerSetup) return bad("license", L, "Licensing is not set up in this copy (license-pub.js missing): keys can not be checked, so after the trial new orders stop. Seller: run pizza-pos-seller/make-key.js init and copy license-pub.js here. " + s.message);
  if (s.clockBack) return bad("license", L, "The PC clock was turned back. Set the right date and time. " + s.message);
  if (!s.canSell) return bad("license", L, s.message + " Home > License.");
  if (s.state === "licensed") return ok("license", L, s.message);
  if (s.state === "trial" && s.daysLeft > 3) return warn("license", L, s.message + " Home > License.");
  return (s.daysLeft <= 3 ? bad : warn)("license", L, s.message + " Home > License.");
}

async function run(opts = {}) {
  const out = [];
  try { const ll = licenseLine(opts.licenseStatus); if (ll) out.push(ll); } catch {}
  try { const ol = onlineLine(); if (ol) out.push(ol); } catch {}
  try { const al = longShifts(opts.now ? Date.parse(opts.now) : Date.now()); if (al) out.push(al); } catch {}
  const now = Date.now();

  // 1. clock (orders, reports and the online backup all depend on it)
  const cn = Date.parse(opts.clientNow || "");
  if (Number.isFinite(cn)) {
    const diff = Math.abs(cn - now), mins = Math.round(diff / 6e4);
    out.push(diff > 15 * 6e4 ? bad("clock", "PC date and time", `The PC clock is ${mins} minutes away from this device. Fix the PC date/time (order numbers, reports and the online backup depend on it).`)
      : diff > 3 * 6e4 ? warn("clock", "PC date and time", `The PC clock is ${mins} minutes away from this device. Check which one is right.`)
      : ok("clock", "PC date and time", `Matches this device. Business date today: ${opts.today || "?"}.`));
  } else out.push(warn("clock", "PC date and time", `Business date today: ${opts.today || "?"}. Open this page on another device to compare the clocks.`));

  const cd = clockVsData(now); if (cd) out.push(cd);

  // 2. menu
  const items = db.prepare("SELECT name FROM menu_items WHERE active = 1").all().map((r) => r.name);
  const real = items.filter((n) => !SAMPLE.has(n));
  out.push(!items.length ? bad("menu", "Menu", "No active menu items. Add items in the Menu editor.")
    : !real.length ? warn("menu", "Menu", `Only the demo items are there (${items.length}). Put in your real items and prices, then hide the demo ones.`)
    : items.some((n) => SAMPLE.has(n)) ? warn("menu", "Menu", `${real.length} of your own items, but demo items (e.g. Fajita, Fries) are still active. Hide them if they are not yours.`)
    : ok("menu", "Menu", `${items.length} active item${items.length === 1 ? "" : "s"}.`));

  // 2b. menu prices (Step 163)
  const mp = menuPrices(); if (mp) out.push(mp);

  // 2c. stock (Step 164)
  const sl = stockLow(); if (sl) out.push(sl);

  // 2d. ingredient costs (Step 167)
  const ic = ingredientCosts(); if (ic) out.push(ic);

  // 2e. menu items without a recipe (Step 168)
  const mr = menuRecipes(); if (mr) out.push(mr);

  // 3. staff
  const staff = db.prepare("SELECT role, COUNT(*) n FROM staff WHERE active = 1 GROUP BY role").all();
  const by = Object.fromEntries(staff.map((r) => [r.role, r.n]));
  const total = staff.reduce((a, r) => a + r.n, 0);
  out.push(!by.manager ? bad("staff", "Staff", "No active manager.")
    : total === 1 ? warn("staff", "Staff", "Only the manager exists. Add the cashier / waiter / kitchen logins in Staff.")
    : !by.cashier ? warn("staff", "Staff", `${total} staff, but no cashier login (only a cashier or manager can take payment).`)
    : ok("staff", "Staff", `${total} active (${["manager", "cashier", "waiter", "kitchen"].filter((r) => by[r]).map((r) => by[r] + " " + r).join(", ")}).`));

  // 3c. no kitchen login (Step 186)
  if (opts.today) { const nk = noKitchenLogin(opts.today); if (nk) out.push(nk); }

  // 3b. too many manager logins (Step 185)
  const mm = manyManagers(); if (mm) out.push(mm);

  // 4. printers (LAN only; a Bluetooth printer is paired on the phone, the server cannot see it)
  const p = printer.load(), lan = [["Kitchen", p.kitchen], ["Bill", p.receipt]].filter(([, c]) => c && String(c.ip || "").trim());
  if (!lan.length) out.push(warn("printers", "Printers", "No LAN printer IP is set. Fine if you use the Android app with a Bluetooth printer; otherwise set it in cashier > Printers."));
  else {
    const res = await Promise.all(lan.map(async ([n, c]) => [n, c, await reach(String(c.ip).trim(), c.port)]));
    const down = res.filter((r) => !r[2]);
    out.push(down.length ? bad("printers", "Printers", down.map(([n, c]) => `${n} printer ${c.ip}:${c.port || 9100} cannot be reached`).join("; ") + ". Check power, cable/Wi-Fi and the IP (use Test kitchen / Test bill in Printers).")
      : ok("printers", "Printers", res.map(([n, c]) => `${n} ${c.ip} reachable`).join(", ") + ". Use Test kitchen / Test bill to see the paper."));
  }

  // 5. local backup
  const bc = backup.load(), files = backup.list();
  if (!bc.enabled) out.push(bad("backup", "Daily backup", "Automatic backup is switched off (cashier > Backup)."));
  else if (!files.length) out.push(warn("backup", "Daily backup", `No backup file yet. It runs daily at ${bc.time}; press Backup now once to be sure.`));
  else {
    const age = now - Date.parse(files[0].modified), bs = backup.state();   // Step 262: every backup is opened and checked when made
    const failed = bs.lastError && bs.lastTry && (!bs.lastOk || bs.lastTry > bs.lastOk);
    if (failed) out.push(bad("backup", "Daily backup", `The last backup FAILED (${ageText(now - Date.parse(bs.lastTry))} ago): ${bs.lastError}. Free some disk space and press Backup now. The last GOOD backup is ${ageText(age)} old.`));
    else if (age > 36 * 36e5) out.push(warn("backup", "Daily backup", `Last backup is ${ageText(age)} old. Is the PC on at ${bc.time}? Press Backup now.`));
    else {
      const ck = bs.lastName === files[0].name && bs.lastCheck ? ` Opened and checked: ${bs.lastCheck.orders} orders, ${bs.lastCheck.staff} staff, ${bs.lastCheck.menu} menu items inside.` : "";
      out.push(ok("backup", "Daily backup", `Last backup ${ageText(age)} ago, ${files.length} kept, daily at ${bc.time}.${ck}`));
    }
  }
  if (bc.extraFolder) {
    let there = false; try { there = fs.statSync(bc.extraFolder).isDirectory(); } catch {}
    const ex = (backup.state() || {}).extra;   // Step 262: did the last copy to the second drive work?
    out.push(!there ? warn("usb", "Second copy folder", `${bc.extraFolder} was not found. Is the USB drive plugged in?`)
      : ex && !ex.ok ? warn("usb", "Second copy folder", `The last copy to ${bc.extraFolder} failed: ${ex.error}. Check the drive and press Backup now.`)
      : ok("usb", "Second copy folder", `${bc.extraFolder} is there.${ex && ex.ok ? " The last backup was copied there and checked." : ""}`));
  } else out.push(warn("usb", "Second copy folder", "No USB / second folder set in Backup. Optional, but a copy outside the PC is safer."));
  const pc = phoneCopy(now); if (pc) out.push(pc);
  const bs = bootStart(); if (bs) out.push(bs);
  const sp = freeSpace(__dirname); if (sp) out.push(sp);
  const su = storageUse(); if (su) out.push(su);
  const up = runningFor(); if (up) out.push(up);
  out.push(errorsLine());   // Step 265
  const ver = version(); if (ver) out.push(ver);
  const lu = lastUpdate(); if (lu) out.push(lu);

  // 6. online copy
  const c = cloud.load();
  let st = {}; try { st = JSON.parse(fs.readFileSync(path.join(__dirname, "cloud-state.json"), "utf8")); } catch {}
  if (!c.enabled) out.push(warn("cloud", "Online backup", "Switched off. If the PC breaks or is stolen, the data goes with it (Online copy page)."));
  else if (!(c.endpoint && c.bucket && c.accessKeyId && c.secretAccessKey)) out.push(bad("cloud", "Online backup", "Switched on but the endpoint, bucket or keys are not filled in."));
  else if (st.lastError && (!st.lastOk || st.lastTry >= st.lastOk)) out.push(bad("cloud", "Online backup", `Last upload failed: ${st.lastError}`));
  else if (!st.lastOk) out.push(warn("cloud", "Online backup", "Set up but nothing uploaded yet. Press Test connection and Upload now."));
  else out.push(ok("cloud", "Online backup", `Last upload ${ageText(now - Date.parse(st.lastOk))} ago${c.passphrase ? "" : " (no passphrase set, so the copies are not encrypted)"}.`));

  // 7. cash drawer today
  if (opts.today) {
    const d = db.prepare("SELECT closed FROM cash_days WHERE date = ?").get(opts.today);
    out.push(!d ? warn("drawer", "Cash drawer", "Today's day is not opened yet (Cash drawer page). Open it before the first sale.") : ok("drawer", "Cash drawer", d.closed ? "Today's day is closed." : "Today's day is open."));
  }

  // 7c. supplier udhaar (Step 165)
  if (opts.today) { const so = supplierOwed(opts.today); if (so) out.push(so); }

  // 7d. stock not counted for a long time (Step 166)
  if (opts.today) { const sc = stockCounted(opts.today); if (sc) out.push(sc); }

  // 7e. rider cash not received (Step 169)
  if (opts.today) { const rc = riderCash(opts.today); if (rc) out.push(rc); }

  // 7f. old bookings never settled (Step 170)
  if (opts.today) { const ob = oldBookings(opts.today); if (ob) out.push(ob); }

  // 7g. cash differences on closed days (Step 171)
  if (opts.today) { const dd = drawerDiffs(opts.today); if (dd) out.push(dd); }

  // 7h. many refunds by one person (Step 172)
  if (opts.today) { const mf = manyRefunds(opts.today); if (mf) out.push(mf); }

  // 7i. big discounts by one person (Step 173)
  if (opts.today) { const hd = heavyDiscounts(opts.today); if (hd) out.push(hd); }

  // 7j. vague cash-outs by one person (Step 174)
  if (opts.today) { const vo = vagueCashOut(opts.today); if (vo) out.push(vo); }

  // 7k. many cancelled orders by one person (Step 175)
  if (opts.today) { const mc = manyCancels(opts.today); if (mc) out.push(mc); }

  // 7l. free orders by one person (Step 176)
  if (opts.today) { const fo = freeOrders(opts.today); if (fo) out.push(fo); }

  // 7m. delivery orders cancelled after going out (Step 177)
  if (opts.today) { const lc = lateCancels(opts.today); if (lc) out.push(lc); }

  // 7n. single big cash-outs (Step 178)
  if (opts.today) { const bo = bigCashOut(opts.today); if (bo) out.push(bo); }

  // 7o. single big refunds (Step 179)
  if (opts.today) { const br = bigRefunds(opts.today); if (br) out.push(br); }

  // 7p. single orders with a big discount (Step 180)
  if (opts.today) { const bd = bigOrderDiscounts(opts.today); if (bd) out.push(bd); }

  // 7q. opened days with no orders (Step 181)
  if (opts.today) { const ed = emptyDays(opts.today); if (ed) out.push(ed); }

  // 7r. yesterday sales far below usual (Step 182)
  if (opts.today) { const sd = salesDrop(opts.today); if (sd) out.push(sd); }

  // 7s. orders with no staff name (Step 183)
  if (opts.today) { const nn = ordersWithoutName(opts.today); if (nn) out.push(nn); }

  // 7t. single big cash-ins as "Other" (Step 184)
  if (opts.today) { const bi = bigCashIn(opts.today); if (bi) out.push(bi); }

  // 7u. duplicate order numbers (Step 187)
  if (opts.today) { const dn = duplicateOrderNumbers(opts.today); if (dn) out.push(dn); }

  // 7v. very big single orders (Step 188)
  if (opts.today) { const vb = veryBigOrders(opts.today); if (vb) out.push(vb); }

  // 7w. share of cancelled orders (Step 189)
  if (opts.today) { const cr = cancelRate(opts.today); if (cr) out.push(cr); }

  // 7x. share of discounts over the whole shop (Step 190)
  if (opts.today) { const ds = discountShare(opts.today); if (ds) out.push(ds); }

  // 7y. share of refunds over the whole shop (Step 191)
  if (opts.today) { const rsh = refundShare(opts.today); if (rsh) out.push(rsh); }

  // 7z. share of free orders over the whole shop (Step 192)
  if (opts.today) { const fsh = freeShare(opts.today); if (fsh) out.push(fsh); }

  // 7aa. share of vague cash-outs over sales (Step 193)
  if (opts.today) { const osh = otherOutShare(opts.today); if (osh) out.push(osh); }

  // 7ab. share of vague cash-ins over sales (Step 194)
  if (opts.today) { const ish = otherInShare(opts.today); if (ish) out.push(ish); }

  // 7ac. total cash shortage over 14 days (Step 195)
  if (opts.today) { const cs = cashShortShare(opts.today); if (cs) out.push(cs); }

  // 7ad. share of delivery orders cancelled after going out (Step 196)
  if (opts.today) { const lcs = lateCancelShare(opts.today); if (lcs) out.push(lcs); }

  // 7ae. yesterday sales far above usual (Step 197)
  if (opts.today) { const sj = salesJump(opts.today); if (sj) out.push(sj); }

  // 7af. share of orders with a discount (Step 198)
  if (opts.today) { const dor = discountedOrders(opts.today); if (dor) out.push(dor); }

  // 7ag. all cash-outs over sales (Step 200)
  if (opts.today) { const aos = allOutShare(opts.today); if (aos) out.push(aos); }

  // 7ah. orders that look entered twice (Step 201)
  if (opts.today) { const de = doubleEntries(opts.today); if (de) out.push(de); }

  // 7ai. same cash-out amount again and again (Step 202)
  if (opts.today) { const rpo = repeatedCashOut(opts.today); if (rpo) out.push(rpo); }

  // 7aj. same discount amount again and again (Step 203)
  if (opts.today) { const rdc = repeatedDiscount(opts.today); if (rdc) out.push(rdc); }

  // 7ak. same refund amount again and again (Step 204)
  if (opts.today) { const rrf = repeatedRefund(opts.today); if (rrf) out.push(rrf); }

  // 7al. orders taken at odd hours (Step 205)
  if (opts.today) { const oh = oddHourOrders(opts.today); if (oh) out.push(oh); }

  // 7am. days with orders but no cash drawer (Step 206)
  if (opts.today) { const nd = noDrawerDays(opts.today); if (nd) out.push(nd); }

  // 7an. refunds and cash moves with no staff name (Step 207)
  if (opts.today) { const nm = noStaffMoney(opts.today); if (nm) out.push(nm); }

  // 7ao. gaps in the order numbers (Step 208)
  if (opts.today) { const og = orderGaps(opts.today); if (og) out.push(og); }

  // 7ap. the same staff name written in different ways (Step 209)
  if (opts.today) { const ss = staffSpellings(opts.today); if (ss) out.push(ss); }

  // 7aq. drawer counted exactly right every day (Step 210)
  if (opts.today) { const pd = perfectDrawer(opts.today); if (pd) out.push(pd); }

  // 7ar. cancelled orders at odd hours (Step 211)
  if (opts.today) { const oc = oddHourCancels(opts.today); if (oc) out.push(oc); }

  // 7as. nearly all refunds from one person (Step 212)
  if (opts.today) { const rc = refundConcentration(opts.today); if (rc) out.push(rc); }

  // 7at. nearly all cash-outs from one person (Step 213)
  if (opts.today) { const cc = cashOutConcentration(opts.today); if (cc) out.push(cc); }

  // 7au. money on a day with no orders (Step 214)
  if (opts.today) { const mn = moneyNoOrders(opts.today); if (mn) out.push(mn); }

  // 7av. nearly all discounts from one person (Step 215)
  if (opts.today) { const dc = discountConcentration(opts.today); if (dc) out.push(dc); }

  // 7aw. nearly all cancelled orders from one person (Step 216)
  if (opts.today) { const cn = cancelConcentration(opts.today); if (cn) out.push(cn); }

  // 7ax. nearly all cash-ins from one person (Step 217)
  if (opts.today) { const ci = cashInConcentration(opts.today); if (ci) out.push(ci); }

  // 7ay. the same cash difference again and again (Step 218)
  if (opts.today) { const rd = repeatedCashDiff(opts.today); if (rd) out.push(rd); }

  // 7az. orders on the wrong day (Step 219)
  if (opts.today) { const wd = wrongDayOrders(opts.today); if (wd) out.push(wd); }

  // 7ba. expected cash below zero (Step 220)
  if (opts.today) { const ne = negativeExpected(opts.today); if (ne) out.push(ne); }

  // 7bb. big cancelled orders (Step 222)
  if (opts.today) { const bc = bigCancels(opts.today); if (bc) out.push(bc); }

  // 7bc. cash surplus total (Step 223)
  if (opts.today) { const co = cashOverShare(opts.today); if (co) out.push(co); }

  // 5c. closed with 0 counted cash (Step 224)
  if (opts.today) { const zc = zeroCountDays(opts.today); if (zc) out.push(zc); }

  // 5d. discount bigger than the order total (Step 225)
  if (opts.today) { const od = overDiscounts(opts.today); if (od) out.push(od); }

  // 5e. tiny orders, mostly test orders (Step 226)
  if (opts.today) { const to = tinyOrders(opts.today); if (to) out.push(to); }

  // 5f. money entries without a staff name (Step 227)
  if (opts.today) { const nm = noNameMoney(opts.today); if (nm) out.push(nm); }

  // 5g. the same amount out and back in on one day (Step 228)
  if (opts.today) { const rt = roundTrips(opts.today); if (rt) out.push(rt); }

  // 5h. money entries of Rs 0 (Step 229)
  if (opts.today) { const zm = zeroMoney(opts.today); if (zm) out.push(zm); }

  // 5i. orders entered in a burst (Step 230)
  if (opts.today) { const ob = orderBursts(opts.today); if (ob) out.push(ob); }

  // 5j. refunds bigger than the sales of the same day (Step 231)
  if (opts.today) { const ro = refundsOverSales(opts.today); if (ro) out.push(ro); }

  // 7a. earlier days never closed (Step 161)
  if (opts.today) { const ud = unclosedDays(opts.today); if (ud) out.push(ud); }

  // 7b. monthly bills (Step 160): late / due today (also unpaid earlier months, Step 159). Shown only when the manager has written any bills.
  if (opts.today) {
    try {
      const bl = billsMod.list(opts.today);
      if (bl.rows.length) {
        const nm = (x) => `${x.name}${x.earlier ? " " + x.monthLabel : ""}`, open = bl.rows.filter((x) => x.status === "late" || x.status === "due");
        const text = open.slice(0, 4).map((x) => `${nm(x)} ${x.status === "late" ? x.days + " day" + (x.days === 1 ? "" : "s") + " late" : "due today"}`).join("; ") + (open.length > 4 ? ` (and ${open.length - 4} more)` : "");
        const soon = bl.rows.filter((x) => x.status === "upcoming").sort((a, b) => a.days - b.days)[0];
        out.push(!open.length ? ok("bills", "Monthly bills", soon ? `None late. Next: ${soon.name} in ${soon.days} day${soon.days === 1 ? "" : "s"}.` : "None late; all of this month's bills are paid.")
          : open.some((x) => x.status === "late" && x.days > 30) ? bad("bills", "Monthly bills", text + ". Cash drawer page > Monthly bills > Pay.")
          : warn("bills", "Monthly bills", text + ". Cash drawer page > Monthly bills > Pay."));
      }
    } catch (e) { out.push(warn("bills", "Monthly bills", "Could not read the bills: " + e.message)); }
  }

  // 8. database health
  try {
    const r = db.prepare("PRAGMA quick_check").all(), v = r[0] && Object.values(r[0])[0];
    const size = fs.statSync(path.join(__dirname, "pizza.db")).size;
    out.push(v === "ok" ? ok("db", "Database", `Healthy, ${(size / 1048576).toFixed(1)} MB.`) : bad("db", "Database", "The database check found a problem: " + v + ". Restore the latest backup (README, Restore)."));
  } catch (e) { out.push(warn("db", "Database", "Could not run the check: " + e.message)); }

  // 9. orders waiting too long right now (Step 54)
  if (opts.today) {
    const mins = (iso) => Math.round((now - Date.parse(iso)) / 6e4);
    const open = db.prepare(
      `SELECT order_no, type, status, delivery_status, created_at, ready_at, updated_at, out_at FROM orders
       WHERE order_date = ? AND status IN ('new','preparing','ready','served') AND status != 'cancelled'`).all(opts.today);
    const late = [];
    for (const o of open) {
      if (o.delivery_status === "out") { const m = mins(o.out_at || o.updated_at); if (m > 90) late.push({ o, m, why: `out for delivery for ${m} min` }); }
      else if (o.status === "new" || o.status === "preparing") { const m = mins(o.created_at); if (m > 30) late.push({ o, m, why: `still ${o.status === "new" ? "not started" : "being made"} after ${m} min` }); }
      else if (o.status === "ready") { const m = mins(o.ready_at || o.updated_at); if (m > 20) late.push({ o, m, why: `ready for ${m} min, not served${o.type === "delivery" ? " / not sent out" : ""}` }); }
    }
    late.sort((a, b) => b.m - a.m);
    const list = late.slice(0, 5).map((x) => `#${x.o.order_no} ${x.why}`).join("; ") + (late.length > 5 ? ` (and ${late.length - 5} more)` : "");
    out.push(!late.length ? ok("waiting", "Orders waiting", open.length ? `${open.length} open order${open.length === 1 ? "" : "s"}, none waiting too long.` : "No open orders right now.")
      : late.some((x) => x.m > 60) ? bad("waiting", "Orders waiting", list + ". Look at the kitchen screen / delivery board.")
      : warn("waiting", "Orders waiting", list + "."));
  }

  // 9b. orders from earlier days still open (Step 162)
  if (opts.today) { const oo = oldOpenOrders(opts.today); if (oo) out.push(oo); }

  const mu = applyMute(out, loadMuted()); const shown = sortChecks(mu.checks);   // Step 206 (restored): lines switched off in check-mute.json
  return { at: new Date(now).toISOString(), checks: shown, muted: mu.muted, summary: { ok: shown.filter((x) => x.status === "ok").length, warn: shown.filter((x) => x.status === "warn").length, bad: shown.filter((x) => x.status === "bad").length } };
}

module.exports = { run, errorsLine, licenseLine, onlineLine, longShifts, loadMuted, applyMute, unclosedDays, oldOpenOrders, menuPrices, stockLow, supplierOwed, supplierRows, stockCounted, countRows, ingredientCosts, costRows, menuRecipes, recipeRows, riderCash, riderCashRows, oldBookings, oldBookingRows, drawerDiffs, drawerDiffRows, manyRefunds, refundRows, heavyDiscounts, discountRows, vagueCashOut, otherOutRows, manyCancels, cancelRows, freeOrders, freeOrderRows, lateCancels, lateCancelRows, bigCashOut, bigOutRows, bigRefunds, bigRefundRows, bigOrderDiscounts, bigDiscountRows, emptyDays, emptyDayRows, salesDrop, dailySalesRows, ordersWithoutName, noNameRows, bigCashIn, bigInRows, manyManagers, managerCount, noKitchenLogin, kitchenLoginInfo, duplicateOrderNumbers, duplicateOrderRows, veryBigOrders, bigOrderRows, cancelRate, cancelShareRows, discountShare, discountShareRows, refundShare, refundShareRows, freeShare, freeShareRows, otherOutShare, otherOutShareRows, otherInShare, otherInShareRows, cashShortShare, cashShortRows, lateCancelShare, lateCancelShareRows, salesJump, sortChecks, oddHourOrders, oddHourRows, noDrawerDays, noDrawerRows, noStaffMoney, noStaffMoneyRows, orderGaps, orderGapRows, staffSpellings, staffSpellingRows, perfectDrawer, perfectDrawerRows, oddHourCancels, oddCancelRows, refundConcentration, refundConcentrationRows, cashOutConcentration, cashOutConcentrationRows, moneyNoOrders, moneyNoOrdersRows, discountConcentration, discountConcentrationRows, cancelConcentration, cancelConcentrationRows, cashInConcentration, cashInConcentrationRows, repeatedCashDiff, repeatDiffRows, wrongDayOrders, wrongDayRows, negativeExpected, negativeExpectedRows, bigCancels, bigCancelRows, cashOverShare, cashOverRows, zeroCountDays, zeroCountRows, overDiscounts, overDiscountRows, tinyOrders, tinyOrderRows, noNameMoney, noNameMoneyRows, roundTrips, roundTripRows, zeroMoney, zeroMoneyRows, orderBursts, burstRows, refundsOverSales, refundOverSalesRows, repeatedRefund, repeatRefundRows, repeatedDiscount, repeatDiscountRows, repeatedCashOut, repeatOutRows, doubleEntries, doubleEntryRows, allOutShare, allOutShareRows, discountedOrders, discountedOrderRows, reach, phoneCopy, freeSpace, storageUse, runningFor, version, lastUpdate, clockVsData, bootStart };
