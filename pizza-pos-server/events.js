// "Order ready" alerts for the Android app (Step 16c).
// The phone asks "anything new since #N?" and the server answers at once when there is news, or after up to
// 30 seconds with an empty answer ("long polling"). No extra libraries, and it works through any Wi-Fi router.
const MAX_KEPT = 200, MAX_WAIT_MS = 30000;
const log = [];            // { id, type, at, ... }  newest last
const waiting = new Set(); // requests that are holding on for news
let lastId = 0;

function push(evt) {
  const e = { id: ++lastId, at: new Date().toISOString(), ...evt };
  log.push(e);
  if (log.length > MAX_KEPT) log.splice(0, log.length - MAX_KEPT);
  for (const w of [...waiting]) w.wake();
  return e;
}
const newerThan = (id) => log.filter((e) => e.id > id);

// Step 260: the long wait, shared by the staff alerts and the rider's own alerts. keep(e) = which events this phone may see.
function poll(req, res, keep = (e) => !e.rider_only) {
    const hasSince = req.query.since !== undefined && req.query.since !== "";
    const since = Number(req.query.since);
    if (!hasSince || !Number.isFinite(since)) return res.json({ latest: lastId, events: [] });
    const wait = Math.min(MAX_WAIT_MS, Math.max(0, (Number(req.query.wait) || 0) * 1000));
    const mine = () => newerThan(since).filter(keep);

    const now = mine();
    if (now.length || wait === 0) return res.json({ latest: lastId, events: now });

    let done = false, timer = null;
    const finish = () => {
      if (done) return;
      const got = mine();
      if (!got.length && Date.now() < deadline) return;   // news for somebody else: keep waiting
      done = true; clearTimeout(timer); waiting.delete(w);
      res.json({ latest: lastId, events: got });
    };
    const deadline = Date.now() + wait;
    const w = { wake: finish };
    waiting.add(w);
    timer = setTimeout(() => { done = true; waiting.delete(w); res.json({ latest: lastId, events: mine() }); }, wait);
    if (typeof req.on === "function") req.on("close", () => { done = true; clearTimeout(timer); waiting.delete(w); });   // phone went away
}

function mount(app, { R }) {
  // GET /api/events?since=N&wait=25&quiet=1
  //   no "since": answers at once with just the latest id (so the phone starts from "now" and is not flooded with old news)
  //   quiet=1  : this call does not renew the login (a phone left logged in must not stay logged in forever)
  app.get("/api/events", R("waiter", "cashier"), (req, res) => poll(req, res));
}

module.exports = { push, mount, poll, _log: log, _waiting: waiting, _reset() { log.length = 0; lastId = 0; } };   // _reset is for tests only
