// Opens a backup that was downloaded from the cloud:  node ungz.js pizza-2026-10-04_0400-auto.db.gz [passphrase]
// Writes pizza-2026-10-04_0400-auto.db next to it. Works for plain .gz and for encrypted .gz.enc files.
const fs = require("fs");
const path = require("path");
const pack = require("./backup-pack");
const [file, pass] = process.argv.slice(2);
if (!file) { console.log("Usage: node ungz.js <backup file> [passphrase]"); process.exit(1); }
try {
  const out = path.join(path.dirname(file), path.basename(file).replace(/\.gz(\.enc)?$/, ""));
  if (out === file) throw new Error("The file name must end with .gz or .gz.enc");
  if (fs.existsSync(out)) throw new Error(out + " already exists");
  fs.writeFileSync(out, pack.unpack(fs.readFileSync(file), pass || ""));
  console.log("Written: " + out + "\nTo restore: stop the server, copy it over pizza.db, delete pizza.db-wal and pizza.db-shm, start the server.");
} catch (e) { console.error("Cannot open: " + e.message); process.exit(1); }
