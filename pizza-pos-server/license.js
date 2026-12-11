// Step 238: license key + free trial, all offline (no internet needed).
// Each install has an Install ID. The seller (Hanna Solutions) turns that ID into a key with a private key only the seller has
// (pizza-pos-seller/make-key.js); this program checks the key with the matching public key in license-pub.js.
// Without a valid key the shop gets TRIAL_DAYS of free use. When the trial or the key's end date is over (plus GRACE_DAYS),
// only NEW ORDERS are stopped: everything else (old orders, payments, reports, backup, cash drawer) keeps working, so no data is ever locked.
// Honest limit: the program is plain JavaScript, so someone who can edit code can remove this check. It stops casual copying, not a programmer.
const crypto = require("crypto");
const os = require("os");

const TRIAL_DAYS = 14, GRACE_DAYS = 7, WARN_DAYS = 7, PREFIX = "PPOS1-";
const DAY = 864e5;

let pub = { PUBLIC_KEY: "", SELLER: "" };
try { pub = { ...pub, ...require("./license-pub") }; } catch {}

let store = null;   // { get(key, def), set(key, value) } (auth.getSetting / setSetting); replaceable for testing
function init(s) { store = s; }
function useKeys(k) { pub = { ...pub, ...k }; }   // for testing
const get = (k, d) => (store ? store.get(k, d) : d);
const set = (k, v) => { if (store) store.set(k, v); };

const b64u = (buf) => Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64u = (s) => Buffer.from(String(s).replace(/-/g, "+").replace(/_/g, "/"), "base64");
const ymd = (ms) => new Date(ms).toISOString().slice(0, 10);
const dayNo = (s) => Math.floor(Date.parse(s + "T00:00:00Z") / DAY);

