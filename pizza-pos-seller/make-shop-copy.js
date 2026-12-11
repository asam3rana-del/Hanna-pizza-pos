// Step 238: SELLER ONLY. Makes a clean copy of the server to give to a NEW shop: ../shop-copy/pizza-pos-server
//   node make-shop-copy.js
// Leaves out: the database (pizza.db), backups, logs, node_modules, printer / backup / cloud settings files (cloud.json has secrets), check-mute.json and this seller folder.
// Refuses when license-pub.js is missing (the shop could never get a working key) or when a private key would be copied.
const fs = require("fs"), path = require("path");
const src = path.join(__dirname, "..", "pizza-pos-server");
const out = path.join(__dirname, "..", "shop-copy", "pizza-pos-server");
const die = (m) => { console.error("ERROR: " + m); process.exit(1); };
if (!fs.existsSync(path.join(src, "server.js"))) die("No pizza-pos-server folder next to this folder.");
if (!fs.existsSync(path.join(src, "license-pub.js"))) die('license-pub.js is missing. Run once: node make-key.js init "Hanna Solutions 03xx-xxxxxxx"');
const SKIP = /^(pizza\.db(-wal|-shm|-journal)?|node_modules|backups|logs|(?:printers|backup|cloud|cloud-state|check-mute)\.json(?:\.bak|\.tmp)?|.*\.pem|keys-issued\.csv|\.git|test-fixtures)$/i;
let n = 0;
function copy(a, b) {
  fs.mkdirSync(b, { recursive: true });
  for (const f of fs.readdirSync(a)) {
    if (SKIP.test(f)) continue;
    const s = path.join(a, f), d = path.join(b, f), st = fs.statSync(s);
    if (st.isDirectory()) copy(s, d);
    else { if (/PRIVATE KEY/.test(fs.readFileSync(s, "latin1").slice(0, 4000))) die("A private key was found in " + s + ". Not copying."); fs.copyFileSync(s, d); n++; }
  }
}
fs.rmSync(path.join(__dirname, "..", "shop-copy"), { recursive: true, force: true });
copy(src, out);
console.log(`Done: ${n} files in ${out}\nZip that folder and give it to the shop. Each shop then sends you its Install ID (Home > License).`);
