// Writes everything the server prints into logs/pos-YYYY-MM-DD.log too (one file per day, old ones deleted),
// so after a crash or a printer problem there is something to read.
// Step 112: one day's file stops growing at 20 MB (PIZZA_LOG_MAX_MB changes it), so a server that crashes over and over cannot fill the phone.
const fs = require("fs");
const path = require("path");
const DIR = path.join(__dirname, "logs");
const KEEP_DAYS = 14;
const MAX_DAY_BYTES = (Number(process.env.PIZZA_LOG_MAX_MB) > 0 ? Number(process.env.PIZZA_LOG_MAX_MB) : 20) * 1048576;
const pad = (n) => String(n).padStart(2, "0");
const dayOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

function prune() {
  try {
    const limit = dayOf(new Date(Date.now() - KEEP_DAYS * 86400000));
    for (const f of fs.readdirSync(DIR)) {
      const m = /^pos-(\d{4}-\d{2}-\d{2})\.log$/.exec(f);
      if (m && m[1] < limit) fs.unlinkSync(path.join(DIR, f));
    }
  } catch {}
}

let capDay = "", capBytes = 0, capNoted = false;
// Is there still room in today's file for `add` more bytes? When the limit is crossed, one notice line is written (not again
// after a restart: if the file is already over the limit when the server starts, the notice is already in it).
function room(file, day, add) {
  if (capDay !== day) {
    capDay = day; capBytes = 0;
    try { capBytes = fs.statSync(file).size; } catch {}
    capNoted = capBytes >= MAX_DAY_BYTES;
  }
  if (capBytes + add <= MAX_DAY_BYTES) { capBytes += add; return true; }
  if (!capNoted) {
    capNoted = true;
    try { fs.appendFileSync(file, `${new Date().toISOString()} WARN Log limit reached for today (${Number((MAX_DAY_BYTES / 1048576).toFixed(2))} MB): further lines are not saved to this file.\n`); } catch {}
  }
  return false;
}

function init() {
  try { fs.mkdirSync(DIR, { recursive: true }); } catch { return; }
  prune();
  let lastPrune = dayOf(new Date());
  for (const level of ["log", "warn", "error"]) {
    const orig = console[level].bind(console);
    console[level] = (...args) => {
      orig(...args);
      try {
        const now = new Date();
        if (dayOf(now) !== lastPrune) { lastPrune = dayOf(now); prune(); }
        const text = args.map((a) => (a instanceof Error ? a.stack : typeof a === "string" ? a : JSON.stringify(a))).join(" ");
        const file = path.join(DIR, `pos-${dayOf(now)}.log`), line = `${now.toISOString()} ${level.toUpperCase()} ${text}\n`;
        if (room(file, dayOf(now), Buffer.byteLength(line))) fs.appendFileSync(file, line);
        if (level === "error" && module.exports.onError) module.exports.onError(text);   // Step 265: also into the error list
      } catch {}
    };
  }
}
module.exports = { init, DIR, onError: null };
