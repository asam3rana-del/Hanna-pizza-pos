// Step 254: self-test of apply-update.js (putting a new version into a shop's folder) on throw-away folders:
// a "shop" folder with the OLD Step 158 program, its real data (test-fixtures/old-step158.db) and settings; this folder is the new version.
// Run:  node test-update.js
const fs = require("fs"), os = require("os"), path = require("path"), crypto = require("crypto"), net = require("net"), { spawnSync } = require("child_process");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
const hash = (f) => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-upd-"));
(async () => {
  try {
    // the new version (a copy of this folder without data)
    const NEW = path.join(tmp, "new"), SHOP = path.join(tmp, "shop");
    const SKIP = /^(pizza\.db.*|node_modules|backups|logs|printers\.json|backup\.json|cloud\.json|cloud-state\.json|check-mute\.json|license-pub\.js|test-fixtures)$/;
    const copy = (a, b) => { fs.mkdirSync(b, { recursive: true }); for (const f of fs.readdirSync(a)) { if (SKIP.test(f)) continue; const p = path.join(a, f); fs.statSync(p).isDirectory() ? copy(p, path.join(b, f)) : fs.copyFileSync(p, path.join(b, f)); } };
    copy(__dirname, NEW);
    fs.writeFileSync(path.join(NEW, "version.txt"), "Step 999");
    // an old shop: minimal old program files + its data + settings
    fs.mkdirSync(path.join(SHOP, "public"), { recursive: true }); fs.mkdirSync(path.join(SHOP, "backups"));
    fs.writeFileSync(path.join(SHOP, "server.js"), "// old server\n"); fs.writeFileSync(path.join(SHOP, "db.js"), "// old db\n"); fs.writeFileSync(path.join(SHOP, "public", "cashier.html"), "old cashier");
    fs.writeFileSync(path.join(SHOP, "version.txt"), "Step 158");
    fs.copyFileSync(path.join(__dirname, "test-fixtures", "old-step158.db"), path.join(SHOP, "pizza.db"));
    fs.writeFileSync(path.join(SHOP, "printers.json"), JSON.stringify({ shopName: "Minhas Pizza", kitchen: { ip: "192.168.1.50" } }));
    fs.writeFileSync(path.join(SHOP, "license-pub.js"), "module.exports = { PUBLIC_KEY: 'SHOP-OWN', SELLER: 'x' };\n");
    fs.writeFileSync(path.join(SHOP, "backups", "pizza-2026-10-01_0400-auto.db"), "old backup");
    const before = { db: hash(path.join(SHOP, "pizza.db")), printers: hash(path.join(SHOP, "printers.json")), lic: hash(path.join(SHOP, "license-pub.js")) };
    const PORT = String(39000 + Math.floor(Math.random() * 999));
    const run = (...a) => spawnSync(process.execPath, [path.join(NEW, "apply-update.js"), ...a], { encoding: "utf8", env: { ...process.env, PORT } });

    t("no folder given: refused", run().status !== 0);
    t("not a POS folder: refused", /not a Pizza POS folder/.test(run(tmp).stderr));
    t("its own folder: refused", /same folder/.test(run(NEW).stderr));
    const srv = net.createServer().listen(Number(PORT), "127.0.0.1"); await new Promise((r) => srv.on("listening", r));
    const busy = run(SHOP);
    t("server still running: refused, nothing changed", /still running/.test(busy.stderr) && fs.readFileSync(path.join(SHOP, "server.js"), "utf8") === "// old server\n");
    await new Promise((r) => srv.close(r));

    let r = run(SHOP);
    t("update runs", r.status === 0 && /Updated Step 158 -> Step 999/.test(r.stdout), r.stderr || r.stdout);
    t("program files replaced by the new ones", hash(path.join(SHOP, "server.js")) === hash(path.join(NEW, "server.js")) && fs.readFileSync(path.join(SHOP, "public", "cashier.html"), "utf8") !== "old cashier");
    t("new files added (e.g. fuel.js, setup.js)", fs.existsSync(path.join(SHOP, "fuel.js")) && fs.existsSync(path.join(SHOP, "setup.js")));
    t("the shop's data and settings NOT touched (pizza.db, printers.json, its own license-pub.js, old backups)", hash(path.join(SHOP, "pizza.db")) === before.db && hash(path.join(SHOP, "printers.json")) === before.printers && hash(path.join(SHOP, "license-pub.js")) === before.lic && fs.existsSync(path.join(SHOP, "backups", "pizza-2026-10-01_0400-auto.db")));
    const bk = fs.readdirSync(path.join(SHOP, "backups"));
    const safe = bk.find((f) => /^before-update-.*\.db$/.test(f)), prog = bk.find((f) => /^program-before-update-/.test(f));
    t("safety copy of the data made first, same as the data", safe && hash(path.join(SHOP, "backups", safe)) === before.db, bk);
    t("old program files kept for undo", prog && fs.readFileSync(path.join(SHOP, "backups", prog, "server.js"), "utf8") === "// old server\n");
    t("installed-version.txt and update-log.txt written", fs.readFileSync(path.join(SHOP, "installed-version.txt"), "utf8") === "Step 999" && /UPDATE Step 158 -> Step 999/.test(fs.readFileSync(path.join(SHOP, "update-log.txt"), "utf8")));
    // the updated folder really works on the shop's old data: run one of its own tests there
    const ok = spawnSync(process.execPath, ["--no-warnings", path.join(SHOP, "test-orderprice.js")], { encoding: "utf8", cwd: SHOP });
    t("the updated program runs (its own price test passes in the shop's folder)", ok.status === 0 && /All checks passed/.test(ok.stdout), ok.stdout.slice(-300) + ok.stderr.slice(-300));
    const db = new (require("node:sqlite").DatabaseSync)(path.join(SHOP, "pizza.db"), { readOnly: true });
    t("the shop's orders are still all there after starting the new program on it", db.prepare("SELECT COUNT(*) n FROM orders").get().n === 4); db.close();

    // undo
    const dataNow = hash(path.join(SHOP, "pizza.db"));
    r = run(SHOP, "--undo");
    t("undo: old program back, new files taken out, data not touched", r.status === 0 && fs.readFileSync(path.join(SHOP, "server.js"), "utf8") === "// old server\n" && !fs.existsSync(path.join(SHOP, "fuel.js")) && hash(path.join(SHOP, "pizza.db")) === dataNow, r.stderr || r.stdout);
    t("undo twice: nothing more to undo", /No program copy/.test(run(SHOP, "--undo").stderr));
    for (let i = 0; i < 6; i++) run(SHOP);
    const left = fs.readdirSync(path.join(SHOP, "backups"));
    t("only the newest 5 data copies and 3 program copies are kept", left.filter((f) => /^before-update-.*\.db$/.test(f)).length === 5 && left.filter((f) => /^program-before-update-[\d_-]+$/.test(f)).length === 3, left);
  } catch (e) { t("test ran without crashing", false, String(e && e.stack || e)); }
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  process.exit(fails ? 1 : 0);
})();
