// Step 259: SELLER ONLY. Makes the offline Setup for a NEW shop (or an update for an old one) on YOUR PC (internet needed here, not at the shop):
//   node make-installer.js            (or double-click make-installer.bat)
// Steps: a clean shop copy (make-shop-copy.js) -> the needed parts (npm install: express, ws) -> Node.js 22 LTS installer for Windows
// (downloaded once from nodejs.org and checked against its SHA-256, kept in node-cache\) -> ..\PizzaPOS-Setup-<version>\ with INSTALL.bat
// and a zip of it. Give the zip to the shop: unzip, double-click INSTALL.bat. The same zip UPDATES a shop that already has Pizza POS.
// Options for testing: --no-npm  --no-node
const fs = require("fs"), path = require("path"), crypto = require("crypto"), { spawnSync } = require("child_process");
const args = process.argv.slice(2), here = __dirname, root = path.join(here, "..");
const die = (m) => { console.error("ERROR: " + m); process.exit(1); };
const step = (m) => console.log("\n== " + m);
(async () => {
  step("1. Clean shop copy");
  const mk = spawnSync(process.execPath, [path.join(here, "make-shop-copy.js")], { stdio: "inherit" });
  if (mk.status !== 0) die("make-shop-copy.js failed (see above).");
  const copy = path.join(root, "shop-copy", "pizza-pos-server");
  const version = fs.readFileSync(path.join(copy, "version.txt"), "utf8").trim().replace(/[^\w.-]+/g, "-");

  step("2. Needed parts (express, ws)");
  if (args.includes("--no-npm")) console.log("   skipped (--no-npm): the shop will need internet once");
  else {
    const cli = path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");   // works on Windows without a shell
    const npmArgs = ["install", "--omit=dev", "--omit=optional", "--no-audit", "--no-fund"];
    const npm = fs.existsSync(cli) ? spawnSync(process.execPath, [cli, ...npmArgs], { cwd: copy, stdio: "inherit" }) : spawnSync("npm", npmArgs, { cwd: copy, stdio: "inherit" });
    if (npm.status !== 0 || !fs.existsSync(path.join(copy, "node_modules", "express"))) die("npm install failed. Is the internet on?");
    try { fs.rmSync(path.join(copy, "package-lock.json")); } catch {}
  }

  step("3. Node.js 22 LTS for Windows (64-bit)");
  let msi = null;
  const cache = path.join(here, "node-cache");
  fs.mkdirSync(cache, { recursive: true });
  if (args.includes("--no-node")) console.log("   skipped (--no-node): the shop must have Node.js 22+ already, or INSTALL.bat opens nodejs.org");
  else {
    const have = fs.readdirSync(cache).filter((f) => /^node-v22\.\d+\.\d+-x64\.msi$/.test(f)).sort().pop();
    try {
      const sums = await (await fetch("https://nodejs.org/dist/latest-v22.x/SHASUMS256.txt")).text();
      const line = sums.split("\n").find((l) => /node-v22\.\d+\.\d+-x64\.msi$/.test(l.trim()));
      if (!line) throw new Error("no Windows installer listed");
      const [sha, name] = line.trim().split(/\s+/);
      const file = path.join(cache, name);
      if (!fs.existsSync(file) || crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex") !== sha) {
        console.log("   downloading " + name + " ...");
        const buf = Buffer.from(await (await fetch("https://nodejs.org/dist/latest-v22.x/" + name)).arrayBuffer());
        if (crypto.createHash("sha256").update(buf).digest("hex") !== sha) throw new Error("download does not match nodejs.org's SHA-256; not used");
        fs.writeFileSync(file, buf);
      }
      msi = file; console.log("   " + name + " (SHA-256 checked)");
    } catch (e) {
      if (have) { msi = path.join(cache, have); console.log(`   could not check nodejs.org (${e.message}); using the copy already here: ${have}`); }
      else die("Could not get Node.js: " + e.message + ". Or put node-v22.x.x-x64.msi from nodejs.org into " + cache);
    }
  }

  step("4. Setup folder and zip");
  const name = "PizzaPOS-Setup-" + version, out = path.join(root, name);
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out);
  fs.renameSync(copy, path.join(out, "pizza-pos-server"));
  fs.rmSync(path.join(root, "shop-copy"), { recursive: true, force: true });
  fs.copyFileSync(path.join(here, "INSTALL.bat"), path.join(out, "INSTALL.bat"));
  if (msi) fs.copyFileSync(msi, path.join(out, path.basename(msi)));
  fs.writeFileSync(path.join(out, "PEHLE-YEH-PARHEIN.txt"), [
    `Pizza POS ${version}: Setup`,
    "",
    "NAYI DUKAAN (pehli dafa):",
    "  1. Yeh zip shop ke computer par kholein (Extract All). Zip ke andar se na chalayein.",
    "  2. INSTALL.bat par double-click. \"Yes\" dabayein (administrator).",
    "  3. Internet ki zarorat nahi. 2-3 minute. Phir browser khud khul jata hai.",
    "  4. Owner ka naam aur PIN banayein > Home > Shop setup > Home > License (Install ID seller ko bhejein).",
    "  Desktop par \"Pizza POS\" ka icon ban jata hai. Computer on hote hi POS khud chal parta hai.",
    "  Phone / tablet: shop ke Wi-Fi par wohi pata jo INSTALL ke aakhir mein likha aata hai (http://192.168.x.x:3000).",
    "",
    "PURANI DUKAAN (update):",
    "  Wohi INSTALL.bat chalayein. Data (orders, menu, staff, settings) waisa hi rehta hai, pehle us ki copy banti hai.",
    "  Masla ho to: C:\\PizzaPOS\\pizza-pos-server mein  node apply-update.js . --undo  (purana program wapas).",
    "",
    "HATANA: C:\\PizzaPOS\\Uninstall Pizza POS.bat (data rakhta hai, jab tak aap DELETE na likhein).",
    ""].join("\r\n"));
  const zip = out + ".zip";
  fs.rmSync(zip, { force: true });
  let z;
  if (process.platform === "win32") z = spawnSync("tar", ["-a", "-c", "-f", zip, name], { cwd: root, stdio: "inherit" });
  if (!z || z.status !== 0) z = spawnSync("zip", ["-qr", zip, name], { cwd: root, stdio: "inherit" });
  if (!z || z.status !== 0) z = spawnSync("powershell", ["-NoProfile", "-Command", `Compress-Archive -Path '${out}' -DestinationPath '${zip}' -Force`], { stdio: "inherit" });
  if (!fs.existsSync(zip)) die("Could not make the zip. The folder is ready: " + out);
  console.log(`\nDONE: ${zip}  (${Math.round(fs.statSync(zip).size / 1048576)} MB)\nGive it to the shop: unzip, double-click INSTALL.bat.`);
})().catch((e) => die(e.stack || String(e)));
