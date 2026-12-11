// Step 245: when the POS is reachable from the internet (Cloudflare Tunnel, or any other tunnel / port forward).
// The shop's own Wi-Fi works exactly as before. A request counts as "from the internet" when a tunnel / proxy header is on it
// (Cloudflare, X-Forwarded-For, Forwarded, Tailscale Funnel) or when it comes from a public address. Tailscale (private VPN, 100.64.x.x)
// counts as the shop's own network.
//   Customers from the internet may open ONLY the order tracking page (/track.html + /api/track/<code>).
//   Staff from the internet: off by default. The manager can allow "manager only" or "all staff".
//   Logins from the internet have their own, much stricter lock: 5 wrong PINs from one address = 15 minutes;
//   15 wrong PINs from the internet in all = every internet login waits 30 minutes (a tunnel can hide many attackers behind one address).
const net = require("net");

let getSetting = (k, d) => d, setSetting = () => {}, audit = () => {};
function init(a) { getSetting = a.getSetting; setSetting = a.setSetting; audit = a.audit || audit; }

const PROXY_HEADERS = ["cf-connecting-ip", "x-forwarded-for", "forwarded", "x-real-ip", "tailscale-funnel-request", "true-client-ip"];
function privateIp(ip) {
  let a = String(ip || "").trim().replace(/^::ffff:/i, "");
  if (!a) return true;                       // unknown (tests, odd sockets): the old behaviour
  if (a === "::1" || /^fe80:/i.test(a) || /^f[cd][0-9a-f]{2}:/i.test(a)) return true;
  if (!net.isIPv4(a)) return false;
  const [x, y] = a.split(".").map(Number);
  return x === 10 || x === 127 || (x === 172 && y >= 16 && y <= 31) || (x === 192 && y === 168) || (x === 169 && y === 254) || (x === 100 && y >= 64 && y <= 127);
}
const header = (req, h) => (req.headers && (req.headers[h] || (typeof req.get === "function" ? req.get(h) : undefined))) || "";
function fromInternet(req) {
  if (PROXY_HEADERS.some((h) => header(req, h))) return true;
  const ip = (req.socket && req.socket.remoteAddress) || (req.connection && req.connection.remoteAddress) || "";
  return !privateIp(ip);
}
// the visitor's own address (for the per-address lock); behind Cloudflare that is cf-connecting-ip
function clientIp(req) {
  const cf = header(req, "cf-connecting-ip"); if (cf) return String(cf).trim();
  const xf = header(req, "x-forwarded-for"); if (xf) return String(xf).split(",")[0].trim();
  return (req.socket && req.socket.remoteAddress) || "?";
}

const MODES = ["off", "manager", "all"];
const settings = () => ({
  staff: MODES.includes(getSetting("onlineStaff", "off")) ? getSetting("onlineStaff", "off") : "off",
  publicUrl: String(getSetting("publicUrl", "") || ""),
});
function cleanUrl(u) {
  const s = String(u ?? "").trim().replace(/\/+$/, "");
  if (!s) return "";
  if (!/^https:\/\/[a-z0-9.-]+(:\d+)?(\/[\w\-./]*)?$/i.test(s)) throw Object.assign(new Error("The public address must start with https:// (like https://track.myshop.com)"), { status: 400 });
  return s.slice(0, 120);
}
function save(b) {
  const out = settings();
  if (b.staff !== undefined) { if (!MODES.includes(b.staff)) throw Object.assign(new Error("staff must be off, manager or all"), { status: 400 }); out.staff = b.staff; }
  if (b.publicUrl !== undefined) out.publicUrl = cleanUrl(b.publicUrl);
  setSetting("onlineStaff", out.staff); setSetting("publicUrl", out.publicUrl);
  return out;
}

