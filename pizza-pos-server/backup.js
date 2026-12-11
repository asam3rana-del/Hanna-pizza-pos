// Automatic daily backup of pizza.db (safe while the server is running) + old-copy cleanup.
const fs = require("fs");
const path = require("path");
const db = require("./db");

const FILE = path.join(__dirname, "backup.json");
const DEFAULTS = {
  enabled: true,
  time: "04:00",        // daily backup time, 24h HH:MM (pick a time the shop is closed)
  keepDays: 14,         // copies older than this are deleted
  folder: "",           // empty = ./backups next to the server
  extraFolder: ""       // optional second copy, e.g. a USB drive: E:\\pizza-backups
};
const NAME_RE = /^pizza-(\d{4}-\d{2}-\d{2})_(\d{4})(-auto)?\.db$/;
const pad = (n) => String(n).padStart(2, "0");
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

function load() {
  try { return { ...DEFAULTS, ...require("./safefile").readJson(FILE) }; }   // Step 263
  catch { return { ...DEFAULTS }; }
}
function save(input) {
  const cur = load();
  const time = /^([01]\d|2[0-3]):[0-5]\d$/.test(input.time) ? input.time : cur.time;
  const keep = Math.round(Number(input.keepDays));
  const next = {
    enabled: input.enabled === undefined ? cur.enabled : !!input.enabled,
    time,
    keepDays: keep >= 1 && keep <= 365 ? keep : cur.keepDays,
    folder: String(input.folder ?? cur.folder).trim(),
    extraFolder: String(input.extraFolder ?? cur.extraFolder).trim()
  };
  require("./safefile").writeJson(FILE, next);   // Step 263
  return next;
}
const mainDir = (cfg) => cfg.folder || path.join(__dirname, "backups");

function list() {
  const dir = mainDir(load());
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((n) => NAME_RE.test(n)).map((n) => {
    const st = fs.statSync(path.join(dir, n));
    return { name: n, size: st.size, modified: st.mtime.toISOString(), auto: n.endsWith("-auto.db") };
  }).sort((a, b) => b.name.localeCompare(a.name));
}

function prune(dir, keepDays) {
  if (!dir || !fs.existsSync(dir)) return 0;
  const limit = new Date(); limit.setHours(0, 0, 0, 0); limit.setDate(limit.getDate() - keepDays);
  let removed = 0;
  for (const n of fs.readdirSync(dir)) {
    const m = NAME_RE.exec(n) || /^pizza-(\d{4}-\d{2}-\d{2})_(\d{4})(-auto)?\.(bad|db\.part)$/.exec(n);   // Step 262: broken / unfinished copies go too
    if (!m) continue;                                   // never touch files that are not ours
    const [y, mo, d] = m[1].split("-").map(Number);
    if (new Date(y, mo - 1, d) < limit) { fs.unlinkSync(path.join(dir, n)); removed++; }
  }
  return removed;
}

// Step 262: every backup is OPENED and checked right after it is made, so a broken copy (disk full, bad USB, power cut) is
// found the same day and not on the day it is needed. The result is kept in the settings ("backupState") for Shop check.
const crypto = require("crypto");
const hashOf = (f) => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
const count = (d, t) => { try { return d.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n; } catch { return null; } };
function verify(file, mustHave = {}) {
  let st;
  try { st = fs.statSync(file); } catch { return { ok: false, error: "the file is missing" }; }
  if (st.size < 4096) return { ok: false, error: `the file is only ${st.size} bytes` };
  const head = Buffer.alloc(16); const fd = fs.openSync(file, "r"); fs.readSync(fd, head, 0, 16, 0); fs.closeSync(fd);
  if (head.toString("latin1") !== "SQLite format 3\u0000") return { ok: false, error: "it is not a database file" };
  let d;
  try {
    d = db.openFile(file);
    const q = d.prepare("PRAGMA quick_check").all().map((r) => Object.values(r)[0]);
    if (q.join() !== "ok") return { ok: false, error: "damaged inside: " + q.slice(0, 2).join("; ") };
    const c = { orders: count(d, "orders"), lines: count(d, "order_items"), staff: count(d, "staff"), menu: count(d, "menu_items") };
    if (c.orders === null || c.staff === null || c.menu === null) return { ok: false, error: "tables are missing" };
    // a brand-new shop (owner not set up yet) has no staff, so its copy is not "missing staff" (Step 268)
    if (!c.staff && !(mustHave.staff === 0)) return { ok: false, error: "no staff inside" };
    if (mustHave.orders != null && c.orders < mustHave.orders) return { ok: false, error: `it has ${c.orders} orders but the shop had ${mustHave.orders}` };
    return { ok: true, ...c, size: st.size };
  } catch (e) { return { ok: false, error: "could not open it: " + e.message }; }
  finally { try { d && d.close(); } catch {} }
}
function state() { try { return JSON.parse(require("./auth").getSetting("backupState", "{}")) || {}; } catch { return {}; } }
function saveState(patch) { try { const s = { ...state(), ...patch }; require("./auth").setSetting("backupState", JSON.stringify(s)); return s; } catch { return null; } }

