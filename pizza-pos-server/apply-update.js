// Step 254: put a NEW version of the program into a shop's POS folder, safely (Windows and Termux).
//   1. Unzip the new version somewhere (e.g. D:\new\pizza-pos\pizza-pos-server).
//   2. Stop the POS server (stop-pos.bat / sh stop-termux.sh).
//   3. From the NEW folder:   node apply-update.js "C:\pizza-pos\pizza-pos-server"      (Windows: update-pos.bat does this)
//   Undo the last update:     node apply-update.js "C:\pizza-pos\pizza-pos-server" --undo
// Before anything is changed: a copy of pizza.db goes to backups\before-update-<date>.db, and the program files that are replaced go to
// backups\program-before-update-<date>\ (for --undo). The shop's data and settings are never touched: pizza.db, printers.json,
// backup.json, cloud.json, cloud-state.json, check-mute.json, license-pub.js, backups\, logs\, node_modules\.
// It refuses when the server is still running, or when the folder is not a POS folder.
const fs = require("fs"), path = require("path"), net = require("net");

const KEEP = /^(pizza\.db(-wal|-shm|-journal)?|(?:printers|backup|cloud|cloud-state|check-mute)\.json(?:\.bak|\.tmp)?|license-pub\.js|installed-version\.txt|update-log\.txt|backups|logs|node_modules|test-fixtures|\.git)$/i;
const src = __dirname;
const pad = (n) => String(n).padStart(2, "0");
// order by the time in the name, then by the -N counter (so -10 comes after -9)
const byTime = (a, b) => { const k = (f) => { const m = /(\d{4}-\d{2}-\d{2}_\d{6})(?:-(\d+))?/.exec(f) || []; return [m[1] || "", Number(m[2] || 1)]; }; const [x, i] = k(a), [y, j] = k(b); return x < y ? -1 : x > y ? 1 : i - j; };
const stamp = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`; };
const say = (m) => console.log(m);
const die = (m) => { console.error("NOT UPDATED: " + m); process.exit(1); };
const version = (dir) => { try { return fs.readFileSync(path.join(dir, "version.txt"), "utf8").trim(); } catch { return "?"; } };

function serverUp(port) {
  return new Promise((res) => {
    const s = net.connect({ host: "127.0.0.1", port }, () => { s.destroy(); res(true); });
    s.on("error", () => res(false)); s.setTimeout(800, () => { s.destroy(); res(false); });
  });
}
function files(dir, base = dir) {
  const out = [];
  for (const f of fs.readdirSync(dir)) {
    if (KEEP.test(f)) continue;
    const p = path.join(dir, f), st = fs.statSync(p);
    if (st.isDirectory()) out.push(...files(p, base)); else out.push(path.relative(base, p));
  }
  return out;
}
function copyDb(target, backups, tag) {
  const db = path.join(target, "pizza.db");
  if (!fs.existsSync(db)) return null;
  const to = path.join(backups, `before-update-${tag}.db`);
  fs.copyFileSync(db, to);
  for (const x of ["-wal", "-shm"]) if (fs.existsSync(db + x)) fs.copyFileSync(db + x, to + x);
  // keep the newest 5 safety copies
  const old = fs.readdirSync(backups).filter((f) => /^before-update-.*\.db$/.test(f)).sort(byTime);
  for (const f of old.slice(0, Math.max(0, old.length - 5))) for (const x of ["", "-wal", "-shm"]) try { fs.unlinkSync(path.join(backups, f + x)); } catch {}
  return to;
}

(async () => {
  const args = process.argv.slice(2), undo = args.includes("--undo");
  const target = path.resolve(args.find((a) => !a.startsWith("--")) || "");
  if (!args.find((a) => !a.startsWith("--"))) die('Say which POS folder to update, e.g.  node apply-update.js "C:\\pizza-pos\\pizza-pos-server"');
  if (!fs.existsSync(path.join(target, "server.js")) || !fs.existsSync(path.join(target, "db.js"))) die(`${target} is not a Pizza POS folder (no server.js / db.js).`);
  if (!undo && path.resolve(target) === path.resolve(src)) die("That is this same folder. Run this from the NEW (unzipped) folder and give the shop's folder.");
  const port = Number(process.env.PORT) || 3000;
  if (await serverUp(port)) die(`The POS server is still running (port ${port}). Stop it first (stop-pos.bat or sh stop-termux.sh), then run this again.`);
  const backups = path.join(target, "backups");
  fs.mkdirSync(backups, { recursive: true });
  const log = (m) => fs.appendFileSync(path.join(target, "update-log.txt"), `${new Date().toISOString()} ${m}\n`);

  if (undo) {
    const last = fs.readdirSync(backups).filter((f) => /^program-before-update-\d{4}-\d{2}-\d{2}_\d{6}(?:-\d+)?$/.test(f) && fs.statSync(path.join(backups, f)).isDirectory()).sort(byTime).pop();
    if (!last) die("No program copy found in backups\\ (made by apply-update.js). Nothing was changed.");
    const from = path.join(backups, last), list = files(from);
    for (const f of list) { fs.mkdirSync(path.dirname(path.join(target, f)), { recursive: true }); fs.copyFileSync(path.join(from, f), path.join(target, f)); }
    let added = [];
    try { added = JSON.parse(fs.readFileSync(path.join(from, ".added.json"), "utf8")); } catch {}
    for (const f of added) try { fs.unlinkSync(path.join(target, f)); } catch {}
    fs.renameSync(from, from + "-undone");
    log(`UNDO: back to ${version(target)} (${list.length} files from ${last}, ${added.length} new files taken out)`);
    say(`Undone: the program is back to ${version(target)}. Your data was not touched.\nIf the newer version changed your data and the old one can not read it, put back backups\\before-update-*.db as pizza.db.`);
    return;
  }

  const from = version(target), to = version(src);
  // a name no earlier update used (two updates in the same second must not mix their copies)
  let tag = stamp(); for (let n = 2; fs.existsSync(path.join(backups, `program-before-update-${tag}`)) || fs.existsSync(path.join(backups, `program-before-update-${tag}-undone`)) || fs.existsSync(path.join(backups, `before-update-${tag}.db`)); n++) tag = stamp() + "-" + n;
  const list = files(src);
  if (!list.includes("server.js")) die("This folder does not look like a full Pizza POS version (no server.js).");
  const dbCopy = copyDb(target, backups, tag);
  const save = path.join(backups, `program-before-update-${tag}`), added = [];
  for (const f of list) {
    const t = path.join(target, f);
    if (fs.existsSync(t)) { fs.mkdirSync(path.dirname(path.join(save, f)), { recursive: true }); fs.copyFileSync(t, path.join(save, f)); }
    else added.push(f);
  }
  fs.mkdirSync(save, { recursive: true });
  fs.writeFileSync(path.join(save, ".added.json"), JSON.stringify(added));
  // keep the newest 3 program copies
  const progs = fs.readdirSync(backups).filter((f) => /^program-before-update-\d{4}-\d{2}-\d{2}_\d{6}(?:-\d+)?$/.test(f)).sort(byTime);
  for (const f of progs.slice(0, Math.max(0, progs.length - 3))) fs.rmSync(path.join(backups, f), { recursive: true, force: true });
  const undone = fs.readdirSync(backups).filter((f) => /^program-before-update-.*-undone$/.test(f)).sort(byTime);
  for (const f of undone.slice(0, Math.max(0, undone.length - 3))) fs.rmSync(path.join(backups, f), { recursive: true, force: true });
  for (const f of list) { const t = path.join(target, f); fs.mkdirSync(path.dirname(t), { recursive: true }); fs.copyFileSync(path.join(src, f), t); }
  fs.writeFileSync(path.join(target, "installed-version.txt"), to);
  log(`UPDATE ${from} -> ${to}: ${list.length} files (${added.length} new); data copy ${dbCopy ? path.basename(dbCopy) : "(no pizza.db yet)"}`);
  say(`Updated ${from} -> ${to}: ${list.length} program files (${added.length} new).`);
  say(dbCopy ? `Safety copy of your data: ${dbCopy}` : "There was no pizza.db yet (a new shop).");
  say("Your data and settings were not touched. Start the server again (start-pos.bat / sh start-termux.sh).");
  say(`To go back: node apply-update.js "${target}" --undo`);
})().catch((e) => die(e.message));
