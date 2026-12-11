// Step 239: test kit (not a test itself). Runs the REAL server.js inside the test process with a small stand-in for express / ws,
// on a throw-away copy of this folder with its own empty database. Used by test-orderprice.js and later tests.
// const { call, tmp, login } = require("./testkit-server");   call(method, url, body, token) -> { code, body }
const Module = require("module"), path = require("path"), fs = require("fs"), os = require("os");
const SRC = __dirname;
// Step 263: PPOS_TEST_DIR = a fixed folder whose pizza.db is kept between runs (the crash test starts the server again on it)
const tmp = process.env.PPOS_TEST_DIR ? (fs.mkdirSync(process.env.PPOS_TEST_DIR, { recursive: true }), process.env.PPOS_TEST_DIR) : fs.mkdtempSync(path.join(os.tmpdir(), "pos-h-"));
for (const f of fs.readdirSync(SRC)) { const p = path.join(SRC, f); if (fs.statSync(p).isFile() && f.endsWith(".js") && !f.startsWith("test-") && f !== "testkit-server.js") fs.copyFileSync(p, path.join(tmp, f)); }
fs.cpSync(path.join(SRC, "public"), path.join(tmp, "public"), { recursive: true });
// Step 254: start on an OLD shop's database (upgrade test): PPOS_TEST_DB = a pizza.db made by an older version
if (process.env.PPOS_TEST_DB) fs.copyFileSync(process.env.PPOS_TEST_DB, path.join(tmp, "pizza.db"));
function compile(p) { const keys = []; const re = new RegExp("^" + p.replace(/\/:(\w+)/g, (_, k) => { keys.push(k); return "/([^/]+)"; }) + "$"); return { re, keys }; }
function mkRouter() {
  const stack = [];
  const r = (req, res, next) => r.handle(req, res, next);
  const add = (method) => (p, ...fns) => { if (typeof p === "function") { fns.unshift(p); p = null; } stack.push({ method, p, c: p && compile(p), fns }); return r; };
  r.use = (p, ...fns) => { if (typeof p === "function") { fns.unshift(p); p = null; } stack.push({ method: "USE", p, fns }); return r; };
  ["get", "post", "put", "patch", "delete"].forEach((m) => r[m] = add(m.toUpperCase()));
  r.handle = (req, res, done) => {
    let i = 0; const base = req.baseUrl || "";
    const next = (err) => {
      if (err) {   // Step 265: like express, an error goes to the next error handler (a function with 4 arguments)
        while (i < stack.length) { const L = stack[i++]; if (L.method === "USE" && L.fns[0] && L.fns[0].length === 4) { try { return L.fns[0](err, req, res, () => res.status(500).json({ error: String(err.message || err) })); } catch (x) { return res.status(500).json({ error: String(x.message || x) }); } } }
        return res.status(500).json({ error: String(err.message || err) });
      }
      const L = stack[i++]; if (!L) return done && done();
      const url = req.path.slice(base.length) || "/";
      if (L.method === "USE") {
        if (L.p && !(url === L.p || url.startsWith(L.p + "/"))) return next();
        const saved = req.baseUrl; req.baseUrl = base + (L.p || "");
        let j = 0; const run = (e) => { if (e) return next(e); const f = L.fns[j++]; if (!f) { req.baseUrl = saved; return next(); } try { const o = f(req, res, run); if (o && o.catch) o.catch(next); } catch (x) { next(x); } };
        return run();
      }
      if (L.method !== req.method) return next();
      const m = L.c.re.exec(url); if (!m) return next();
      req.params = {}; L.c.keys.forEach((k, n) => req.params[k] = decodeURIComponent(m[n + 1]));
      let j = 0; const run = (e) => { if (e) return next(e); const f = L.fns[j++]; if (!f) return next(); try { const o = f(req, res, run); if (o && o.catch) o.catch(next); } catch (x) { next(x); } };
      run();
    };
    next();
  };
  return r;
}
const express = () => { const a = mkRouter(); a.listen = () => ({}); a.set = () => {}; return a; };
express.Router = mkRouter; express.json = () => (q, s, n) => n(); express.static = () => (q, s, n) => n();
const http = require("http"); const realCreate = http.createServer;
let APP; http.createServer = (app) => { APP = app; return { listen: (...a) => { const cb = a.find((x) => typeof x === "function"); cb && setTimeout(cb, 0); }, on() {}, close(cb) { cb && cb(); }, address: () => ({ port: 0 }) }; };
const fakes = { express, ws: { WebSocketServer: class { constructor() {} on() {} get clients() { return new Set(); } close() {} }, WebSocket: { OPEN: 1 } } };
const orig = Module._load; Module._load = function (req, ...r) { return fakes[req] || orig.call(this, req, ...r); };
process.env.NO_DISCOVERY = "1"; process.env.PORT = "0";
process.chdir(tmp);
const log = console.log; console.log = () => {};
require(path.join(tmp, "server.js"));
console.log = log;
function call(method, url, body, token, extraHeaders) {   // extraHeaders: e.g. { "cf-connecting-ip": "1.2.3.4" } = a request from the internet
  return new Promise((resolve) => {
    const u = new URL(url, "http://x"); const req = { method, url, path: u.pathname, query: Object.fromEntries(u.searchParams), body: body || {}, headers: { ...(extraHeaders || {}), ...(token ? { authorization: "Bearer " + token } : {}) }, get(h) { return this.headers[h.toLowerCase()]; }, ip: "127.0.0.1", socket: { remoteAddress: "127.0.0.1" }, connection: { remoteAddress: "127.0.0.1" } };
    const res = { code: 200, statusCode: 200, status(c) { this.code = this.statusCode = c; return this; }, json(x) { resolve({ code: this.statusCode, body: x }); }, send(x) { resolve({ code: this.statusCode, body: x, type: this._type }); }, set() { return this; }, setHeader() {}, type(t) { this._type = t; return this; }, end(x) { resolve({ code: this.statusCode, body: x }); }, sendFile() { resolve({ code: 200 }); }, attachment() { return this; } };
    APP.handle(req, res, () => resolve({ code: 404 }));
  });
}
async function login(name, pin, role) {   // first call makes the manager (setup); later calls add staff with the manager's token
  if (!login.mgr) { const r = await call("POST", "/api/auth/setup", { name, pin }); login.mgr = r.body.token; return login.mgr; }
  const a = await call("POST", "/api/staff", { name, pin, role }, login.mgr);
  const r = await call("POST", "/api/auth/login", { staff_id: a.body.id, pin }); return r.body.token;
}
// For a browser test: serve the real screens (public/) and the API on a real port. Returns the http server.
function serve(port) {
  const pub = path.join(tmp, "public");
  const types = { ".html": "text/html; charset=utf-8", ".js": "application/javascript", ".json": "application/json", ".png": "image/png", ".css": "text/css" };
  return realCreate((rq, rs) => {
    const u = new URL(rq.url, "http://x");
    if (!u.pathname.startsWith("/api/")) {
      const f = path.join(pub, u.pathname === "/" ? "index.html" : path.normalize(u.pathname).replace(/^([/\\])+/, ""));
      if (!f.startsWith(pub) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { rs.writeHead(404); return rs.end("not found"); }
      rs.writeHead(200, { "Content-Type": types[path.extname(f)] || "application/octet-stream" }); return rs.end(fs.readFileSync(f));
    }
    let data = ""; rq.on("data", (c) => (data += c)); rq.on("end", async () => {
      let body = {}; try { body = data ? JSON.parse(data) : {}; } catch {}
      const tok = String(rq.headers.authorization || "").replace(/^Bearer /, "") || u.searchParams.get("token") || null;
      const fw = {}; for (const h of ["cf-connecting-ip", "x-forwarded-for"]) if (rq.headers[h]) fw[h] = rq.headers[h];
      const r = await call(rq.method, u.pathname + u.search, body, tok, fw);
      if (typeof r.body === "string" && r.type && !/json/.test(r.type)) { rs.writeHead(r.code || 200, { "Content-Type": /\//.test(r.type) ? r.type : "text/plain; charset=utf-8" }); return rs.end(r.body); }   // Step 265: text (support file)
      if (Buffer.isBuffer(r.body)) { rs.writeHead(r.code || 200, { "Content-Type": r.body.subarray(0, 4).toString("hex") === "89504e47" ? "image/png" : "application/octet-stream" }); return rs.end(r.body); }   // Step 264: pictures
      rs.writeHead(r.code || 200, { "Content-Type": "application/json" }); rs.end(JSON.stringify(r.body === undefined ? {} : r.body));
    });
  }).listen(port);
}
module.exports = { call, tmp, login, serve };
