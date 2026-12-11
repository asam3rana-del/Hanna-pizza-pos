// Step 256: choice groups ("must choose") on items, e.g. Crust: Thin / Pan / Stuffed (choose 1, required), Spice: Mild / Hot.
// A choice is a menu item in the category "Extras" (so it has its own price per size, 0 = free, and its own recipe for stock and cost),
// and goes on the order exactly like an extra (Step 240). A group says which categories it is for, whether it must be chosen, and how
// many may be chosen. The server refuses a NEW line (in a group's category) that misses a required group or has too many from one group.
// Lines already in an order are not checked again. Step 257: a deal's pizzas are checked too (each has its own choices). Settings: "optionGroups".
const db = require("./db");
let getSetting = (k, d) => d, setSetting = () => {};
const low = (s) => String(s || "").trim().toLowerCase();
const isExtrasCat = (c) => low(c) === "extras";
const HttpErr = (code, m) => Object.assign(new Error(m), { status: code });

function list() {
  let v = []; try { v = JSON.parse(getSetting("optionGroups", "[]")); } catch {}
  return Array.isArray(v) ? v.filter((g) => g && g.name && Array.isArray(g.choices)) : [];
}
function save(raw) {
  if (!Array.isArray(raw)) throw HttpErr(400, "groups must be a list");
  if (raw.length > 20) throw HttpErr(400, "At most 20 groups");
  const extras = new Map(db.prepare("SELECT name, category FROM menu_items WHERE active = 1").all().filter((m) => isExtrasCat(m.category)).map((m) => [low(m.name), m.name]));
  const names = new Set(), used = new Map(), out = [];
  raw.forEach((g, i) => {
    const name = String((g && g.name) || "").trim().slice(0, 30);
    if (!name) throw HttpErr(400, `Group ${i + 1}: write a name (for example Crust)`);
    if (names.has(low(name))) throw HttpErr(400, `"${name}" is there twice`);
    names.add(low(name));
    const cats = (Array.isArray(g.categories) ? g.categories : String(g.categories || "").split(",")).map((x) => String(x).trim()).filter((x) => x && !isExtrasCat(x) && low(x) !== "deals").slice(0, 10);
    if (!cats.length) throw HttpErr(400, `${name}: for which category? (for example Pizza)`);
    const choices = [];
    for (const c of (Array.isArray(g.choices) ? g.choices : String(g.choices || "").split(",")).map((x) => String(x).trim()).filter(Boolean)) {
      const real = extras.get(low(c));
      if (!real) throw HttpErr(400, `${name}: "${c}" is not an item in the category Extras. Add it in the Menu editor first (price 0 if it is free).`);
      if (choices.includes(real)) continue;
      if (used.has(low(real))) throw HttpErr(400, `${real} is already in the group ${used.get(low(real))}`);
      used.set(low(real), name); choices.push(real);
    }
    if (choices.length < 2) throw HttpErr(400, `${name}: give at least 2 choices`);
    const required = !!g.required, max = Math.round(Number(g.max) || 1);
    if (!(max >= 1 && max <= choices.length)) throw HttpErr(400, `${name}: "how many" must be 1 to ${choices.length}`);
    const def = g.default ? extras.get(low(g.default)) : null;
    if (g.default && (!def || !choices.includes(def))) throw HttpErr(400, `${name}: the ready-picked choice must be one of its choices`);
    out.push({ name, categories: cats, choices, required, max, ...(def ? { default: def } : {}) });
  });
  setSetting("optionGroups", JSON.stringify(out));
  return out;
}
const groupsFor = (category) => list().filter((g) => g.categories.some((c) => low(c) === low(category)));

// called for every NEW order line: category = the item's menu category, extras = what extraLines() returned, label = "Fajita (Large)"
// size: a required group is only enforced when at least one of its choices is still on the menu with a price for that size
// (or a Regular price), exactly as the cashier screen shows it; otherwise nobody could take the order.
function available(choice, size) {
  return !!db.prepare(`SELECT 1 FROM menu_items m JOIN menu_prices p ON p.item_id = m.id WHERE m.name = ? AND m.active = 1 AND lower(trim(m.category)) = 'extras' AND p.size IN (?, 'Regular') LIMIT 1`).get(choice, size || "Regular");
}
function check(category, extras, label, size) {
  if (!category) return;
  const picked = new Set((extras || []).map((e) => low(e.name)));
  for (const g of groupsFor(category)) {
    const n = g.choices.filter((c) => picked.has(low(c))).length;
    if (g.required && n === 0 && g.choices.some((c) => available(c, size))) throw HttpErr(400, `${label}: choose ${g.name} (${g.choices.join(" / ")})`);
    if (n > g.max) throw HttpErr(400, `${label}: only ${g.max} ${g.name} can be chosen`);
  }
  // a choice that belongs to a group for ANOTHER category is not allowed on this item (Thin crust on a burger)
  const mine = new Set(groupsFor(category).flatMap((g) => g.choices.map(low)));
  for (const g of list()) for (const c of g.choices) if (picked.has(low(c)) && !mine.has(low(c))) throw HttpErr(400, `${label}: ${c} is not a choice for ${category}`);
}
const categoryOf = (name) => (db.prepare("SELECT category FROM menu_items WHERE name = ? AND active = 1 ORDER BY id DESC LIMIT 1").get(name) || {}).category || null;

function mount(app, { auth, R, broadcast }) {
  getSetting = auth.getSetting; setSetting = auth.setSetting;
  app.get("/api/option-groups", (req, res) => res.json({ groups: list() }));
  app.put("/api/option-groups", R("manager"), (req, res) => {
    try {
      const g = save((req.body || {}).groups);
      auth.audit(req.user, "menu.optionGroups", g.map((x) => `${x.name}${x.required ? "*" : ""}: ${x.choices.join("/")}`).join("; ") || "(none)");
      res.json({ groups: g }); broadcast("menu_changed", {});
    } catch (e) { res.status(e.status || 500).json({ error: e.status ? e.message : "Server error" }); }
  });
}
module.exports = { mount, list, save, check, categoryOf, groupsFor };