// Install ID: a random seed kept in the database + this computer's name. A restored backup on ANOTHER computer gets a new ID
// (then the old key still works for GRACE_DAYS, so the shop can call for a new key).
function installId(host = os.hostname()) {
  let seed = get("installSeed", "");
  if (!/^[0-9a-f]{16}$/.test(seed)) { seed = crypto.randomBytes(8).toString("hex"); set("installSeed", seed); }
  const h = crypto.createHash("sha256").update(seed + "|" + String(host || "").toLowerCase()).digest();
  const A = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";   // no 0/O/1/I, easy to read on the phone
  let s = ""; for (let i = 0; i < 12; i++) s += A[h[i] % A.length];
  return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8, 12)}`;
}

// Reads a key. Returns { ok, payload } or { ok: false, why }. Does not look at dates or the Install ID.
function readKey(text) {
  const t = String(text || "").replace(/\s+/g, "");
  if (!t.startsWith(PREFIX)) return { ok: false, why: "This is not a Pizza POS key (it should start with PPOS1-)" };
  const [p, s, extra] = t.slice(PREFIX.length).split(".");
  if (!p || !s || extra !== undefined) return { ok: false, why: "The key is cut or has extra text. Copy all of it again." };
  if (!pub.PUBLIC_KEY) return { ok: false, why: "Licensing is not set up in this copy (license-pub.js is missing). Ask the seller." };
  let good = false;
  try { good = crypto.verify(null, unb64u(p), crypto.createPublicKey(pub.PUBLIC_KEY), unb64u(s)); } catch {}
  if (!good) return { ok: false, why: "The key is not right (typing mistake, or it was not made for Pizza POS)." };
  let payload; try { payload = JSON.parse(unb64u(p).toString("utf8")); } catch { return { ok: false, why: "The key is damaged." }; }
  if (!payload || typeof payload.i !== "string" || (payload.e !== null && !/^\d{4}-\d{2}-\d{2}$/.test(payload.e))) return { ok: false, why: "The key is damaged." };
  return { ok: true, payload };
}

// The clock can be turned back to stretch a trial; the latest time ever seen is used instead.
function clockNow(now) {
  const last = Number(get("licenseLastSeen", "0")) || 0;
  if (now > last + 36e5) set("licenseLastSeen", String(now));
  return { at: Math.max(now, last), back: now < last - DAY };
}

function contact() { return pub.SELLER ? ` Call ${pub.SELLER}.` : " Call the seller."; }

// The whole picture. canSell = new orders allowed.
function status(now = Date.now(), host) {
  const id = installId(host), c = clockNow(now), today = ymd(c.at);
  let trialStart = get("trialStart", "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trialStart)) { trialStart = today; set("trialStart", trialStart); }
  const base = { installId: id, sellerSetup: !!pub.PUBLIC_KEY, seller: pub.SELLER || "", clockBack: c.back, today };
  const keyText = get("licenseKey", "");
  const k = keyText ? readKey(keyText) : null;
  if (k && k.ok) {
    const p = k.payload, lic = { ...base, shop: String(p.s || ""), expires: p.e, keyNo: p.n || null, issued: p.d || null };
    if (p.i !== id) {                     // a good key, but for another Install ID (moved to a new PC, or copied)
      let since = get("licenseMovedAt", "");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(since)) { since = today; set("licenseMovedAt", since); }
      const left = GRACE_DAYS - (dayNo(today) - dayNo(since));
      return left > 0
        ? { ...lic, state: "moved", canSell: true, daysLeft: left, message: `The license key is for another computer (${p.i}). It works ${left} more day${left === 1 ? "" : "s"}; send this Install ID ${id} for a new key.${contact()}` }
        : { ...lic, state: "expired", canSell: false, daysLeft: 0, message: `The license key is for another computer (${p.i}), so new orders are stopped. Send this Install ID ${id} for a new key.${contact()}` };
    }
    if (get("licenseMovedAt", "")) set("licenseMovedAt", "");
    if (p.e === null) return { ...lic, state: "licensed", canSell: true, daysLeft: null, message: `Licensed to ${lic.shop || "this shop"} (no end date).` };
    const left = dayNo(p.e) - dayNo(today);      // 0 = last day
    if (left >= 0) return { ...lic, state: left < WARN_DAYS ? "expiring" : "licensed", canSell: true, daysLeft: left,
      message: left < WARN_DAYS ? `The license ends on ${p.e} (${left === 0 ? "today" : left + " day" + (left === 1 ? "" : "s") + " left"}). Get a new key in time.${contact()}` : `Licensed to ${lic.shop || "this shop"} until ${p.e}.` };
    const g = GRACE_DAYS + left + 1;              // left is -1 the day after the end: 7 more days of selling, stops on the 8th
    return g > 0
      ? { ...lic, state: "grace", canSell: true, daysLeft: g, message: `The license ended on ${p.e}. New orders stop in ${g} day${g === 1 ? "" : "s"}.${contact()}` }
      : { ...lic, state: "expired", canSell: false, daysLeft: 0, message: `The license ended on ${p.e}, so new orders are stopped. Old orders, reports and backup still work.${contact()}` };
  }
  const left = TRIAL_DAYS - (dayNo(today) - dayNo(trialStart));
  const bad = k && !k.ok ? ` (The saved key was not accepted: ${k.why})` : "";
  return left > 0
    ? { ...base, state: "trial", canSell: true, daysLeft: left, trialStart, message: `Free trial: ${left} day${left === 1 ? "" : "s"} left. For a license key send this Install ID: ${id}.${contact()}${bad}` }
    : { ...base, state: "expired", canSell: false, daysLeft: 0, trialStart, message: `The free trial is over, so new orders are stopped. Old orders, reports and backup still work. Send this Install ID for a license key: ${id}.${contact()}${bad}` };
}

// Saves a key after checking it is for THIS install. Returns { ok, status } or { ok: false, why }.
function install(text, now = Date.now(), host) {
  const k = readKey(text);
  if (!k.ok) return k;
  const id = installId(host);
  if (k.payload.i !== id) return { ok: false, why: `This key is for Install ID ${k.payload.i}, but this copy is ${id}. Ask for a key for ${id}.` };
  set("licenseKey", String(text).replace(/\s+/g, ""));
  set("licenseMovedAt", "");
  return { ok: true, status: status(now, host) };
}

module.exports = { init, useKeys, installId, readKey, status, install, TRIAL_DAYS, GRACE_DAYS, PREFIX, b64u };
