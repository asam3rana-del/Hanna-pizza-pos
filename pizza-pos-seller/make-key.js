// Step 238: SELLER ONLY (Hanna Solutions). Makes license keys for Pizza POS. NEVER copy this folder to a shop.
//
// One time:   node make-key.js init "Hanna Solutions 0300-0000000"
//             -> makes seller-private-key.pem here (keep it secret, keep a copy on a USB stick) and writes
//                ../pizza-pos-server/license-pub.js (the public half + your contact, goes to every shop).
//             If you lose seller-private-key.pem you can not make keys for shops that already have this license-pub.js.
// Each shop:  node make-key.js key ABCD-EFGH-JKLM "Roma Pizza" 2027-11-30      (key that ends on that date)
//             node make-key.js key ABCD-EFGH-JKLM "Roma Pizza" never           (key with no end date)
//             The shop reads its Install ID on Home > License. Every key made is added to keys-issued.csv here.
// Check:      node make-key.js show PPOS1-....                                  (what is inside a key)
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const here = __dirname;
const PRIV = process.env.PPOS_PRIVATE_KEY_FILE || path.join(here, "seller-private-key.pem");
const PUBJS = process.env.PPOS_PUB_JS || path.join(here, "..", "pizza-pos-server", "license-pub.js");
const LOG = process.env.PPOS_KEYS_LOG || path.join(here, "keys-issued.csv");
const PREFIX = "PPOS1-";
const b64u = (buf) => Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64u = (s) => Buffer.from(String(s).replace(/-/g, "+").replace(/_/g, "/"), "base64");
const die = (m) => { console.error("ERROR: " + m); process.exit(1); };
const csv = (v) => /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v);
const [cmd, ...args] = process.argv.slice(2);

if (cmd === "init") {
  const seller = String(args[0] || "").trim().slice(0, 60);
  if (!seller) die('Write your name and phone: node make-key.js init "Hanna Solutions 0300-0000000"');
  if (fs.existsSync(PRIV)) die(`${PRIV} already exists. Not making a new one (old keys would stop working). To only change the contact, edit license-pub.js.`);
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  fs.writeFileSync(PRIV, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
  const pem = publicKey.export({ type: "spki", format: "pem" }).trim();
  fs.writeFileSync(PUBJS, `// Step 238: made by pizza-pos-seller/make-key.js init. The public half of the seller's key: it can only CHECK keys, not make them.\n` +
    `module.exports = {\n  PUBLIC_KEY: ${JSON.stringify(pem + "\n")},\n  SELLER: ${JSON.stringify(seller)},\n};\n`);
  console.log(`Done.\n  Secret (keep, never send): ${PRIV}\n  For every shop:            ${PUBJS}\nRestart the server once so it reads license-pub.js.`);
} else if (cmd === "key") {
  const [id, shop, end] = args;
  if (!/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(String(id || "").toUpperCase())) die('Install ID looks like ABCD-EFGH-JKLM. Usage: node make-key.js key ABCD-EFGH-JKLM "Shop name" 2027-11-30|never');
  if (!String(shop || "").trim()) die("Write the shop name.");
  const e = String(end || "").toLowerCase() === "never" ? null : String(end || "");
  if (e !== null && (!/^\d{4}-\d{2}-\d{2}$/.test(e) || isNaN(Date.parse(e)))) die("End date must be YYYY-MM-DD or never.");
  if (!fs.existsSync(PRIV)) die(`No ${PRIV}. Run init first (once).`);
  let n = 1; try { n = fs.readFileSync(LOG, "utf8").trim().split("\n").length; } catch {}
  const payload = { i: id.toUpperCase(), s: shop.trim().slice(0, 40), e, n, d: new Date().toISOString().slice(0, 10) };
  const p = Buffer.from(JSON.stringify(payload), "utf8");
  const sig = crypto.sign(null, p, crypto.createPrivateKey(fs.readFileSync(PRIV, "utf8")));
  const key = PREFIX + b64u(p) + "." + b64u(sig);
  if (!fs.existsSync(LOG)) fs.writeFileSync(LOG, "no,made_on,install_id,shop,ends,key\n");
  fs.appendFileSync(LOG, [n, payload.d, payload.i, csv(payload.s), e || "never", key].join(",") + "\n");
  console.log(`Key #${n} for ${payload.s} (${payload.i}), ends ${e || "never"}:\n\n${key}\n\nSend it on WhatsApp; the manager pastes it on Home > License.`);
} else if (cmd === "show") {
  const t = String(args[0] || "").replace(/\s+/g, "");
  if (!t.startsWith(PREFIX)) die("Not a Pizza POS key.");
  try { console.log(JSON.parse(unb64u(t.slice(PREFIX.length).split(".")[0]).toString("utf8"))); } catch { die("Damaged key."); }
} else {
  console.log(fs.readFileSync(__filename, "utf8").split("\n").filter((l) => l.startsWith("//")).join("\n"));
}
