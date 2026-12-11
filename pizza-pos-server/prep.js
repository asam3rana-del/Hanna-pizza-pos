// Step 252: how much dough (and other prep) to make today.
// Dough is made per SIZE (a Large Fajita and a Large Tikka take the same Large dough ball), so the plan counts pizzas per size:
// the average of the same weekday in the last N weeks (default 4) (days with no orders at all = shop closed, left out), plus a safety
// margin (default 10%), rounded up. Pizzas inside deals count, a half & half is one dough (two halves of 0.5). With a dough ball weight
// and flour per ball per size, it also says how much dough / flour that is and how much flour is in stock.
// The prep list does the same for every menu item (what the kitchen should get ready). Reads only.
const db = require("./db");
let getSetting = (k, d) => d, setSetting = () => {};

const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const addDays = (s, n) => { const [y, m, d] = s.split("-").map(Number); return ymd(new Date(y, m - 1, d + n)); };
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const r1 = (n) => Math.round(n * 10) / 10;

function settings() {
  let s = {}; try { s = JSON.parse(getSetting("prep", "{}")) || {}; } catch {}
  return { weeks: Number.isInteger(s.weeks) && s.weeks >= 1 && s.weeks <= 12 ? s.weeks : 4, buffer: Number(s.buffer) >= 0 && Number(s.buffer) <= 100 ? Number(s.buffer) : 10,
    categories: Array.isArray(s.categories) && s.categories.length ? s.categories.map(String) : ["Pizza"], sizes: s.sizes && typeof s.sizes === "object" ? s.sizes : {},
    flourIngredient: typeof s.flourIngredient === "string" ? s.flourIngredient : "" };
}
function save(b) {
  const cur = settings(), e = (m) => Object.assign(new Error(m), { status: 400 });
  const weeks = b.weeks === undefined ? cur.weeks : Number(b.weeks);
  if (!Number.isInteger(weeks) || weeks < 1 || weeks > 12) throw e("Weeks to look back: 1 to 12");
  const buffer = b.buffer === undefined ? cur.buffer : Number(b.buffer);
  if (!(buffer >= 0 && buffer <= 100)) throw e("Extra %: 0 to 100");
  const cats = b.categories === undefined ? cur.categories : (Array.isArray(b.categories) ? b.categories : String(b.categories).split(",")).map((x) => String(x).trim()).filter(Boolean).slice(0, 10);
  if (!cats.length) throw e("At least one category");
  let sizes = cur.sizes;
  if (b.sizes !== undefined) {
    if (!b.sizes || typeof b.sizes !== "object" || Array.isArray(b.sizes)) throw e("sizes must be { size: { ball, flour } }");
    sizes = {};
    for (const [k, v] of Object.entries(b.sizes)) {
      const ball = Number(v && v.ball), flour = Number(v && v.flour);
      if (!k.trim()) continue;
      if ((v.ball !== "" && v.ball !== null && v.ball !== undefined && !(ball >= 0 && ball <= 5000)) || (v.flour !== "" && v.flour !== null && v.flour !== undefined && !(flour >= 0 && flour <= 5000))) throw e(`${k}: grams must be 0 to 5000`);
      sizes[k.trim().slice(0, 30)] = { ball: ball > 0 ? ball : 0, flour: flour > 0 ? flour : 0 };
    }
  }
  const next = { weeks, buffer, categories: cats, sizes, flourIngredient: b.flourIngredient === undefined ? cur.flourIngredient : String(b.flourIngredient || "").trim().slice(0, 40) };
  setSetting("prep", JSON.stringify(next));
  return next;
}

// pieces sold per day, per (category, item, size); each line counts qty x share (a half = 0.5)
function soldOn(dates) {
  if (!dates.length) return [];
  return db.prepare(
    `SELECT o.order_date date, oi.item_name item, COALESCE(oi.size,'Regular') size, SUM(oi.qty * COALESCE(oi.share,1)) qty,
            (SELECT m.category FROM menu_items m WHERE m.name = oi.item_name ORDER BY m.active DESC, m.id LIMIT 1) cat
     FROM order_items oi JOIN orders o ON o.id = oi.order_id
     WHERE o.order_date IN (${dates.map(() => "?").join(",")}) AND o.status != 'cancelled' AND oi.qty > 0
     GROUP BY o.order_date, oi.item_name, COALESCE(oi.size,'Regular')`).all(...dates);
}

