// Online copy of the daily backup, kept in any S3-compatible bucket
// (Backblaze B2 has a free 10 GB plan and needs no credit card; Cloudflare R2, AWS S3, Wasabi, MinIO also work).
//
// How it works: after every local backup the file is compressed (gzip), optionally encrypted with a passphrase,
// and uploaded. If there is no internet the upload waits and is retried every 10 minutes. Old online copies are
// deleted after "keepDays". The shop keeps working offline; the cloud is only a safety copy.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const http = require("http");
const https = require("https");
const backup = require("./backup");

const CFG_FILE = path.join(__dirname, "cloud.json");
const STATE_FILE = path.join(__dirname, "cloud-state.json");
const DEFAULTS = {
  enabled: false,
  endpoint: "",          // e.g. s3.us-west-004.backblazeb2.com
  region: "",            // e.g. us-west-004 (taken from the endpoint when it looks like s3.REGION.backblazeb2.com)
  bucket: "",
  accessKeyId: "",
  secretAccessKey: "",
  prefix: "pizza-backups/",
  pathStyle: true,       // https://endpoint/bucket/key  (turn off for providers that need bucket.endpoint)
  keepDays: 60,          // online copies older than this are deleted
  passphrase: ""         // optional: encrypt before upload (without it nobody, including you, can open the copies)
};
// local backup names: pizza-2026-10-04_0400-auto.db  ->  online: <prefix>pizza-2026-10-04_0400-auto.db.gz[.enc]
const LOCAL_RE = backup.NAME_RE;
const CLOUD_RE = /^pizza-(\d{4}-\d{2}-\d{2})_(\d{4})(-auto)?\.db\.gz(\.enc)?$/;

