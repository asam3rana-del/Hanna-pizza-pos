// Step 259: Windows installer (run by INSTALL.bat in the Setup folder, as administrator). Works without internet when the Setup
// folder has node_modules (made by the seller's make-installer.bat).
//   node install-windows.js [--target "C:\PizzaPOS"] [--no-start]
// Fresh PC:  copies the program to <target>\pizza-pos-server, makes it start by itself when the PC turns on (no login needed),
//            opens the firewall for phones on the shop Wi-Fi, keeps the PC awake, puts "Pizza POS" on the desktop and Start menu,
//            writes "Uninstall Pizza POS.bat", starts it and opens the browser.
// Already installed: stops the POS, puts the new version in with apply-update.js (data and settings untouched, a safety copy first),
//            starts it again.
// Every Windows command goes through run(); with PPOS_INSTALL_FAKE=1 nothing is run (used by test-installer.js on any OS).
const fs = require("fs"), path = require("path"), os = require("os"), http = require("http"), { spawnSync } = require("child_process");
const FAKE = process.env.PPOS_INSTALL_FAKE === "1";
const PORT = 3000, TASK = "PizzaPOS", RULE = "Pizza POS";
const args = process.argv.slice(2), opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
const src = __dirname;                                            // this (new) pizza-pos-server folder
const base = path.resolve(opt("--target") || process.env.PPOS_TARGET || "C:\\PizzaPOS");
const target = path.join(base, "pizza-pos-server");
const ran = [];
let logFile = null;
const say = (m) => { console.log(m); if (logFile) try { fs.appendFileSync(logFile, m + "\n"); } catch {} };
const die = (m) => { say("\nERROR: " + m); process.exit(1); };
function run(cmd, cmdArgs, { quiet, allowFail } = {}) {
  ran.push([cmd, ...cmdArgs].join(" "));
  if (FAKE) return { status: 0, stdout: "", stderr: "" };
  const r = spawnSync(cmd, cmdArgs, { encoding: "utf8", windowsHide: true, shell: false });
  if (!quiet && r.stdout && r.stdout.trim()) say("  " + r.stdout.trim().split("\n").slice(-3).join("\n  "));
  if (r.status !== 0 && !allowFail) die(`${cmd} ${cmdArgs.join(" ")} failed: ${(r.stderr || r.stdout || "").trim().slice(0, 300)}`);
  return r;
}
const health = () => new Promise((res) => {
  if (FAKE) return res(process.env.PPOS_FAKE_UP === "1");
  const rq = http.get({ host: "127.0.0.1", port: PORT, path: "/api/health", timeout: 1500 }, (r) => { r.resume(); res(r.statusCode === 200); });
  rq.on("error", () => res(false)); rq.on("timeout", () => { rq.destroy(); res(false); });
});
const sleep = (ms) => new Promise((r) => setTimeout(r, FAKE ? 0 : ms));

// files that belong to the shop, never copied from the Setup folder
const SKIP = /^(pizza\.db(-wal|-shm|-journal)?|backups|logs|(?:printers|backup|cloud|cloud-state|check-mute)\.json(?:\.bak|\.tmp)?|installed-version\.txt|update-log\.txt|install-log\.txt|test-fixtures|\.git|.*\.pem|keys-issued\.csv)$/i;
function copyTree(a, b) {
  let n = 0;
  fs.mkdirSync(b, { recursive: true });
  for (const f of fs.readdirSync(a)) {
    if (SKIP.test(f)) continue;
    const s = path.join(a, f), d = path.join(b, f);
    if (fs.statSync(s).isDirectory()) n += copyTree(s, d); else { fs.copyFileSync(s, d); n++; }
  }
  return n;
}
// a Windows .ico that simply holds the PNG (Windows Vista and newer read it)
function pngToIco(png) {
  const h = Buffer.alloc(22);
  h.writeUInt16LE(0, 0); h.writeUInt16LE(1, 2); h.writeUInt16LE(1, 4);
  h.writeUInt8(0, 6); h.writeUInt8(0, 7); h.writeUInt8(0, 8); h.writeUInt8(0, 9);   // 0 = 256 px
  h.writeUInt16LE(1, 10); h.writeUInt16LE(32, 12); h.writeUInt32LE(png.length, 14); h.writeUInt32LE(22, 18);
  return Buffer.concat([h, png]);
}
const urlShortcut = (url, icon) => `[InternetShortcut]\r\nURL=${url}\r\nIconFile=${icon}\r\nIconIndex=0\r\n`;
function lanAddresses() {
  return Object.values(os.networkInterfaces()).flat().filter((n) => n && n.family === "IPv4" && !n.internal).map((n) => n.address);
}