function plan(date) {
  const s = settings(), cats = new Set(s.categories.map((c) => c.toLowerCase()));
  const [y, m, d] = date.split("-").map(Number), weekday = new Date(y, m - 1, d).getDay();
  // the same weekday in earlier weeks; days without any order (closed) are skipped
  const open = (x) => !!db.prepare("SELECT 1 FROM orders WHERE order_date = ? AND status != 'cancelled' LIMIT 1").get(x);
  const past = []; for (let w = 1; w <= s.weeks; w++) { const x = addDays(date, -7 * w); if (open(x)) past.push(x); }
  const rows = soldOn(past), today = soldOn([date]);
  const n = past.length || 1;
  const bySize = new Map(), byItem = new Map();
  for (const r of rows) {
    const isDough = r.cat && cats.has(String(r.cat).toLowerCase());
    if (isDough) { const v = bySize.get(r.size) || { total: 0, lastWeek: 0 }; v.total += r.qty; if (r.date === addDays(date, -7)) v.lastWeek += r.qty; bySize.set(r.size, v); }
    if (!r.cat || String(r.cat).toLowerCase() === "deals") continue;   // a deal / half & half line itself: its pizzas are counted on their own lines
    const k = r.item + "|" + r.size, it = byItem.get(k) || { name: r.item, size: r.size, category: r.cat || "", total: 0 }; it.total += r.qty; byItem.set(k, it);
  }
  const soldSize = new Map(), soldItem = new Map();
  for (const r of today) {
    if (r.cat && cats.has(String(r.cat).toLowerCase())) soldSize.set(r.size, (soldSize.get(r.size) || 0) + r.qty);
    soldItem.set(r.item + "|" + r.size, (soldItem.get(r.item + "|" + r.size) || 0) + r.qty);
  }
  const up = (x) => Math.ceil(x * (1 + s.buffer / 100) - 1e-9);
  const order = ["Small", "Medium", "Large", "Regular"];
  const sizes = [...new Set([...bySize.keys(), ...soldSize.keys(), ...Object.keys(s.sizes)])].sort((a, b) => ((order.indexOf(a) + 1) || 9) - ((order.indexOf(b) + 1) || 9) || a.localeCompare(b)).map((size) => {
    const v = bySize.get(size) || { total: 0, lastWeek: 0 }, avg = past.length ? v.total / n : 0, p = up(avg), sold = soldSize.get(size) || 0, g = s.sizes[size] || {};
    return { size, avg: r1(avg), lastWeek: r1(v.lastWeek), plan: p, soldToday: r1(sold), left: Math.max(0, Math.ceil(p - sold - 1e-9)), ballGrams: g.ball || 0, flourGrams: g.flour || 0,
      doughKg: g.ball ? r1(p * g.ball / 1000) : null, flourKg: g.flour ? Math.round(p * g.flour) / 1000 : null };
  });
  const items = [...byItem.values()].map((it) => { const avg = it.total / n; return { name: it.name, size: it.size, category: it.category, avg: r1(avg), plan: up(avg), soldToday: r1(soldItem.get(it.name + "|" + it.size) || 0) }; })
    .filter((x) => x.plan > 0).sort((a, b) => b.plan - a.plan || a.name.localeCompare(b.name));
  const flourKg = sizes.some((x) => x.flourKg !== null) ? Math.round(sizes.reduce((a, x) => a + (x.flourKg || 0), 0) * 1000) / 1000 : null;
  let flourStock = null;
  if (s.flourIngredient) { const g = db.prepare("SELECT name, unit, qty FROM ingredients WHERE name = ? COLLATE NOCASE AND active = 1").get(s.flourIngredient); if (g) flourStock = { name: g.name, unit: g.unit, qty: g.qty }; }
  return { date, weekday: DAYS[weekday], basedOn: past, weeks: s.weeks, buffer: s.buffer, categories: s.categories, sizes, items,
    totalPlan: sizes.reduce((a, x) => a + x.plan, 0), doughKg: sizes.some((x) => x.doughKg !== null) ? r1(sizes.reduce((a, x) => a + (x.doughKg || 0), 0)) : null, flourKg, flourStock, settings: s };
}

function mount(app, { auth, R, today }) {
  getSetting = auth.getSetting; setSetting = auth.setSetting;
  app.get("/api/prep", R("cashier", "kitchen"), (req, res) => {
    const date = req.query.date ? String(req.query.date) : today();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || isNaN(Date.parse(date + "T00:00:00"))) return res.status(400).json({ error: "Date must be YYYY-MM-DD" });
    res.json(plan(date));
  });
  app.put("/api/prep/settings", R("manager"), (req, res) => {
    try { const s = save(req.body || {}); auth.audit(req.user, "prep.settings", `${s.weeks} weeks, +${s.buffer}%, ${s.categories.join("/")}`); res.json(s); }
    catch (e) { res.status(e.status || 500).json({ error: e.status ? e.message : "Server error" }); }
  });
}
module.exports = { mount, plan, settings };
