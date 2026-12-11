// Step 259: self-test of the Windows installer (install-windows.js) and the seller's Setup maker (../pizza-pos-seller/make-installer.js),
// on throw-away folders. Windows commands are only recorded (PPOS_INSTALL_FAKE=1), so this runs on any OS. Run:  node test-installer.js
const fs = require("fs"), os = require("os"), path = require("path"), crypto = require("crypto"), { spawnSync } = require("child_process");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra).slice(0, 600) : "")); if (!ok) fails++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-inst-"));
const hash = (f) => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
try {
  // a Setup folder: a copy of this program without data (as make-installer makes it)
  const SETUP = path.join(tmp, "Setup", "pizza-pos-server");
  const SKIP = /^(pizza\.db.*|node_modules|backups|logs|printers\.json|backup\.json|cloud\.json|cloud-state\.json|check-mute\.json|test-fixtures|installed-version\.txt|update-log\.txt)$/;
  const copy = (a, b) => { fs.mkdirSync(b, { recursive: true }); for (const f of fs.readdirSync(a)) { if (SKIP.test(f)) continue; const p = path.join(a, f); fs.statSync(p).isDirectory() ? copy(p, path.join(b, f)) : fs.copyFileSync(p, path.join(b, f)); } };
  copy(__dirname, SETUP);
  fs.writeFileSync(path.join(SETUP, "version.txt"), "Step 999");
  fs.writeFileSync(path.join(SETUP, "pizza.db"), "SETUP MUST NOT SHIP DATA");   // even if one slipped in, it must not be copied
  const run = (base, env = {}, extra = []) => spawnSync(process.execPath, [path.join(SETUP, "install-windows.js"), "--target", base, ...extra], { encoding: "utf8", env: { ...process.env, PPOS_INSTALL_FAKE: "1", PUBLIC: path.join(base, "_pub"), ProgramData: path.join(base, "_pd"), ...env } });
  const ranOf = (base) => JSON.parse(fs.readFileSync(path.join(base, "_ran.json"), "utf8"));

  // ---- new install ----
  const A = path.join(tmp, "PizzaPOS"), AT = path.join(A, "pizza-pos-server");
  let r = run(A, { PPOS_FAKE_UP: "1" });
  t("new install finishes", r.status === 0 && /NEW INSTALL/.test(r.stdout) && /DONE\. Pizza POS Step 999 is running/.test(r.stdout), r.stdout.slice(-500) + r.stderr);
  t("program copied, no data copied from the Setup folder", fs.existsSync(path.join(AT, "server.js")) && fs.existsSync(path.join(AT, "public", "cashier.html")) && !fs.existsSync(path.join(AT, "pizza.db")));
  t("installed-version.txt = Step 999; install-log.txt written", fs.readFileSync(path.join(AT, "installed-version.txt"), "utf8") === "Step 999" && /NEW INSTALL/.test(fs.readFileSync(path.join(A, "install-log.txt"), "utf8")));
  const ran = ranOf(A);
  t("starts by itself when the PC turns on (task runs start-pos.bat as SYSTEM)", ran.some((c) => /^schtasks \/Create \/TN PizzaPOS \/TR ".*start-pos\.bat" \/SC ONSTART \/RU SYSTEM/.test(c)), ran);
  t("firewall opened for port 3000 (private network only); PC kept awake", ran.some((c) => /netsh advfirewall firewall add rule name=Pizza POS dir=in action=allow protocol=TCP localport=3000 profile=private,domain/.test(c)) && ran.some((c) => /powercfg \/change standby-timeout-ac 0/.test(c)));
  t("no node_modules in the Setup folder -> npm install into the shop folder (internet once)", ran.some((c) => /^npm install --omit=dev --omit=optional .*--prefix .*pizza-pos-server/.test(c)), ran);
  t("started and the browser opened", ran.some((c) => c === "schtasks /Run /TN PizzaPOS") && ran.some((c) => /cmd \/c start\s+http:\/\/localhost:3000\//.test(c)), ran);
  const desk = path.join(A, "_pub", "Desktop", "Pizza POS.url"), menuDir = path.join(A, "_pd", "Microsoft", "Windows", "Start Menu", "Programs", "Pizza POS");
  t("desktop + Start menu shortcut to http://localhost:3000 with an icon", fs.existsSync(desk) && /URL=http:\/\/localhost:3000\//.test(fs.readFileSync(desk, "utf8")) && fs.existsSync(path.join(menuDir, "Pizza POS.url")) && fs.existsSync(path.join(menuDir, "Is the POS running.bat")));
  const ico = fs.readFileSync(path.join(AT, "pizza-pos.ico")), png = fs.readFileSync(path.join(AT, "public", "icon-192.png"));
  t("pizza-pos.ico is a real .ico holding the PNG", ico.readUInt16LE(2) === 1 && ico.readUInt16LE(4) === 1 && ico.readUInt32LE(14) === png.length && ico.readUInt32LE(18) === 22 && ico.subarray(22).equals(png));
  const un = fs.readFileSync(path.join(A, "Uninstall Pizza POS.bat"), "utf8");
  t("uninstaller: removes task, firewall rule, shortcuts; keeps data unless DELETE typed", /schtasks \/Delete \/TN "PizzaPOS"/.test(un) && /netsh advfirewall firewall delete rule name="Pizza POS"/.test(un) && /if \/i "%ANS%"=="DELETE"/.test(un) && un.includes(AT) && /\r\n/.test(un));
  t("first-time hints printed (owner login, Shop setup, License)", /Shop setup/.test(r.stdout) && /License/.test(r.stdout));

  // ---- server does not answer after start ----
  const N = path.join(tmp, "NoAnswer");
  r = run(N, { PPOS_FAKE_UP: "0" });
  t("POS not answering after start: says what to do, exit code 1", r.status === 1 && /did not answer yet/.test(r.stdout), r.stdout.slice(-300));

  // ---- update of a shop that has data ----
  const B = path.join(tmp, "Shop"), BT = path.join(B, "pizza-pos-server");
  fs.mkdirSync(path.join(BT, "public"), { recursive: true });
  fs.writeFileSync(path.join(BT, "server.js"), "// old\n"); fs.writeFileSync(path.join(BT, "db.js"), "// old\n"); fs.writeFileSync(path.join(BT, "version.txt"), "Step 158");
  fs.copyFileSync(path.join(__dirname, "test-fixtures", "old-step158.db"), path.join(BT, "pizza.db"));
  fs.writeFileSync(path.join(BT, "printers.json"), '{"shopName":"Old Shop"}');
  const before = hash(path.join(BT, "pizza.db"));
  r = run(B, { PPOS_FAKE_UP: "1" });
  t("update refused while the POS keeps running; nothing changed", r.status === 1 && /did not stop/.test(r.stdout) && fs.readFileSync(path.join(BT, "server.js"), "utf8") === "// old\n", r.stdout.slice(-300));
  r = run(B, { PPOS_FAKE_UP: "0" }, ["--no-start"]);
  t("update: stops the POS first, then apply-update puts the new version in", r.status === 0 && /UPDATE/.test(r.stdout) && ranOf(B)[0] === "schtasks /End /TN PizzaPOS" && ranOf(B).some((c) => /apply-update\.js/.test(c)), r.stdout.slice(-400) + r.stderr);
  t("update: program replaced, data and printer settings untouched, safety copy made", hash(path.join(BT, "server.js")) === hash(path.join(SETUP, "server.js")) && hash(path.join(BT, "pizza.db")) === before
    && /Old Shop/.test(fs.readFileSync(path.join(BT, "printers.json"), "utf8")) && fs.readdirSync(path.join(BT, "backups")).some((f) => /^before-update-.*\.db$/.test(f)));
  t("update: installed-version Step 999", fs.readFileSync(path.join(BT, "installed-version.txt"), "utf8") === "Step 999");
  r = spawnSync(process.execPath, [path.join(AT, "install-windows.js"), "--target", A], { encoding: "utf8", env: { ...process.env, PPOS_INSTALL_FAKE: "1" } });
  t("running the installer from the installed folder itself is refused", r.status === 1 && /Setup folder/.test(r.stdout), r.stdout);

  // ---- Step 267: the .exe brings its own Node.js (Setup\node\node.exe) ----
  const SN = path.join(tmp, "Setup", "node"); fs.mkdirSync(SN, { recursive: true }); fs.writeFileSync(path.join(SN, "node.exe"), "MZ fake node"); fs.writeFileSync(path.join(SN, "LICENSE"), "MIT");
  fs.mkdirSync(path.join(SETUP, "node_modules", "express"), { recursive: true }); fs.mkdirSync(path.join(SETUP, "node_modules", "ws"), { recursive: true });
  const C = path.join(tmp, "WithNode");
  r = run(C, { PPOS_FAKE_UP: "1", PPOS_FAKE_COPY_NODE: "1" }, ["--no-browser"]);
  const ranC = ranOf(C);
  t("Setup with its own Node.js: Node.js kept in C:\\PizzaPOS\\node (the PC needs nothing installed)", r.status === 0 && fs.readFileSync(path.join(C, "node", "node.exe"), "utf8") === "MZ fake node" && ranC.some((c) => /copy node runtime/.test(c)), r.stdout.slice(-300));
  t("...and its parts are inside too: no internet (npm) needed", !ranC.some((c) => /npm/.test(c)) && fs.existsSync(path.join(C, "pizza-pos-server", "node_modules", "express")), ranC);
  t("--no-browser: the .exe opens the POS itself (its own tick box), the script does not", !ranC.some((c) => /cmd \/c start/.test(c)));
  const sp = fs.readFileSync(path.join(__dirname, "start-pos.bat"), "utf8");
  t("start-pos.bat uses ..\\node\\node.exe when it is there, else the PC's Node.js; Windows line endings; labels exist",
    /if exist "%~dp0\.\.\\node\\node\.exe" set "NODE=%~dp0\.\.\\node\\node\.exe"/.test(sp) && /"%NODE%" server\.js/.test(sp) && !/[^\r]\n/.test(sp) && [...sp.matchAll(/goto (\w+)/g)].every((m) => new RegExp("^:" + m[1] + "\\r?$", "m").test(sp)));
  const isd = path.join(__dirname, "..", "pizza-pos-seller", "windows-installer");
  if (fs.existsSync(path.join(isd, "hanna-pizza-pos.iss"))) {
    const iss = fs.readFileSync(path.join(isd, "hanna-pizza-pos.iss"), "utf8");
    const refs = [...iss.matchAll(/^(?:SetupIconFile|WizardImageFile|WizardSmallImageFile)=(.+)$/gm)].flatMap((m) => m[1].split(",").map((x) => x.trim()));
    t("Inno Setup script: every picture / icon it uses is there", refs.length === 5 && refs.every((f) => fs.existsSync(path.join(isd, f))), refs);
    t("Inno Setup script: runs install-windows.js with the Node.js inside it, admin, 64-bit, Windows 10+", /payload\\node\\node\.exe/.test(iss) && /install-windows\.js/.test(iss) && /--no-browser/.test(iss) && /PrivilegesRequired=admin/.test(iss) && /MinVersion=10\.0/.test(iss) && /x64compatible/.test(iss));
    t("Inno Setup uninstall: stops it, removes start-up / firewall / icons, KEEPS the data folder", /schtasks\.exe"; Parameters: "\/Delete \/TN PizzaPOS/.test(iss) && /firewall delete rule/.test(iss) && /data .*is still in/i.test(iss) && !/\[UninstallDelete\][^[]*\{app\}/.test(iss));
    const ico = fs.readFileSync(path.join(isd, "setup.ico"));
    t("setup.ico holds 7 sizes (16 to 256)", ico.readUInt16LE(2) === 1 && ico.readUInt16LE(4) === 7);
  }
  const wf = path.join(__dirname, "..", ".github", "workflows", "windows-setup.yml");
  if (fs.existsSync(wf)) {
    const y = fs.readFileSync(wf, "utf8");
    t("build at GitHub: Node.js checked against nodejs.org SHA-256, licence file from the secret, real server started, .exe uploaded",
      /Get-FileHash/.test(y) && /SHASUMS256\.txt/.test(y) && /secrets\.LICENSE_PUB_JS/.test(y) && /api\/health/.test(y) && /ISCC/.test(y) && /upload-artifact/.test(y) && /TRIAL-ONLY/.test(y) && !/\t/.test(y));
  }

  // ---- seller: make-installer (only where the seller folder is next to this one) ----
  const seller = path.join(__dirname, "..", "pizza-pos-seller");
  if (fs.existsSync(path.join(seller, "make-installer.js"))) {
    const Rp = path.join(tmp, "repo");
    copy(__dirname, path.join(Rp, "pizza-pos-server")); copy(seller, path.join(Rp, "pizza-pos-seller"));
    fs.writeFileSync(path.join(Rp, "pizza-pos-server", "pizza.db"), "OWN SHOP DATA");
    fs.writeFileSync(path.join(Rp, "pizza-pos-server", "license-pub.js"), "module.exports = { PUBLIC_KEY: 'test', SELLER: 'test' };\n");   // made by make-key.js init on the seller's PC
    fs.writeFileSync(path.join(Rp, "pizza-pos-seller", "seller-private.pem"), "-----BEGIN PRIVATE KEY-----\nx\n");
    r = spawnSync(process.execPath, [path.join(Rp, "pizza-pos-seller", "make-installer.js"), "--no-npm", "--no-node"], { encoding: "utf8" });
    const ver = fs.readFileSync(path.join(__dirname, "version.txt"), "utf8").trim().replace(/[^\w.-]+/g, "-");
    const out = path.join(Rp, "PizzaPOS-Setup-" + ver);
    t("make-installer: Setup folder + zip made", r.status === 0 && fs.existsSync(out + ".zip") && fs.existsSync(path.join(out, "INSTALL.bat")) && fs.existsSync(path.join(out, "PEHLE-YEH-PARHEIN.txt")), r.stdout.slice(-400) + r.stderr);
    const all = []; const walk = (d) => { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); fs.statSync(p).isDirectory() ? walk(p) : all.push(p); } }; if (fs.existsSync(out)) walk(out);
    t("make-installer: the seller's own data and private key are NOT in it", all.length > 50 && !all.some((f) => /pizza\.db$|\.pem$/.test(f)) && !all.some((f) => /PRIVATE KEY/.test(fs.readFileSync(f, "latin1").slice(0, 4000))) && fs.existsSync(path.join(out, "pizza-pos-server", "install-windows.js")));
    const bat = fs.existsSync(path.join(out, "INSTALL.bat")) ? fs.readFileSync(path.join(out, "INSTALL.bat"), "utf8") : "";
    const gotos = [...bat.matchAll(/goto (\w+)/g)].map((m) => m[1]), labels = new Set([...bat.matchAll(/^:(\w+)/gm)].map((m) => m[1]));
    t("INSTALL.bat: Windows line endings, asks for admin, installs bundled Node quietly, every goto has its label", /\r\n/.test(bat) && !/[^\r]\n/.test(bat) && /Start-Process -Verb RunAs/.test(bat) && /msiexec \/i "%MSI%" \/qn/.test(bat) && gotos.length >= 4 && gotos.every((g) => labels.has(g)) && /install-windows\.js/.test(bat), gotos);
  } else console.log("(seller folder not here: make-installer not tested)");
} catch (e) { t("test ran without crashing", false, String(e && e.stack || e)); }
fs.rmSync(tmp, { recursive: true, force: true });
console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
process.exit(fails ? 1 : 0);
