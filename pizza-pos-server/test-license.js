// Step 238: self-test of the license key + free trial (license.js, pizza-pos-seller/make-key.js, the Shop check line, the screens).
// Run:  node test-license.js      -> PASS/FAIL lines; exit code 1 if anything fails.
// Uses throw-away folders and a made-up seller key; your real database, license-pub.js and seller key are not touched.
process.env.TZ = "UTC";
const fs = require("fs"), os = require("os"), path = require("path"), vm = require("vm"), { spawnSync } = require("child_process");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-lic-"));
const srv = path.join(tmp, "pizza-pos-server"), sel = path.join(tmp, "pizza-pos-seller");
fs.mkdirSync(srv); fs.mkdirSync(sel);
for (const f of fs.readdirSync(__dirname)) if (f.endsWith(".js") && !f.startsWith("test-") && f !== "license-pub.js") fs.copyFileSync(path.join(__dirname, f), path.join(srv, f));
const sellerSrc = path.join(__dirname, "..", "pizza-pos-seller", "make-key.js");
const haveSeller = fs.existsSync(sellerSrc);
if (haveSeller) fs.copyFileSync(sellerSrc, path.join(sel, "make-key.js"));
const mk = (...a) => spawnSync(process.execPath, [path.join(sel, "make-key.js"), ...a], { encoding: "utf8", env: { ...process.env, PPOS_PRIVATE_KEY_FILE: "", PPOS_PUB_JS: "", PPOS_KEYS_LOG: "" } });
const keyOf = (out) => (String(out).match(/PPOS1-[A-Za-z0-9_\-]+\.[A-Za-z0-9_\-]+/) || [""])[0];
const D = (s) => Date.parse(s + "T12:00:00Z");
try {
  let mem = {};
  const store = { get: (k, d) => (k in mem ? mem[k] : d), set: (k, v) => { mem[k] = String(v); } };
  const fresh = () => { mem = {}; };
  let lic = require(path.join(srv, "license.js"));
  lic.init(store);

  // ---- Install ID ----
  const id1 = lic.installId("shop-pc");
  t("Install ID looks like ABCD-EFGH-JKLM (no 0/O/1/I)", /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/.test(id1), id1);
  t("same database + same computer = same ID; computer name case does not matter", lic.installId("shop-pc") === id1 && lic.installId("SHOP-PC") === id1);
  t("another computer (restored backup) = another ID", lic.installId("new-pc") !== id1);
  const seed = mem.installSeed; fresh();
  t("another database = another ID", lic.installId("shop-pc") !== id1);
  mem.installSeed = seed;

  // ---- not set up by the seller ----
  lic.useKeys({ PUBLIC_KEY: "", SELLER: "" });
  let s = lic.status(D("2026-11-12"), "shop-pc");
  t("no license-pub.js: trial still runs, sellerSetup false", s.state === "trial" && s.canSell && s.sellerSetup === false && s.daysLeft === 14, s);
  t("no license-pub.js: a key can not be checked (clear message)", /not set up/.test(lic.readKey("PPOS1-abc.def").why));

  // ---- trial ----
  fresh();
  s = lic.status(D("2026-11-01"), "shop-pc");
  t("first start: 14 days trial, Install ID in the message", s.state === "trial" && s.daysLeft === 14 && mem.trialStart === "2026-11-01" && s.message.includes(s.installId), s);
  t("day 13: 1 day left (singular)", lic.status(D("2026-11-14"), "shop-pc").daysLeft === 1 && /1 day left/.test(lic.status(D("2026-11-14"), "shop-pc").message));
  s = lic.status(D("2026-11-15"), "shop-pc");
  t("day 14: trial over, new orders stopped, message says data still works", s.state === "expired" && !s.canSell && /Old orders, reports and backup still work/.test(s.message), s);
  t("clock turned back after the trial: still over, clockBack flagged", (() => { const x = lic.status(D("2026-11-03"), "shop-pc"); return x.state === "expired" && x.clockBack === true; })());
  fresh(); lic.status(D("2026-11-01"), "shop-pc"); lic.status(D("2026-11-10"), "shop-pc");
  s = lic.status(D("2026-11-02"), "shop-pc");
  t("clock back 8 days during the trial: days are counted from the latest date seen (5 left, not 13)", s.daysLeft === 5 && s.clockBack, s);
  fresh(); mem.trialStart = "garbage";
  t("a broken trialStart is reset to today, not a crash", lic.status(D("2026-11-05"), "shop-pc").daysLeft === 14);

  if (!haveSeller) t("pizza-pos-seller/make-key.js is next to the server folder", false);
  else {
    // ---- seller tool ----
    let r = mk("key", id1, "Roma", "never");
    t("make-key: key before init is refused", r.status !== 0 && /init first/.test(r.stderr));
    t("make-key: init needs the seller name", mk("init").status !== 0);
    r = mk("init", "Hanna Solutions 0300-1112223");
    t("make-key init: private key in the seller folder, license-pub.js in the server folder", r.status === 0 && fs.existsSync(path.join(sel, "seller-private-key.pem")) && fs.existsSync(path.join(srv, "license-pub.js")), r.stderr);
    t("license-pub.js holds only the PUBLIC key + contact", (() => { const x = fs.readFileSync(path.join(srv, "license-pub.js"), "utf8"); return /BEGIN PUBLIC KEY/.test(x) && !/PRIVATE/.test(x) && /Hanna Solutions 0300-1112223/.test(x); })());
    t("make-key init twice is refused (old keys would break)", mk("init", "X").status !== 0);
    const pubKeys = require(path.join(srv, "license-pub.js"));
    lic.useKeys(pubKeys);

    fresh(); mem.installSeed = seed;
    const id = lic.installId("shop-pc");
    t("make-key: bad Install ID / no shop / bad date refused", mk("key", "ABC", "Roma", "never").status !== 0 && mk("key", id, "", "never").status !== 0 && mk("key", id, "Roma", "30-11-2027").status !== 0);
    const kNever = keyOf(mk("key", id, "Roma Pizza", "never").stdout);
    const kDate = keyOf(mk("key", id.toLowerCase(), "Roma Pizza", "2026-12-31").stdout);
    const kOther = keyOf(mk("key", lic.installId("other-pc"), "Roma Pizza", "never").stdout);
    t("make-key: keys made (lower-case ID accepted)", kNever.startsWith("PPOS1-") && kDate.startsWith("PPOS1-") && kOther.startsWith("PPOS1-"));
    const log = fs.readFileSync(path.join(sel, "keys-issued.csv"), "utf8").trim().split("\n");
    t("make-key: every key written to keys-issued.csv with a number", log.length === 4 && /^1,/.test(log[1]) && /^3,/.test(log[3]) && log[1].includes(kNever), log);
    t("make-key show: what is inside a key", /Roma Pizza/.test(mk("show", kDate).stdout) && /2026-12-31/.test(mk("show", kDate).stdout));

    // ---- reading keys ----
    t("good key reads", lic.readKey(kNever).ok && lic.readKey(kNever).payload.s === "Roma Pizza");
    t("spaces / new lines from WhatsApp are ignored", lic.readKey(kNever.slice(0, 30) + "\n " + kNever.slice(30)).ok);
    const flip = (k, i) => k.slice(0, i) + (k[i] === "A" ? "B" : "A") + k.slice(i + 1);
    t("one changed letter is refused (in the data and in the signature)", !lic.readKey(flip(kNever, 12)).ok && !lic.readKey(flip(kNever, kNever.length - 5)).ok);
    t("wrong start / cut key / extra part refused with a message", /PPOS1-/.test(lic.readKey("hello").why) && /cut/.test(lic.readKey(kNever.split(".")[0]).why) && !lic.readKey(kNever + ".x").ok);
    t("a key made with ANOTHER seller key is refused", (() => {
      const c = require("crypto"), other = c.generateKeyPairSync("ed25519"), p = Buffer.from(JSON.stringify({ i: id, s: "X", e: null, n: 1 }));
      return !lic.readKey("PPOS1-" + lic.b64u(p) + "." + lic.b64u(c.sign(null, p, other.privateKey))).ok;
    })());

    // ---- installing ----
    fresh(); mem.installSeed = seed; lic.status(D("2026-11-01"), "shop-pc");
    r = lic.install(kOther, D("2026-11-02"), "shop-pc");
    t("key for another Install ID is refused and not saved", !r.ok && /is for Install ID/.test(r.why) && !mem.licenseKey, r);
    t("bad key is refused and not saved", !lic.install("PPOS1-x.y", D("2026-11-02"), "shop-pc").ok && !mem.licenseKey);
    r = lic.install(kNever, D("2026-11-02"), "shop-pc");
    t("key with no end date: licensed, shop name, can sell", r.ok && r.status.state === "licensed" && r.status.canSell && r.status.shop === "Roma Pizza" && r.status.expires === null, r);
    t("licensed even long after the trial would have ended", lic.status(D("2027-06-01"), "shop-pc").state === "licensed");
    fresh(); mem.installSeed = seed; lic.status(D("2026-11-01"), "shop-pc");
    lic.install(kDate, D("2026-11-02"), "shop-pc");
    const at = (d) => lic.status(D(d), "shop-pc");
    t("dated key: plain licensed until 7 days before", at("2026-12-20").state === "licensed" && at("2026-12-20").daysLeft === 11);
    t("dated key: 'ends soon' in the last week, still sells", at("2026-12-28").state === "expiring" && at("2026-12-28").canSell && /3 days left/.test(at("2026-12-28").message));
    t("dated key: the last day says today", /today/.test(at("2026-12-31").message) && at("2026-12-31").canSell);
    t("dated key: after the end 7 days grace (still sells), then stopped", at("2027-01-01").state === "grace" && at("2027-01-01").daysLeft === 7 && /7 days/.test(at("2027-01-01").message) && at("2027-01-01").canSell && at("2027-01-07").canSell && !at("2027-01-08").canSell && at("2027-01-08").state === "expired");
    t("a new key replaces the old one", lic.install(kNever, D("2027-01-09"), "shop-pc").ok && at("2027-01-10").state === "licensed");

    // ---- moved to another computer (backup restored on a new PC) ----
    const onNew = (d) => lic.status(D(d), "new-pc");
    t("moved: old key still works 7 days, message has the NEW Install ID", onNew("2027-02-01").state === "moved" && onNew("2027-02-01").canSell && onNew("2027-02-01").message.includes(lic.installId("new-pc")));
    t("moved: stopped after 7 days", onNew("2027-02-07").canSell && !onNew("2027-02-08").canSell);
    t("back on the right computer: licensed again and the moved date is cleared", at("2027-02-09").state === "licensed" && !mem.licenseMovedAt);

    // ---- seller contact in messages ----
    t("messages tell whom to call", /Call Hanna Solutions 0300-1112223/.test(onNew("2027-02-10").message));
  }

  // ---- Shop check line ----
  let check; { const real = console.log; console.log = () => {}; try { check = require(path.join(srv, "check.js")); } finally { console.log = real; } }
  const L = (x) => check.licenseLine({ installId: "AAAA-BBBB-CCCC", sellerSetup: true, message: "m", ...x });
  t("check: licensed is OK", L({ state: "licensed", canSell: true }).status === "ok" && L({ state: "licensed", canSell: true }).id === "license");
  t("check: trial is Check, last 3 days Problem", L({ state: "trial", canSell: true, daysLeft: 10 }).status === "warn" && L({ state: "trial", canSell: true, daysLeft: 3 }).status === "bad");
  t("check: ends soon Check, grace / moved / stopped Problem", L({ state: "expiring", canSell: true, daysLeft: 5 }).status === "warn" && L({ state: "grace", canSell: true, daysLeft: 2 }).status === "bad" && L({ state: "expired", canSell: false, daysLeft: 0 }).status === "bad");
  t("check: not set up by seller is a Problem that says what to do", L({ state: "trial", canSell: true, daysLeft: 10, sellerSetup: false }).status === "bad" && /make-key\.js init/.test(L({ state: "trial", sellerSetup: false }).detail));
  t("check: clock turned back is a Problem", L({ state: "licensed", canSell: true, clockBack: true }).status === "bad");
  t("check: the license line can not be switched off in check-mute.json", check.loadMuted.length >= 0 && check.applyMute([{ id: "license", status: "bad" }], ["license"]).checks.length === 1);

  // ---- server wiring (text checks; express is not loaded here) ----
  const sj = fs.readFileSync(path.join(__dirname, "server.js"), "utf8");
  const iStatus = sj.indexOf('app.get("/api/license"'), iAuth = sj.indexOf('app.use("/api", auth.authenticate)'), iGuard = sj.indexOf('app.post("/api/orders", (req, res, next)'), iOrders = sj.indexOf('app.post("/api/orders", R(');
  t("server: status route is before the login wall (no login needed)", iStatus > 0 && iStatus < iAuth);
  t("server: the order stop is after the login wall and before the order route, answers 402", iGuard > iAuth && iGuard < iOrders && /status\(402\)/.test(sj.slice(iGuard, iOrders)));
  t("server: saving a key is manager-only and goes to the activity log", /app\.post\("\/api\/license", R\("manager"\)/.test(sj) && /auth\.audit\(req\.user, "license\.key"/.test(sj));

  // ---- screens ----
  const pub = path.join(__dirname, "public");
  const page = fs.readFileSync(path.join(pub, "license.html"), "utf8");
  [...page.matchAll(/<script(?![^>]*src)[^>]*>([\s\S]*?)<\/script>/g)].forEach((m) => { try { new vm.Script(m[1]); t("license.html script parses", true); } catch (e) { t("license.html script parses", false, e.message); } });
  try { new vm.Script(fs.readFileSync(path.join(pub, "license-bar.js"), "utf8")); t("license-bar.js parses", true); } catch (e) { t("license-bar.js parses", false, e.message); }
  t("license.html: shows the Install ID, Copy, WhatsApp, paste box, Save", ["iid", "copy", "wa", "key", "save"].every((x) => page.includes(`id="${x}"`)));
  t("license.html: no innerHTML with server text (shop name / message are text only)", !/innerHTML\s*=\s*[^"';]*\$\{/.test(page));
  t("bar is on Home, Cashier, Login and Kitchen; Home links to License", ["index.html", "cashier.html", "login.html", "kitchen.html"].every((f) => fs.readFileSync(path.join(pub, f), "utf8").includes('src="/license-bar.js"')) && fs.readFileSync(path.join(pub, "index.html"), "utf8").includes('href="/license.html"'));
  t("no shop's own name is built into the program any more", !/Minhas/i.test(fs.readFileSync(path.join(__dirname, "printer.js"), "utf8") + fs.readFileSync(path.join(__dirname, "discovery.js"), "utf8") + fs.readFileSync(path.join(pub, "cashier.html"), "utf8")));
} catch (e) { t("test ran without crashing", false, String(e && e.stack || e)); }
console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(fails ? 1 : 0);