// what a visitor from the internet may open without the staff switch
const PUBLIC_PATHS = /^\/(track\.html|api\/track\/[A-Za-z0-9]{6,40}|api\/shop|api\/shop\/logo\.png|api\/health|manifest\.json|icon-(192|512)\.png|favicon\.ico|theme\.css|brand\/[a-z0-9-]+\.(png|svg))$/;   // Step 266: the look (no secrets)
const seen = { last: null, blocked: 0, allowed: 0, loginFails: 0 };
function guard(req, res, next) {
  if (!fromInternet(req)) return next();
  const p = String(req.originalUrl || req.url || "").split("?")[0];
  if (PUBLIC_PATHS.test(p)) { seen.allowed++; seen.last = new Date().toISOString(); return next(); }
  if (settings().staff === "off") {
    seen.blocked++; seen.last = new Date().toISOString();
    if (p.startsWith("/api/")) return res.status(403).json({ error: "This POS is not open for staff on the internet. Use the shop's Wi-Fi." });
    res.status(403); res.setHeader && res.setHeader("Content-Type", "text/plain; charset=utf-8");
    return res.send ? res.send("This POS is open on the internet only for order tracking.") : res.end("This POS is open on the internet only for order tracking.");
  }
  seen.allowed++; seen.last = new Date().toISOString();
  next();
}

// ---- strict login lock for the internet ----
const perIp = new Map();      // ip -> { n, until, first }
let wallFails = [], wallUntil = 0;
function loginLock(req, res, next) {
  if (!fromInternet(req)) return next();
  const now = Date.now(), ip = clientIp(req), rec = perIp.get(ip);
  req.clientIp = "net:" + ip;   // the normal PIN lock in auth.js then counts per visitor, not per tunnel (all tunnel traffic looks like 127.0.0.1)
  if (wallUntil > now) return res.status(429).json({ error: `Too many wrong PINs from the internet. Logins from outside the shop are paused for ${Math.ceil((wallUntil - now) / 60000)} minutes.` });
  if (rec && rec.until > now) return res.status(429).json({ error: `Too many wrong PINs. Try again in ${Math.ceil((rec.until - now) / 60000)} minutes.` });
  const json = res.json.bind(res);
  res.json = (body) => {
    const code = res.statusCode || 200;
    if (code === 401) {
      seen.loginFails++;
      const r = perIp.get(ip) && perIp.get(ip).first > now - 15 * 6e4 ? perIp.get(ip) : { n: 0, until: 0, first: now };
      if (++r.n >= 5) { r.until = now + 15 * 6e4; r.n = 0; r.first = now; audit(null, "online.lock", `${ip}: 5 wrong PINs from the internet, 15 minutes`); }
      perIp.set(ip, r);
      wallFails = wallFails.filter((t) => t > now - 60 * 6e4); wallFails.push(now);
      if (wallFails.length >= 15) { wallUntil = now + 30 * 6e4; wallFails = []; audit(null, "online.lock", "15 wrong PINs from the internet in an hour: internet logins paused 30 minutes"); }
    } else if (code < 300) {
      // a staff member allowed only as manager from outside
      if (settings().staff === "manager" && body && body.user && body.user.role !== "manager") { res.statusCode = 403; return json({ error: "From the internet only the manager may log in." }); }
      perIp.delete(ip);
    }
    return json(body);
  };
  next();
}
// after the login wall: a session used from the internet must fit the switch (a cashier's token taken home does not work in "manager" mode)
function roleWall(req, res, next) {
  if (!req.user || !fromInternet(req)) return next();
  const m = settings().staff;
  if (m === "off" || (m === "manager" && req.user.role !== "manager")) return res.status(403).json({ error: m === "off" ? "Not open for staff on the internet" : "From the internet only the manager may use the POS." });
  next();
}
function wsAllowed(req, user) {
  if (!fromInternet(req)) return true;
  const m = settings().staff;
  return m === "all" || (m === "manager" && user && user.role === "manager");
}
const _reset = () => { perIp.clear(); wallFails = []; wallUntil = 0; };   // tests

module.exports = { init, fromInternet, privateIp, clientIp, settings, save, guard, loginLock, roleWall, wsAllowed, seen, PUBLIC_PATHS, _reset };