(async () => {
  if (process.platform !== "win32" && !FAKE) die("This installer is for Windows. On Android use the Termux steps in README.md.");
  const major = Number(process.versions.node.split(".")[0]), minor = Number(process.versions.node.split(".")[1]);
  if (!(major > 22 || (major === 22 && minor >= 13))) die(`Node.js ${process.versions.node} is too old. Install Node.js 22 LTS or newer.`);
  if (!fs.existsSync(path.join(src, "server.js"))) die("server.js is missing next to this installer.");
  if (path.resolve(src).toLowerCase() === path.resolve(target).toLowerCase()) die("Run INSTALL.bat from the Setup folder, not from the installed folder.");
  const version = fs.existsSync(path.join(src, "version.txt")) ? fs.readFileSync(path.join(src, "version.txt"), "utf8").trim() : "?";
  const update = fs.existsSync(path.join(target, "server.js"));
  fs.mkdirSync(base, { recursive: true });
  logFile = path.join(base, "install-log.txt");
  say(`\n=== Pizza POS ${version}: ${update ? "UPDATE" : "NEW INSTALL"} in ${target}  (${new Date().toLocaleString()})`);

  if (update) {
    say("1. Stopping the POS...");
    run("schtasks", ["/End", "/TN", TASK], { quiet: true, allowFail: true });
    if (fs.existsSync(path.join(target, "stop-pos.ps1"))) run("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(target, "stop-pos.ps1")], { quiet: true, allowFail: true });
    for (let i = 0; i < 15 && await health(); i++) await sleep(1000);
    if (await health()) die("The POS did not stop. Close its black window (or restart the PC) and run INSTALL.bat again. Nothing was changed.");
    say("2. Putting in the new version (your data and settings stay; a safety copy is made first)...");
    const r = spawnSync(process.execPath, [path.join(src, "apply-update.js"), target], { stdio: "inherit", env: { ...process.env, PORT: String(PORT) } });
    ran.push(`node apply-update.js ${target}`);
    if (r.status !== 0) die("The update did not finish (see above). Your data was not touched.");
    if (fs.existsSync(path.join(src, "node_modules")) && !FAKE) copyTree(path.join(src, "node_modules"), path.join(target, "node_modules"));
  } else {
    say("1. Copying the program...");
    const n = copyTree(src, target);
    say(`   ${n} files.`);
    fs.writeFileSync(path.join(target, "installed-version.txt"), version);
  }

  // Step 267: the Setup (.exe) brings its own Node.js next to the program (Setup\node\node.exe): it is kept in <target>\..\node,
  // so the PC needs nothing else installed. start-pos.bat uses it from there.
  const ownNode = path.join(src, "..", "node");
  if (fs.existsSync(path.join(ownNode, "node.exe"))) {
    say("   Node.js (inside this Setup) -> " + path.join(base, "node"));
    if (!FAKE || process.env.PPOS_FAKE_COPY_NODE === "1") copyTree(ownNode, path.join(base, "node"));
    ran.push("copy node runtime to " + path.join(base, "node"));
  }

  if (!fs.existsSync(path.join(target, "node_modules", "express")) || !fs.existsSync(path.join(target, "node_modules", "ws"))) {
    say("   The needed parts (node_modules) are not in this Setup folder: downloading them now (internet needed this once)...");
    // npm through Node's own npm-cli.js: newer Node refuses to start npm.cmd without a shell on Windows
    const cli = path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
    const npmArgs = ["install", "--omit=dev", "--omit=optional", "--no-audit", "--no-fund", "--prefix", target];
    if (fs.existsSync(cli) && !FAKE) run(process.execPath, [cli, ...npmArgs]); else run("npm", npmArgs);
  }

  say("3. Start by itself when the PC turns on, firewall for phones, PC stays awake...");
  run("schtasks", ["/Create", "/TN", TASK, "/TR", `"${path.join(target, "start-pos.bat")}"`, "/SC", "ONSTART", "/RU", "SYSTEM", "/RL", "HIGHEST", "/F"]);
  run("netsh", ["advfirewall", "firewall", "delete", "rule", `name=${RULE}`], { quiet: true, allowFail: true });
  run("netsh", ["advfirewall", "firewall", "add", "rule", `name=${RULE}`, "dir=in", "action=allow", "protocol=TCP", `localport=${PORT}`, "profile=private,domain"], { quiet: true });
  run("powercfg", ["/change", "standby-timeout-ac", "0"], { quiet: true, allowFail: true });
  run("powercfg", ["/change", "hibernate-timeout-ac", "0"], { quiet: true, allowFail: true });

  say("4. Desktop and Start menu: \"Pizza POS\"...");
  const icon = path.join(target, "pizza-pos.ico");
  try { fs.writeFileSync(icon, pngToIco(fs.readFileSync(path.join(target, "public", "icon-192.png")))); } catch {}
  const pub = process.env.PUBLIC || (FAKE ? path.join(base, "_public") : "C:\\Users\\Public");
  const progData = process.env.ProgramData || (FAKE ? path.join(base, "_programdata") : "C:\\ProgramData");
  const desk = path.join(pub, "Desktop"), menu = path.join(progData, "Microsoft", "Windows", "Start Menu", "Programs", "Pizza POS");
  const shortcuts = [[desk, "Pizza POS.url"], [menu, "Pizza POS.url"]];
  for (const [dir, name] of shortcuts) { try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, name), urlShortcut(`http://localhost:${PORT}/`, icon)); } catch (e) { say("   (could not write " + path.join(dir, name) + ": " + e.message + ")"); } }
  for (const [f, label] of [["check-pos.bat", "Is the POS running"], ["show-log.bat", "POS log"], ["stop-pos.bat", "Stop the POS"]]) {
    try { fs.writeFileSync(path.join(menu, label + ".bat"), `@echo off\r\ncall "${path.join(target, f)}"\r\n`); } catch {}
  }

  // the uninstaller: removes start-up, firewall rule and shortcuts; the data is kept unless the owner types DELETE
  fs.writeFileSync(path.join(base, "Uninstall Pizza POS.bat"), [
    "@echo off",
    "rem Step 259: removes Pizza POS from this PC. Your data (orders, menu, staff) is kept unless you type DELETE.",
    "net session >nul 2>&1",
    `if errorlevel 1 ( powershell -NoProfile -Command "Start-Process -Verb RunAs -FilePath '%~f0'" & exit /b )`,
    `schtasks /End /TN "${TASK}" >nul 2>&1`,
    `schtasks /Delete /TN "${TASK}" /F >nul 2>&1`,
    `powershell -NoProfile -ExecutionPolicy Bypass -File "${path.join(target, "stop-pos.ps1")}" >nul 2>&1`,
    `netsh advfirewall firewall delete rule name="${RULE}" >nul 2>&1`,
    `del "${path.join(desk, "Pizza POS.url")}" >nul 2>&1`,
    `rmdir /s /q "${menu}" >nul 2>&1`,
    "echo Pizza POS is removed from start-up, the firewall and the desktop.",
    `echo Your data is still in "${target}" (pizza.db and the backups folder).`,
    "set /p ANS=Type DELETE to also delete the program AND ALL DATA, or just press Enter to keep it: ",
    `if /i "%ANS%"=="DELETE" ( rmdir /s /q "${target}" & echo Deleted. ) else ( echo Data kept. )`,
    "pause", ""].join("\r\n"));

  if (args.includes("--no-start")) { say("\nInstalled (not started: --no-start)."); return finish(); }
  say("5. Starting the POS...");
  run("schtasks", ["/Run", "/TN", TASK], { quiet: true });
  let up = false;
  for (let i = 0; i < 40 && !(up = await health()); i++) await sleep(1000);
  if (!up) { say("\nThe POS did not answer yet. Wait a minute and open \"Pizza POS\" on the desktop. If it still does not open, run \"POS log\" from the Start menu."); return finish(1); }
  const ips = lanAddresses();
  say(`\nDONE. Pizza POS ${version} is running and will start by itself whenever this PC turns on.`);
  say(`  On this PC:      http://localhost:${PORT}   (desktop icon "Pizza POS")`);
  for (const ip of ips) say(`  Phones / tablets on the shop Wi-Fi:  http://${ip}:${PORT}`);
  if (!update) say("  First time: make the owner's login, then Home > Shop setup, then Home > License (send the Install ID to the seller).");
  if (!args.includes("--no-browser")) run("cmd", ["/c", "start", "", `http://localhost:${PORT}/`], { quiet: true, allowFail: true });   // the .exe has its own "Open" tick box
  finish();
})().catch((e) => die(e.stack || String(e)));

function finish(code) {
  if (FAKE) fs.writeFileSync(path.join(base, "_ran.json"), JSON.stringify(ran, null, 1));
  if (code) process.exitCode = code;
}
