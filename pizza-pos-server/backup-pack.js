// Compress + optional encryption of backup files. No database access here, so the restore helper (ungz.js)
// can use it on a fresh PC without creating an empty pizza.db.
const zlib = require("zlib");
const crypto = require("crypto");

const MAGIC = Buffer.from("PZB1");
function encrypt(buf, pass) {
  const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12), key = crypto.scryptSync(pass, salt, 32);
  const c = crypto.createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([c.update(buf), c.final()]);
  return Buffer.concat([MAGIC, salt, iv, body, c.getAuthTag()]);
}
function decrypt(buf, pass) {
  if (buf.length < 48 || !buf.subarray(0, 4).equals(MAGIC)) throw new Error("This file is not an encrypted backup");
  if (!pass) throw new Error("This backup is encrypted. Give the passphrase");
  const key = crypto.scryptSync(pass, buf.subarray(4, 20), 32);
  const d = crypto.createDecipheriv("aes-256-gcm", key, buf.subarray(20, 32));
  d.setAuthTag(buf.subarray(buf.length - 16));
  try { return Buffer.concat([d.update(buf.subarray(32, buf.length - 16)), d.final()]); }
  catch { throw new Error("Wrong passphrase, or the file is damaged"); }
}
const pack = (dbBytes, pass) => { const gz = zlib.gzipSync(dbBytes, { level: 9 }); return pass ? encrypt(gz, pass) : gz; };
const unpack = (bytes, pass) => zlib.gunzipSync(bytes.length > 4 && bytes.subarray(0, 4).equals(MAGIC) ? decrypt(bytes, pass) : bytes);

module.exports = { MAGIC, encrypt, decrypt, pack, unpack };
