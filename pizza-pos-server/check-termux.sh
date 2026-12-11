#!/data/data/com.termux/files/usr/bin/sh
# Step 130: one look at the POS server on this phone (Termux). Run with:  sh check-termux.sh
# Only reads and prints; it changes nothing. Shows: program version, is the start script running, does the server answer,
# the addresses other devices can open, and how old the newest backup is (in backups/ and in Downloads/pizza-pos-backups).
cd "$(dirname "$0")" || exit 1
PORT="${PORT:-3000}"
echo "POS check (this phone)"
echo "----------------------"
[ -f version.txt ] && echo "Program version : $(head -n 1 version.txt)"
PID="$(cat .termux-loop.pid 2>/dev/null)"
if [ -n "$PID" ] && kill -0 "$PID" 2>/dev/null; then
  echo "Start script    : running (pid $PID)"
else
  echo "Start script    : NOT running   -> start it:  sh start-termux.sh"
fi
PORT="$PORT" node - <<'JS'
const http = require("http"), os = require("os"), fs = require("fs"), path = require("path");
const port = Number(process.env.PORT) || 3000;
const age = (ms) => { const m = Math.round(ms / 60000); return m < 90 ? m + " min" : m < 2880 ? Math.round(m / 60) + " hours" : Math.round(m / 1440) + " days"; };
function newest(dir) {
  try {
    let best = null;
    for (const f of fs.readdirSync(dir)) {
      if (!/\.(db|gz|sqlite)$/i.test(f)) continue;
      const t = fs.statSync(path.join(dir, f)).mtimeMs;
      if (!best || t > best.t) best = { f, t };
    }
    return best;
  } catch (e) { return null; }
}
const req = http.get({ host: "127.0.0.1", port, path: "/api/health", timeout: 3000 }, (res) => {
  let b = ""; res.on("data", (d) => b += d); res.on("end", () => {
    let up = ""; try { const j = JSON.parse(b); if (typeof j.uptimeSeconds === "number") up = " (running for " + age(j.uptimeSeconds * 1000) + ")"; } catch (e) {}
    console.log("Server answers  : YES on port " + port + up);
    rest(true);
  });
});
req.on("timeout", () => req.destroy());
req.on("error", () => { console.log("Server answers  : NO   -> sh start-termux.sh  (then wait a few seconds)"); rest(false); });
function rest(on) {
  if (on) {
    const ips = [];
    for (const list of Object.values(os.networkInterfaces())) for (const n of list || []) if (n.family === "IPv4" && !n.internal) ips.push(n.address);
    console.log("This phone      : http://localhost:" + port + "/cashier.html");
    console.log(ips.length ? "Other devices   : " + ips.map((a) => "http://" + a + ":" + port).join("   ") : "Other devices   : no Wi-Fi/hotspot address found");
  }
  const now = Date.now();
  const show = (label, dir) => { const n = newest(dir); console.log(label + ": " + (n ? n.f + " (" + age(now - n.t) + " old)" : "none found")); };
  show("Newest backup   ", path.join(process.cwd(), "backups"));
  const dl = path.join(process.env.HOME || "", "storage", "downloads", "pizza-pos-backups");
  if (fs.existsSync(dl)) show("Copy in Download", dl); else console.log("Copy in Download: folder not made yet  -> sh copy-backup-termux.sh");
}
JS
