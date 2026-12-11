// Step 265: the ERROR LIST. Every error the server prints (console.error: a crash, a failed backup, a printer that does not answer,
// a bug in a screen's request) and every error a screen hits in the browser goes into the table error_log, the same error counted
// instead of repeated. The manager sees it on Home > Errors and can make a SUPPORT FILE (text) to send to the seller on WhatsApp:
// version, Install ID, computer, database size, Shop check problems, the error list and the newest log lines. Nothing secret
// (no PINs, keys or customer phone numbers).
const db = require("./db");
db.exec(`CREATE TABLE IF NOT EXISTS error_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT, sig TEXT UNIQUE, source TEXT NOT NULL, message TEXT NOT NULL, detail TEXT,
  page TEXT, staff TEXT, count INTEGER NOT NULL DEFAULT 1, first_at TEXT NOT NULL, last_at TEXT NOT NULL)`);
db.exec("CREATE INDEX IF NOT EXISTS idx_errlog_last ON error_log(last_at)");
const KEEP = 500;
let busy = false;
// phone numbers / long numbers / ids are taken out of the "same error?" key, so one bug is one line however often it happens
const norm = (s) => String(s || "").replace(/\b\d{3,}\b/g, "#").replace(/\/\d+\b/g, "/#").replace(/\s+/g, " ").trim().slice(0, 300);
const hide = (s) => String(s || "").replace(/\b0?3\d{2}[- ]?\d{7}\b/g, "03xx-xxxxxxx").replace(/("?(pin|password|secret|token|passphrase|secretAccessKey)"?\s*[:=]\s*)"?[^",\s}]+/gi, "$1***");
function record({ source = "server", message, detail = "", page = "", staff = "" }) {
  if (busy) return;                                   // an error while saving an error is not saved again (no loop)
  busy = true;
  try {
    const msg = hide(String(message || "Unknown error")).slice(0, 500), now = new Date().toISOString();
    const sig = source + "|" + norm(page).slice(0, 80) + "|" + norm(msg);
    const cur = db.prepare("SELECT id FROM error_log WHERE sig = ?").get(sig);
    if (cur) db.prepare("UPDATE error_log SET count = count + 1, last_at = ?, detail = ?, staff = COALESCE(?, staff) WHERE id = ?").run(now, hide(detail).slice(0, 4000), staff || null, cur.id);
    else db.prepare("INSERT INTO error_log (sig, source, message, detail, page, staff, first_at, last_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(sig, source, msg, hide(detail).slice(0, 4000), String(page || "").slice(0, 120), String(staff || "").slice(0, 40), now, now);
    const n = db.prepare("SELECT COUNT(*) n FROM error_log").get().n;
    if (n > KEEP) db.prepare("DELETE FROM error_log WHERE id IN (SELECT id FROM error_log ORDER BY last_at LIMIT ?)").run(n - KEEP);
  } catch { /* the error list must never break the program */ }
  finally { busy = false; }
}
// from the console.error hook in logs.js: the first line is the message, the rest the detail (stack)
// Node's own notices are not errors of the shop ("SQLite is an experimental feature", "... is deprecated")
const NOT_ERRORS = /ExperimentalWarning|DeprecationWarning|\(Use `node --trace-(warnings|deprecation)/;
function fromConsole(text) {
  const s = String(text || ""); if (!s.trim() || NOT_ERRORS.test(s)) return;
  const lines = s.split("\n");
  record({ source: "server", message: lines[0], detail: lines.slice(1, 12).join("\n") });
}
function list(limit = 200) {
  return db.prepare("SELECT id, source, message, detail, page, staff, count, first_at, last_at FROM error_log ORDER BY last_at DESC LIMIT ?").all(limit);
}
function since(iso) {
  return db.prepare("SELECT COUNT(*) n, COALESCE(SUM(count),0) times FROM error_log WHERE last_at >= ?").get(iso);
}
// browsers: at most 30 reports an hour from one address (a broken page in a loop must not fill the list)
const seenIp = new Map();
// before the login check (server.js): screens report errors here, also the login page and the rider screen
function mountPublic(app, { auth }) {
  app.post("/api/client-error", (req, res) => {
    const ip = String(req.ip || (req.socket && req.socket.remoteAddress) || "?"), hr = Math.floor(Date.now() / 3600000);
    const k = ip + "|" + hr, c = (seenIp.get(k) || 0) + 1; seenIp.set(k, c);
    if (seenIp.size > 1000) seenIp.clear();
    if (c > 30) return res.json({ ok: false, limited: true });
    const b = req.body || {};
    let staff = "";
    try { const tok = String((req.headers && req.headers.authorization) || "").replace(/^Bearer /, ""); const u = tok && auth.verifyToken(tok, { touch: false }); if (u) staff = u.name; } catch {}
    record({ source: "screen", message: String(b.message || "").slice(0, 500), detail: String(b.stack || "").slice(0, 3000), page: String(b.page || "").slice(0, 120), staff });
    res.json({ ok: true });
  });
}
function mount(app, { auth, R, check }) {
  app.get("/api/errors", R("manager"), (req, res) => res.json({ errors: list(), last24: since(new Date(Date.now() - 864e5).toISOString()) }));
  app.delete("/api/errors", R("manager"), (req, res) => { db.exec("DELETE FROM error_log"); auth.audit(req.user, "errors.clear", ""); res.json({ ok: true }); });
  // the support file: plain text, to send on WhatsApp
  app.get("/api/errors/support-file", R("manager"), async (req, res) => {
    const fs = require("fs"), path = require("path"), os = require("os");
    const L = [];
    const v = (() => { try { return fs.readFileSync(path.join(__dirname, "version.txt"), "utf8").trim(); } catch { return "?"; } })();
    let lic = {}; try { lic = require("./license").status(); } catch {}
    let dbSize = 0; try { dbSize = fs.statSync(path.join(__dirname, "pizza.db")).size; } catch {}
    L.push("PIZZA POS SUPPORT FILE", "Made: " + new Date().toString(), "Version: " + v, "Install ID: " + (lic.installId || "?") + "  License: " + (lic.state || "?") + (lic.shop ? " (" + lic.shop + ")" : ""),
      "Computer: " + os.type() + " " + os.release() + " " + os.arch() + ", Node " + process.versions.node + ", " + Math.round(os.totalmem() / 1048576) + " MB memory",
      "Database: " + (dbSize / 1048576).toFixed(1) + " MB, orders: " + db.prepare("SELECT COUNT(*) n FROM orders").get().n + ", running for " + Math.round(process.uptime() / 60) + " min", "");
    try {
      const r = check ? await check() : [], all = Array.isArray(r) ? r : (r && r.checks) || [];
      const probs = all.filter((c) => c.status !== "ok");
      L.push("SHOP CHECK PROBLEMS (" + probs.length + "):", ...probs.map((c) => `  [${c.status.toUpperCase()}] ${c.label}: ${c.detail}`), "");
    } catch (e) { L.push("Shop check could not run: " + e.message, ""); }
    const errs = list(100);
    L.push("ERRORS (" + errs.length + ", newest first):");
    for (const e of errs) L.push(`  ${e.last_at}  x${e.count}  [${e.source}${e.page ? " " + e.page : ""}${e.staff ? " " + e.staff : ""}] ${e.message}`, ...(e.detail ? e.detail.split("\n").slice(0, 4).map((x) => "      " + x) : []));
    L.push("");
    try {
      const dir = require("./logs").DIR, files = fs.readdirSync(dir).filter((f) => /^pos-\d{4}-\d{2}-\d{2}\.log$/.test(f)).sort();
      const last = files.length ? fs.readFileSync(path.join(dir, files[files.length - 1]), "utf8").split("\n").slice(-300) : [];
      L.push("NEWEST LOG LINES (" + (files[files.length - 1] || "none") + "):", ...last.map(hide));
    } catch { L.push("No log file."); }
    const name = `pizza-pos-support-${new Date().toISOString().slice(0, 10)}.txt`;
    res.set("Content-Disposition", `attachment; filename="${name}"`);
    res.type("text/plain; charset=utf-8").send(hide(L.join("\n")));
  });
}
module.exports = { record, fromConsole, list, since, mount, mountPublic, hide, norm };