// ---------------- settings ----------------
function load() {
  try { return { ...DEFAULTS, ...require("./safefile").readJson(CFG_FILE) }; }   // Step 263
  catch { return { ...DEFAULTS }; }
}
function normPrefix(p) {
  let s = String(p ?? "").trim().replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/{2,}/g, "/");
  if (s && !s.endsWith("/")) s += "/";
  return s;
}
function save(input) {
  const cur = load(), b = input || {};
  const bucket = String(b.bucket ?? cur.bucket).trim();
  if (bucket && !/^[A-Za-z0-9][A-Za-z0-9._-]{1,61}[A-Za-z0-9]$/.test(bucket)) throw new Error("The bucket name looks wrong (letters, numbers, dots and dashes only)");
  const keep = Math.round(Number(b.keepDays ?? cur.keepDays));
  const next = {
    enabled: b.enabled === undefined ? cur.enabled : !!b.enabled,
    endpoint: String(b.endpoint ?? cur.endpoint).trim().replace(/\/+$/, ""),
    region: String(b.region ?? cur.region).trim(),
    bucket,
    accessKeyId: String(b.accessKeyId ?? cur.accessKeyId).trim().slice(0, 120),
    // an empty secret/passphrase in the form means "keep the one already saved"
    secretAccessKey: b.secretAccessKey ? String(b.secretAccessKey).trim().slice(0, 200) : cur.secretAccessKey,
    prefix: b.prefix === undefined ? cur.prefix : normPrefix(b.prefix),
    pathStyle: b.pathStyle === undefined ? cur.pathStyle : !!b.pathStyle,
    keepDays: keep >= 1 && keep <= 3650 ? keep : cur.keepDays,
    passphrase: b.clearPassphrase ? "" : b.passphrase ? String(b.passphrase).slice(0, 200) : cur.passphrase
  };
  if (next.endpoint) { try { new URL(/^https?:\/\//i.test(next.endpoint) ? next.endpoint : "https://" + next.endpoint); } catch { throw new Error("The endpoint is not a valid address"); } }
  require("./safefile").writeJson(CFG_FILE, next);   // Step 263
  return next;
}
// what the screen may see: never the secret or the passphrase
const publicView = (c) => ({ ...c, secretAccessKey: "", hasSecret: !!c.secretAccessKey, passphrase: "", hasPassphrase: !!c.passphrase });
const ready = (c) => !!(c.endpoint && c.bucket && c.accessKeyId && c.secretAccessKey);

function loadState() {
  try { return require("./safefile").readJson(STATE_FILE); } catch { return { target: "", uploaded: {}, lastOk: null, lastError: null, lastTry: null }; }
}
const saveState = (s) => require("./safefile").writeJson(STATE_FILE, s);   // Step 263
const targetId = (c) => [c.endpoint, c.bucket, c.prefix].join("|");

// ---------------- AWS Signature V4 ----------------
const sha256 = (d) => crypto.createHash("sha256").update(d).digest("hex");
const hmac = (k, d) => crypto.createHmac("sha256", k).update(d).digest();
const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
const encPath = (p) => p.split("/").map(enc).join("/");

// headers: lowercase names -> values (must include host). Returns the Authorization header value.
function sign({ method, path: p, query, headers, payloadHash, accessKeyId, secretAccessKey, region, service = "s3", amzDate }) {
  const day = amzDate.slice(0, 8);
  const q = Object.keys(query || {}).sort().map((k) => enc(k) + "=" + enc(query[k])).join("&");
  const names = Object.keys(headers).map((h) => h.toLowerCase()).sort();
  const canonHeaders = names.map((h) => h + ":" + String(headers[h]).trim().replace(/\s+/g, " ") + "\n").join("");
  const signed = names.join(";");
  const canonical = [method, encPath(p), q, canonHeaders, signed, payloadHash].join("\n");
  const scope = `${day}/${region}/${service}/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256(canonical)].join("\n");
  const key = hmac(hmac(hmac(hmac("AWS4" + secretAccessKey, day), region), service), "aws4_request");
  const signature = crypto.createHmac("sha256", key).update(toSign).digest("hex");
  return { authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signed}, Signature=${signature}`, signature };
}

// ---------------- talking to the bucket ----------------
function endpointOf(c) {
  const u = new URL(/^https?:\/\//i.test(c.endpoint) ? c.endpoint : "https://" + c.endpoint);
  return { proto: u.protocol, hostname: u.hostname, host: u.host, port: u.port };
}
function regionOf(c) {
  if (c.region) return c.region;
  const m = /^s3[.-]([a-z0-9-]+)\.(?:backblazeb2|amazonaws)\.com$/i.exec(endpointOf(c).hostname);
  return m ? m[1] : "";
}
const xmlTag = (x, t) => { const m = new RegExp(`<${t}>([\\s\\S]*?)</${t}>`).exec(x); return m ? m[1] : ""; };
const unxml = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

class CloudError extends Error { constructor(msg, offline = false) { super(msg); this.offline = offline; } }

function friendly(status, text) {
  const code = xmlTag(text, "Code"), msg = unxml(xmlTag(text, "Message"));
  if (code === "SignatureDoesNotMatch") return "The keys or the region do not match. Check Key ID, Application key and Region";
  if (code === "InvalidAccessKeyId") return "The Key ID is not known to this provider";
  if (code === "NoSuchBucket") return "The bucket was not found. Check the bucket name and the endpoint";
  if (code === "RequestTimeTooSkewed") return "The clock of this PC is wrong. Set the correct date and time";
  if (code === "AccessDenied" || status === 403) return "Access denied. The application key needs permission to read, write and delete in this bucket";
  if (status === 301 || status === 307) return "Wrong endpoint or region for this bucket";
  return `The storage answered ${status}${code ? " " + code : ""}${msg ? ": " + msg : ""}`;
}

function raw(c, method, key, { query = {}, body = Buffer.alloc(0), extra = {} } = {}) {
  return new Promise((resolve, reject) => {
    const e = endpointOf(c), region = regionOf(c);
    if (!region) return reject(new CloudError("Region is required (for Backblaze it is part of the endpoint, like us-west-004)"));
    const host = c.pathStyle ? e.host : c.bucket + "." + e.host;
    const p = c.pathStyle ? `/${c.bucket}${key ? "/" + key : ""}` : `/${key || ""}`;
    const amzDate = new Date().toISOString().replace(/[:-]|\.\d{3}/g, "");
    const payloadHash = sha256(body);
    const headers = { host, "x-amz-content-sha256": payloadHash, "x-amz-date": amzDate, ...extra };
    const { authorization } = sign({ method, path: p, query, headers, payloadHash, accessKeyId: c.accessKeyId, secretAccessKey: c.secretAccessKey, region, amzDate });
    const qs = Object.keys(query).sort().map((k) => enc(k) + "=" + enc(query[k])).join("&");
    const mod = e.proto === "http:" ? http : https;
    const req = mod.request({
      method, hostname: c.pathStyle ? e.hostname : c.bucket + "." + e.hostname, port: e.port || undefined, path: encPath(p) + (qs ? "?" + qs : ""),
      headers: { ...headers, authorization, "content-length": body.length }
    }, (res) => {
      const chunks = []; res.on("data", (d) => chunks.push(d));
      res.on("end", () => resolve({ status: res.statusCode, body: Buffer.concat(chunks) }));
    });
    req.setTimeout(45000, () => req.destroy(Object.assign(new Error("timeout"), { code: "ETIMEDOUT" })));
    req.on("error", (err) => reject(new CloudError(
      ["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EHOSTUNREACH", "ENETUNREACH"].includes(err.code)
        ? "No internet connection to the storage. It will be tried again later" : "Connection problem: " + err.message, true)));
    req.write(body); req.end();
  });
}
async function call(c, method, key, opts) {
  const r = await raw(c, method, key, opts);
  if (r.status >= 200 && r.status < 300) return r;
  throw new CloudError(friendly(r.status, r.body.toString("utf8")));
}

const putObject = (c, key, buf) => call(c, "PUT", key, { body: buf, extra: { "content-type": "application/octet-stream" } });
const deleteObject = (c, key) => call(c, "DELETE", key);
const getObject = async (c, key) => (await call(c, "GET", key)).body;
async function listObjects(c, prefix) {
  const out = []; let token = "";
  for (let page = 0; page < 30; page++) {
    const query = { "list-type": "2", prefix, ...(token ? { "continuation-token": token } : {}) };
    const x = (await call(c, "GET", "", { query })).body.toString("utf8");
    for (const m of x.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
      out.push({ key: unxml(xmlTag(m[1], "Key")), size: Number(xmlTag(m[1], "Size")), modified: xmlTag(m[1], "LastModified") });
    }
    if (xmlTag(x, "IsTruncated") !== "true") break;
    token = unxml(xmlTag(x, "NextContinuationToken"));
    if (!token) break;
  }
  return out;
}

// ---------------- compress + optional encryption (backup-pack.js) ----------------
const { encrypt, decrypt, pack, unpack } = require("./backup-pack");
const cloudName = (localName, c) => localName + ".gz" + (c.passphrase ? ".enc" : "");

// ---------------- upload loop ----------------
const dateOf = (name) => { const m = /(\d{4})-(\d{2})-(\d{2})/.exec(name); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null; };
const olderThan = (name, days) => { const d = dateOf(name); if (!d) return false; const lim = new Date(); lim.setHours(0, 0, 0, 0); lim.setDate(lim.getDate() - days); return d < lim; };

function pending(c, st) {
  return backup.list().map((f) => f.name).filter((n) => LOCAL_RE.test(n) && !olderThan(n, c.keepDays) && !st.uploaded[n]);   // newest first (list is sorted)
}

let busy = false;
async function sync() {
  if (busy) return { busy: true };
  busy = true;
  const c = load(); let st = loadState();
  try {
    if (!c.enabled) throw new CloudError("Cloud backup is switched off");
    if (!ready(c)) throw new CloudError("Fill in the endpoint, bucket and keys first");
    if (st.target !== targetId(c)) st = { ...st, target: targetId(c), uploaded: {} };      // new bucket: everything is pending again
    st.lastTry = new Date().toISOString();
    let sent = 0;
    for (const name of pending(c, st).slice(0, 10)) {
      const bytes = pack(fs.readFileSync(path.join(backup.mainDir(backup.load()), name)), c.passphrase);
      await putObject(c, c.prefix + cloudName(name, c), bytes);
      st.uploaded[name] = { at: new Date().toISOString(), size: bytes.length, encrypted: !!c.passphrase };
      sent++; saveState(st);
    }
    let removed = 0, pruneError = null;
    try {                                                    // delete old online copies (only files that look like ours)
      for (const o of await listObjects(c, c.prefix)) {
        const n = o.key.slice(c.prefix.length);
        if (CLOUD_RE.test(n) && olderThan(n, c.keepDays)) { await deleteObject(c, o.key); removed++; }
      }
    } catch (e) { pruneError = e.message; }
    st.lastOk = new Date().toISOString(); st.lastError = pruneError ? "Uploaded, but cleaning old copies failed: " + pruneError : null;
    saveState(st);
    return { sent, removed, pending: pending(c, st).length, error: st.lastError };
  } catch (e) {
    st.lastError = e.message; st.lastTry = new Date().toISOString(); saveState(st);
    return { sent: 0, pending: ready(c) ? pending(c, st).length : 0, error: e.message, offline: !!e.offline };
  } finally { busy = false; }
}

async function test() {
  const c = load();
  if (!ready(c)) throw new CloudError("Fill in the endpoint, bucket and both keys first");
  const key = c.prefix + "connection-test.txt";
  await putObject(c, key, Buffer.from("Pizza POS connection test " + new Date().toISOString()));
  await deleteObject(c, key);
  return { ok: true };
}

async function listRemote() {
  const c = load();
  if (!ready(c)) throw new CloudError("Fill in the endpoint, bucket and both keys first");
  return (await listObjects(c, c.prefix)).map((o) => ({ name: o.key.slice(c.prefix.length), size: o.size, modified: o.modified }))
    .filter((o) => CLOUD_RE.test(o.name)).sort((a, b) => b.name.localeCompare(a.name));
}

// copies one online backup back to this PC as a normal local backup file (restore is then done as usual)
async function fetchToLocal(name) {
  const c = load();
  if (!CLOUD_RE.test(String(name))) throw new CloudError("Invalid backup name");
  const bytes = await getObject(c, c.prefix + name);
  let db;
  try { db = unpack(bytes, c.passphrase); } catch (e) { throw new CloudError(e.message); }
  const localName = name.replace(/\.gz(\.enc)?$/, "");
  const dir = backup.mainDir(backup.load()); fs.mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, localName);
  if (fs.existsSync(dest)) throw new CloudError("This backup is already on this PC");
  fs.writeFileSync(dest, db);
  return { file: localName, size: db.length };
}

function trigger() { if (load().enabled) setImmediate(() => sync().catch((e) => console.error("Cloud backup:", e.message))); }
function start() {
  const tick = () => {
    const c = load();
    if (!c.enabled || !ready(c)) return;
    const st = loadState();
    if (st.target !== targetId(c) || pending(c, st).length) sync().catch((e) => console.error("Cloud backup:", e.message));
  };
  setTimeout(tick, 20 * 1000).unref();
  setInterval(tick, 10 * 60 * 1000).unref();
}

// ---------------- routes (manager only) ----------------
function mount(app, { auth, R }) {
  const guard = (fn) => async (req, res) => {
    try { await fn(req, res); } catch (e) { res.status(e.status || 400).json({ error: e.message }); }
  };
  const summary = () => {
    const c = load(), st = loadState();
    return { config: publicView(c), state: { lastOk: st.lastOk, lastError: st.lastError, lastTry: st.lastTry, uploaded: Object.keys(st.uploaded || {}).length, pending: ready(c) ? pending(c, st.target === targetId(c) ? st : { uploaded: {} }).length : 0 } };
  };
  app.get("/api/cloud", R("manager"), guard((req, res) => res.json(summary())));
  app.put("/api/cloud", R("manager"), guard((req, res) => {
    const before = load(), saved = save(req.body || {});
    auth.audit(req.user, "settings.cloud", `${saved.enabled ? "on" : "off"}, bucket ${saved.bucket || "-"}${before.passphrase !== saved.passphrase ? ", passphrase changed" : ""}`);
    if (saved.enabled && ready(saved)) trigger();
    res.json(summary());
  }));
  app.post("/api/cloud/test", R("manager"), guard(async (req, res) => { await test(); auth.audit(req.user, "cloud.test", "ok"); res.json({ ok: true }); }));
  app.post("/api/cloud/sync", R("manager"), guard(async (req, res) => { const r = await sync(); auth.audit(req.user, "cloud.sync", r.error ? r.error : `${r.sent} uploaded`); res.json({ ...r, ...summary() }); }));
  app.get("/api/cloud/list", R("manager"), guard(async (req, res) => res.json(await listRemote())));
  app.post("/api/cloud/fetch", R("manager"), guard(async (req, res) => {
    const r = await fetchToLocal(req.body?.name); auth.audit(req.user, "cloud.fetch", r.file); res.json(r);
  }));
}

module.exports = { load, save, publicView, sync, test, listRemote, fetchToLocal, trigger, start, mount, sign, pack, unpack, encrypt, decrypt, pending, CLOUD_RE };
