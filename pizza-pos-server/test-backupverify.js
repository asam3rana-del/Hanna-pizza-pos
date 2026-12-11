// Step 262: self-test of "every backup is opened and checked" (real server.js, throw-away copy).
// Run:  node test-backupverify.js
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra).slice(0, 500) : "")); if (!ok) fails++; };
(async () => {
  const fs = require("fs"), path = require("path"), os = require("os");
  try {
    const { call, login, tmp } = require("./testkit-server");
    const db = require(path.join(tmp, "db.js")), backup = require(path.join(tmp, "backup.js"));
    // Step 268: a brand-new shop (owner not set up yet, no staff) must not show "Auto backup failed: no staff inside"
    const staff0 = db.prepare("SELECT COUNT(*) n FROM staff").get().n;
    let fresh = null; try { fresh = await backup.run(true); } catch (e) { fresh = { error: e.message }; }
    t("new shop with no staff yet: the automatic backup works (no 'no staff inside' error)", staff0 === 0 && fresh && fresh.name && !fresh.error, [staff0, fresh]);
    const freshFile = fresh && fresh.name ? path.join(backup.mainDir(backup.load()), fresh.name) : "";
    t("but a copy with no staff is still refused when the shop HAS staff", freshFile && /no staff inside/.test(backup.verify(freshFile, { staff: 2 }).error || "") && !backup.verify(freshFile).ok);
    const mgr = await login("Owner", "135790"), cas = await login("Sara", "2468", "cashier");
    for (let i = 0; i < 3; i++) await call("POST", "/api/orders", { type: "takeaway", items: [{ name: "Fries", qty: 1 }] }, cas);
    const n = db.prepare("SELECT COUNT(*) n FROM orders").get().n;
    const line = async (id) => ((await call("GET", "/api/check", null, mgr)).body.checks || (await call("GET", "/api/check", null, mgr)).body).find((c) => c.id === id);

    let r = await call("POST", "/api/backup/run", {}, mgr);
    t("Backup now: made, opened and checked (orders, staff, menu counted)", r.code === 200 && r.body.checked && r.body.checked.orders === n && r.body.checked.staff >= 2 && r.body.checked.menu > 0, r.body);
    let c = await line("backup");
    t("Shop check: OK and says what was inside", c && c.status === "ok" && new RegExp(`Opened and checked: ${n} orders`).test(c.detail), c);
    const good = path.join(backup.mainDir(backup.load()), r.body.name);

    // verify() on broken files
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bk-"));
    const half = path.join(dir, "half.db"); fs.writeFileSync(half, fs.readFileSync(good).subarray(0, Math.floor(fs.statSync(good).size / 2)));
    const junk = path.join(dir, "junk.db"); fs.writeFileSync(junk, Buffer.alloc(8192, 7));
    const tiny = path.join(dir, "tiny.db"); fs.writeFileSync(tiny, "x");
    const v = (f, m) => backup.verify(f, m);
    t("a half-written backup is caught", !v(half).ok, v(half));
    t("a file that is not a database is caught", /not a database/.test(v(junk).error || ""));
    t("an empty / tiny file is caught", /only 1 bytes/.test(v(tiny).error || ""));
    t("a missing file is caught", /missing/.test(v(path.join(dir, "nope.db")).error || ""));
    t("a backup with FEWER orders than the shop had is caught", /has \d+ orders but the shop had 999/.test(v(good, { orders: 999 }).error || ""));
    t("the good one passes", v(good, { orders: n }).ok);

    // a backup that comes out broken (bad disk): made again once, then refused, kept as .bad, Shop check RED
    const realBackup = db.backup; let tries = 0;
    db.backup = async (dest) => { tries++; fs.writeFileSync(dest, Buffer.alloc(8192, 1)); };
    r = await call("POST", "/api/backup/run", {}, mgr);
    t("broken copy: tried twice, then an error that says why", tries === 2 && r.code >= 400 && /did not pass its check: it is not a database file/.test(JSON.stringify(r.body)), [tries, r]);
    const names = fs.readdirSync(backup.mainDir(backup.load()));
    t("the GOOD backup made a moment ago (same minute, same name) is still there and still good", fs.existsSync(good) && backup.verify(good).ok);
    t("no unfinished .part file left", !names.some((f) => f.endsWith(".part")), names);
    t("the broken file is renamed .bad (never listed or restored as a backup)", names.some((f) => f.endsWith(".bad")) && backup.list().every((f) => f.name.endsWith(".db")), names);
    c = await line("backup");
    t("Shop check: RED 'last backup FAILED', with the reason and the age of the last good one", c.status === "bad" && /FAILED/.test(c.detail) && /not a database/.test(c.detail) && /last GOOD backup/.test(c.detail), c);
    t("automatic backup waits 30 minutes after a failure (a full disk is not hit every minute)", backup.due() === false);
    db.backup = realBackup;
    r = await call("POST", "/api/backup/run", {}, mgr);
    c = await line("backup");
    t("next good backup: Shop check green again", r.code === 200 && c.status === "ok", c);

    // second drive that is not there / not writable
    const notDir = path.join(dir, "a-file"); fs.writeFileSync(notDir, "x");
    backup.save({ ...backup.load(), extraFolder: path.join(notDir, "sub") });
    r = await call("POST", "/api/backup/run", {}, mgr);
    t("second drive fails: the backup itself still OK, the failure is reported", r.code === 200 && r.body.extra && r.body.extra.ok === false, r.body);
    const usbOk = fs.mkdtempSync(path.join(os.tmpdir(), "usb-"));
    backup.save({ ...backup.load(), extraFolder: usbOk });
    r = await call("POST", "/api/backup/run", {}, mgr);
    c = await line("usb");
    t("second drive works: copy made and checked (same file)", r.body.extra && r.body.extra.ok && fs.readdirSync(usbOk).length === 1 && c.status === "ok" && /copied there and checked/.test(c.detail), [r.body.extra, c]);
    fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(usbOk, { recursive: true, force: true });
  } catch (e) { t("test ran without crashing", false, String(e && e.stack || e)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  process.exit(fails ? 1 : 0);
})();