let running = false;
async function run(auto = false) {
  if (running) throw new Error("A backup is already running");
  running = true;
  const tryAt = new Date().toISOString();
  try {
    const cfg = load(), now = new Date();
    const dir = mainDir(cfg);
    fs.mkdirSync(dir, { recursive: true });
    const name = `pizza-${ymd(now)}_${pad(now.getHours())}${pad(now.getMinutes())}${auto ? "-auto" : ""}.db`;
    const dest = path.join(dir, name);
    const had = { orders: count(db, "orders"), staff: count(db, "staff") };
    // made under a temporary name and only renamed once it passed its check, so a broken copy never replaces a good one
    // (two backups in the same minute have the same name)
    const part = dest + ".part";
    let check = null;
    for (let attempt = 1; attempt <= 2; attempt++) {     // a broken copy is made again once
      await db.backup(part);                            // consistent snapshot even during orders
      check = verify(part, had);
      if (check.ok) break;
    }
    if (!check.ok) {
      try { fs.renameSync(part, dest.replace(/\.db$/, ".bad")); } catch {}   // kept to look at, never listed or restored as a backup
      throw new Error("The backup copy did not pass its check: " + check.error);
    }
    fs.renameSync(part, dest);

    let extra = null;
    if (cfg.extraFolder) {
      try {
        fs.mkdirSync(cfg.extraFolder, { recursive: true });
        const to = path.join(cfg.extraFolder, name);
        fs.copyFileSync(dest, to);
        if (hashOf(to) !== hashOf(dest)) throw new Error("the copy on the second drive is not the same as the backup (bad drive?)");   // Step 262
        prune(cfg.extraFolder, cfg.keepDays);
        extra = { ok: true };
      } catch (e) { extra = { ok: false, error: e.message }; }   // e.g. USB drive not plugged in
    }
    const removed = prune(dir, cfg.keepDays);
    const result = { name, size: fs.statSync(dest).size, removed, extra, checked: { orders: check.orders, lines: check.lines, staff: check.staff, menu: check.menu } };
    saveState({ lastTry: tryAt, lastOk: new Date().toISOString(), lastError: null, lastName: name, lastCheck: result.checked, extra: extra ? { ...extra, at: tryAt } : null });
    try { require("./cloud").trigger(); } catch (e) { /* the online copy is optional and must never break the local backup */ }
    return result;
  } catch (e) {
    saveState({ lastTry: tryAt, lastError: e.message });
    throw e;
  } finally { running = false; }
}

// Runs every minute: if backups are on, the daily time has passed and today's automatic copy
// does not exist yet, make it. This also covers a PC that was switched off at the backup time.
function due() {
  const cfg = load();
  if (!cfg.enabled) return false;
  const now = new Date();
  if (`${pad(now.getHours())}:${pad(now.getMinutes())}` < cfg.time) return false;
  const todayAuto = list().some((f) => f.auto && f.name.startsWith(`pizza-${ymd(now)}_`));
  if (todayAuto) return false;
  // Step 262: after a failed try wait 30 minutes before the next one (a full disk must not be hit every minute)
  const st = state();
  if (st.lastError && st.lastTry && (!st.lastOk || st.lastTry > st.lastOk) && now - new Date(st.lastTry) < 30 * 60 * 1000) return false;
  return true;
}
function start() {
  const tick = () => { if (due()) run(true).then((r) => console.log("Auto backup:", r.name)).catch((e) => console.error("Auto backup failed:", e.message)); };
  setTimeout(tick, 5000);
  setInterval(tick, 60 * 1000);
}

module.exports = { load, save, list, run, start, mainDir, NAME_RE, prune, due, verify, state };
