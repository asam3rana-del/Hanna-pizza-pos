// Stock: ingredients, recipes (how much each menu item uses), automatic take-off when orders are placed,
// purchases / waste / counts, and low-stock alerts. By default selling is never blocked (stock can go below zero);
// with the Rules setting "Stop selling when an ingredient runs out" (Step 22) an order the stock cannot cover is refused.
const db = require("./db");
const billsMod = require("./bills");

module.exports = function mount(app, { auth, R, broadcast, today, nowIso }) {
  const { HttpError } = auth;
  const wrap = (fn) => (req, res) => {
    try { fn(req, res); }
    catch (e) { res.status(e.status || 500).json({ error: e.status ? e.message : "Server error", ...(e.status && e.code ? { code: e.code } : {}) }); if (!e.status) console.error(e); }
  };
  const r3 = (n) => Math.round(Number(n) * 1000) / 1000;
  const itemOf = db.prepare("SELECT id FROM menu_items WHERE name = ? ORDER BY active DESC, id LIMIT 1");
  const linesOf = db.prepare("SELECT ingredient_id, qty FROM recipe_lines WHERE item_id = ? AND size = ?");
  let dirty = false;

  // what the order uses according to today's recipes
  function usageOf(orderId) {
    const use = new Map();
    for (const it of db.prepare("SELECT item_name, size, qty, share FROM order_items WHERE order_id = ?").all(orderId)) {
      const item = itemOf.get(it.item_name);
      if (!item) continue;
      const sh = it.share > 0 ? it.share : 1;   // Step 242: half of a half & half pizza uses half the recipe
      for (const l of linesOf.all(item.id, it.size || "Regular")) use.set(l.ingredient_id, r3((use.get(l.ingredient_id) || 0) + l.qty * it.qty * sh));
    }
    return use;
  }

  // Step 34: remember what one piece of each line costs (recipe x ingredient costs of this moment), once, when the line first appears.
  function stampItemCosts(orderId) {
    const cost = db.prepare("SELECT SUM(rl.qty * g.cost) c FROM recipe_lines rl JOIN ingredients g ON g.id = rl.ingredient_id WHERE rl.item_id = ? AND rl.size = ?");
    const set = db.prepare("UPDATE order_items SET cost_each = ? WHERE id = ?");
    for (const it of db.prepare("SELECT id, item_name, size, share FROM order_items WHERE order_id = ? AND cost_each IS NULL").all(orderId)) {
      const item = itemOf.get(it.item_name);
      if (!item) continue;
      const c = cost.get(item.id, it.size || "Regular")?.c;
      if (c > 0) set.run(Math.round(c * (it.share > 0 ? it.share : 1) * 10000) / 10000, it.id);   // Step 242: a half costs half
    }
  }

  // Bring the stock in line with the order: take off what the order uses, give back what it no longer uses.
  // create: first time for a new order (marks it). restore: the order is cancelled before cooking / its items moved away.
  function sync(orderId, { create = false, restore = false, staff = null } = {}) {
    const o = db.prepare("SELECT id, order_no, status, stock_tracked FROM orders WHERE id = ?").get(orderId);
    if (!o) return;
    if (!o.stock_tracked && !create) return;                      // older order: never touch stock for it
    if (o.status === "cancelled" && !restore) return;             // cooked and then cancelled: the food is gone
    if (create) db.prepare("UPDATE orders SET stock_tracked = 1 WHERE id = ?").run(orderId);
    if (!restore) stampItemCosts(orderId);
    const want = restore ? new Map() : usageOf(orderId);
    const haveRows = new Map(db.prepare("SELECT ingredient_id, qty, cost FROM order_usage WHERE order_id = ?").all(orderId).map((r) => [r.ingredient_id, r]));
    const have = new Map([...haveRows].map(([id, r]) => [id, r.qty]));
    for (const id of new Set([...want.keys(), ...have.keys()])) {
      const delta = r3((have.get(id) || 0) - (want.get(id) || 0));        // positive = give back
      if (Math.abs(delta) < 0.0005) continue;
      db.prepare("UPDATE ingredients SET qty = ROUND(qty + ?, 3) WHERE id = ?").run(delta, id);
      db.prepare("INSERT INTO stock_moves (ingredient_id, at, date, delta, kind, order_id, order_no, staff) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .run(id, nowIso(), today(), delta, delta < 0 ? "sale" : "restore", orderId, o.order_no, staff);
      dirty = true;
    }
    db.prepare("DELETE FROM order_usage WHERE order_id = ?").run(orderId);
    const ins = db.prepare("INSERT INTO order_usage (order_id, ingredient_id, qty, cost) VALUES (?, ?, ?, ?)");
    const nowCost = (id) => db.prepare("SELECT cost FROM ingredients WHERE id = ?").get(id)?.cost || 0;
    for (const [id, q] of want) if (q > 0) ins.run(orderId, id, q, lineCost(haveRows.get(id), q, nowCost(id)));
  }

  // Step 33: the cost of an order's use of one ingredient is fixed when the order is taken. Quantity that stays keeps its old price,
  // quantity added by an edit is priced at the cost of that moment, quantity taken away goes at the old price. null = no cost known
  // (the report then uses today's cost for it, as before Step 33).
  function lineCost(old, q, cur) {
    const r4 = (n) => Math.round(n * 10000) / 10000;
    if (!old || !(old.qty > 0)) return cur > 0 ? r4(q * cur) : null;
    if (old.cost === null || old.cost === undefined) return null;
    if (q <= old.qty) return r4(old.cost * q / old.qty);
    return cur > 0 ? r4(old.cost + (q - old.qty) * cur) : null;
  }

  // ---- Step 149: money for stock can come out of the cash drawer (writes a Cash out line) ----
  // Checked before anything is saved: the day must be open and not closed.
  function drawerCheck() {
    const row = db.prepare("SELECT closed FROM cash_days WHERE date = ?").get(today());
    if (!row) throw new HttpError(400, "The cash drawer is not open today. Open the day in Cash drawer first, or untick \"from the cash drawer\".");
    if (row.closed) throw new HttpError(400, "Today's cash drawer is already closed. Untick \"from the cash drawer\".");
  }
  function drawerOut(amount, reason, staff) {
    return Number(db.prepare("INSERT INTO cash_moves (date, at, kind, amount, reason, staff, category) VALUES (?, ?, 'out', ?, ?, ?, 'Ingredients')").run(today(), nowIso(), amount, String(reason).slice(0, 80), staff).lastInsertRowid);
  }

  // ---- Step 22: sold-out rule ----
  const mode = () => (auth.getSetting("soldOutMode", "warn") === "block" ? "block" : "warn");
  // Is there enough of every ingredient for what this order needs on top of what it already holds?
  // Call inside the order's transaction, before sync(): a refusal rolls the whole order back.
  // create: new order. override: a manager sells anyway (the shortages are returned so the caller can write them in the Activity log).
  function assertEnough(orderId, { create = false, override = false } = {}) {
    if (mode() !== "block") return [];
    const o = db.prepare("SELECT stock_tracked FROM orders WHERE id = ?").get(orderId);
    if (!o || (!o.stock_tracked && !create)) return [];          // older order: stock is never touched for it, so nothing to check
    const want = usageOf(orderId);
    const have = new Map(db.prepare("SELECT ingredient_id, qty FROM order_usage WHERE order_id = ?").all(orderId).map((r) => [r.ingredient_id, r.qty]));
    const short = [];
    for (const [id, q] of want) {
      const extra = r3(q - (have.get(id) || 0));                 // only what is newly needed
      if (extra <= 0.0005) continue;
      const g = db.prepare("SELECT name, unit, qty, active FROM ingredients WHERE id = ?").get(id);
      if (!g || !g.active) continue;                             // hidden ingredients are not tracked
      if (g.qty < extra - 0.0005) short.push({ name: g.name, unit: g.unit, need: extra, have: Math.max(0, r3(g.qty)) });
    }
    if (!short.length || override) return short;
    const e = new HttpError(409, "Not enough stock for this order: " + short.map((x) => `${x.name} (needs ${x.need} ${x.unit}, only ${x.have} ${x.unit} left)`).join("; ") + ". Remove an item, or ask a manager.");
    e.code = "stock"; e.shortages = short;
    throw e;
  }
  const shortText = (short) => short.map((x) => `${x.name} needs ${x.need} ${x.unit}, had ${x.have}`).join("; ");

  // an ingredient is "out" when it is at or below 0 and matters (has an alert level or is used in a recipe)
  // Step 143: the last two purchase prices (Rs per unit) of an ingredient, newest first
  const lastBuys = db.prepare("SELECT paid / delta p FROM stock_moves WHERE ingredient_id = ? AND kind = 'purchase' AND paid > 0 AND delta > 0 ORDER BY id DESC LIMIT 2");
  const r4 = (n) => Math.round(n * 10000) / 10000;
  function overview(withCost = false) {
    const used = new Map(db.prepare("SELECT ingredient_id, -SUM(delta) q FROM stock_moves WHERE date = ? AND kind IN ('sale','restore') GROUP BY ingredient_id").all(today()).map((r) => [r.ingredient_id, r3(r.q)]));
    const inRecipe = new Set(db.prepare("SELECT DISTINCT ingredient_id FROM recipe_lines").all().map((r) => r.ingredient_id));
    return db.prepare("SELECT * FROM ingredients ORDER BY active DESC, name").all().map((i) => {
      const out = i.qty <= 0 && (i.min_qty > 0 || inRecipe.has(i.id));
      const low = !out && i.min_qty > 0 && i.qty <= i.min_qty;
      const row = { ...i, usedToday: used.get(i.id) || 0, hasRecipe: inRecipe.has(i.id), status: !i.active ? "off" : out ? "out" : low ? "low" : "ok" };
      if (withCost) {
        row.value = i.active && i.qty > 0 ? Math.round(i.qty * i.cost * 100) / 100 : 0;   // what is on the shelf, at today's (average) cost
        const [last, prev] = lastBuys.all(i.id);
        if (last) { row.lastPrice = r4(last.p); if (prev && prev.p > 0) row.priceChangePct = Math.round(((last.p - prev.p) / prev.p) * 1000) / 10; }
      }
      else delete row.cost;                                                                          // cashiers do not see costs
      return row;
    });
  }
  function alerts() {
    const low = overview().filter((i) => i.status === "out" || i.status === "low");
    const outItems = db.prepare(
      `SELECT DISTINCT mi.name FROM recipe_lines rl JOIN menu_items mi ON mi.id = rl.item_id JOIN ingredients g ON g.id = rl.ingredient_id
       WHERE g.active = 1 AND mi.active = 1 AND g.qty < rl.qty`).all().map((r) => r.name);
    // sizes (not just items) whose ingredients cannot cover even one piece, for the order screen
    const outLines = db.prepare(
      `SELECT DISTINCT mi.name, rl.size FROM recipe_lines rl JOIN menu_items mi ON mi.id = rl.item_id JOIN ingredients g ON g.id = rl.ingredient_id
       WHERE g.active = 1 AND mi.active = 1 AND g.qty < rl.qty`).all().map((r) => ({ name: r.name, size: r.size }));
    return { mode: mode(), low: low.map((i) => ({ id: i.id, name: i.name, unit: i.unit, qty: i.qty, min_qty: i.min_qty, status: i.status })), outItems, outLines };
  }
  // called after the database change is committed
  function notify() { if (!dirty) return; dirty = false; broadcast("stock_changed", { low: alerts().low.length }); }

  app.get("/api/stock", R("cashier"), wrap((req, res) => res.json(overview(req.user.role === "manager"))));
  app.get("/api/stock/alerts", R("waiter", "cashier"), wrap((req, res) => res.json(alerts())));

  const cleanIng = (b, cur) => {
    const name = String(b.name ?? cur?.name ?? "").trim(), unit = String(b.unit ?? cur?.unit ?? "pcs").trim().slice(0, 8) || "pcs";
    if (!name || name.length > 40) throw new HttpError(400, "Ingredient name is required (max 40 characters)");
    const min = b.min_qty === undefined ? (cur?.min_qty ?? 0) : Number(b.min_qty);
    if (!Number.isFinite(min) || min < 0) throw new HttpError(400, "Alert level must be 0 or more");
    const cost = b.cost === undefined || b.cost === "" || b.cost === null ? (cur?.cost ?? 0) : Number(b.cost);
    if (!Number.isFinite(cost) || cost < 0) throw new HttpError(400, "Cost must be 0 or more (Rs for one unit)");
    return { name, unit, min_qty: r3(min), cost: Math.round(cost * 10000) / 10000 };
  };
  app.post("/api/stock", R(), wrap((req, res) => {
    const c = cleanIng(req.body || {});
    if (db.prepare("SELECT 1 FROM ingredients WHERE name = ?").get(c.name)) throw new HttpError(400, "This ingredient already exists");
    const qty = req.body?.qty === undefined || req.body.qty === "" ? 0 : Number(req.body.qty);
    if (!Number.isFinite(qty) || qty < 0) throw new HttpError(400, "Starting stock must be 0 or more");
    const id = db.transaction(() => {
      const id = db.prepare("INSERT INTO ingredients (name, unit, qty, min_qty, cost) VALUES (?, ?, ?, ?, ?)").run(c.name, c.unit, r3(qty), c.min_qty, c.cost).lastInsertRowid;
      if (qty > 0) db.prepare("INSERT INTO stock_moves (ingredient_id, at, date, delta, kind, note, staff) VALUES (?, ?, ?, ?, 'count', 'Starting stock', ?)").run(id, nowIso(), today(), r3(qty), req.user.name);
      return id;
    })();
    auth.audit(req.user, "stock.add", `${c.name} (${c.unit}) start ${qty}`);
    dirty = true; notify();
    res.status(201).json({ id });
  }));
  app.put("/api/stock/:id", R(), wrap((req, res) => {
    const id = Number(req.params.id), cur = db.prepare("SELECT * FROM ingredients WHERE id = ?").get(id);
    if (!cur) throw new HttpError(404, "Ingredient not found");
    const c = cleanIng(req.body || {}, cur), active = req.body?.active === undefined ? cur.active : req.body.active ? 1 : 0;
    if (c.name.toLowerCase() !== cur.name.toLowerCase() && db.prepare("SELECT 1 FROM ingredients WHERE name = ?").get(c.name)) throw new HttpError(400, "This ingredient already exists");
    db.prepare("UPDATE ingredients SET name = ?, unit = ?, min_qty = ?, cost = ?, active = ? WHERE id = ?").run(c.name, c.unit, c.min_qty, c.cost, active, id);
    auth.audit(req.user, "stock.edit", `${c.name}${active ? "" : " (hidden)"}`);
    dirty = true; notify();
    res.json({ ok: true });
  }));

  // body: { kind: "purchase" | "waste" | "count", qty, note }
  app.post("/api/stock/:id/move", R("cashier"), wrap((req, res) => {
    const id = Number(req.params.id), cur = db.prepare("SELECT * FROM ingredients WHERE id = ?").get(id);
    if (!cur) throw new HttpError(404, "Ingredient not found");
    const kind = req.body?.kind, qty = Number(req.body?.qty), note = String(req.body?.note ?? "").trim().slice(0, 80);
    if (!["purchase", "waste", "count"].includes(kind)) throw new HttpError(400, "kind must be purchase, waste or count");
    if (!Number.isFinite(qty) || String(req.body?.qty ?? "").trim() === "") throw new HttpError(400, "Enter the quantity");
    // Step 36: optional "paid in total" for a purchase; a manager can also set the cost of one unit from it
    const rawPaid = req.body?.paid;
    let paid = null, setCost = false;
    if (rawPaid !== undefined && rawPaid !== null && String(rawPaid).trim() !== "") {
      if (kind !== "purchase") throw new HttpError(400, "Price can only be written for something received");
      paid = Number(rawPaid);
      if (!Number.isFinite(paid) || paid < 0 || paid > 1e8) throw new HttpError(400, "Paid amount must be 0 or more (Rs, for the whole quantity)");
      paid = Math.round(paid * 100) / 100;
    }
    if (req.body?.update_cost === true) {
      if (req.user.role !== "manager") throw new HttpError(403, "Only a manager can change the cost");
      if (kind !== "purchase" || !(paid > 0)) throw new HttpError(400, "Write what you paid to set the cost from it");
      setCost = true;
    }
    const supplier = String(req.body?.supplier ?? "").trim().replace(/\s+/g, " ").slice(0, 40);
    // Step 148: part payment. cash_paid = what was handed over now; the rest of "paid" is owed to the supplier (udhaar)
    let cashPaid = null;
    const rawCash = req.body?.cash_paid;
    if (rawCash !== undefined && rawCash !== null && String(rawCash).trim() !== "") {
      cashPaid = Number(rawCash);
      if (kind !== "purchase" || !(paid > 0)) throw new HttpError(400, "Write the total price first, then what you paid now");
      if (!Number.isFinite(cashPaid) || cashPaid < 0 || cashPaid > paid) throw new HttpError(400, "Paid now must be between 0 and the total price");
      cashPaid = Math.round(cashPaid * 100) / 100;
      if (cashPaid >= paid) cashPaid = null;                                   // paid in full: no debt
      else if (!supplier) throw new HttpError(400, "Write who it was bought from (Bought from) when part of the price is still owed");
    }
    if (supplier && kind !== "purchase") throw new HttpError(400, "A supplier can only be written for something received");
    let delta;
    if (kind === "count") {
      if (req.user.role !== "manager") throw new HttpError(403, "Only a manager can set the counted stock");
      if (qty < 0) throw new HttpError(400, "Counted stock must be 0 or more");
      delta = r3(qty - cur.qty);
    } else {
      if (!(qty > 0)) throw new HttpError(400, "Quantity must be more than 0");
      if (kind === "waste" && note.length < 2) throw new HttpError(400, "Write the reason (spoiled, dropped, staff meal...)");
      delta = kind === "purchase" ? r3(qty) : -r3(qty);
    }
    // Step 143: AVERAGE COST. Stock bought cheap yesterday and dearer today is mixed into one cost: (what is on the shelf x its cost
    // + what came in x its price) / (shelf + new). Done for every purchase that has a price written (cashier or manager), so cost never
    // jumps to the newest price while cheap stock is still on the shelf. Orders already taken keep their own cost (Step 33).
    // A manager can still tick "set the cost exactly to this price" (setCost) to ignore the old stock. Free stock (paid 0) or no price: cost untouched.
    // Step 145: a price far from the usual one (50% more, or less than half) is almost always a typo ("Paid in total" is for the WHOLE
    // quantity, not one unit). It is refused with code "price" until the same request is sent again with confirm_price: true.
    if (kind === "purchase" && paid > 0) {
      const lastBuy = db.prepare("SELECT paid / delta p FROM stock_moves WHERE ingredient_id = ? AND kind = 'purchase' AND paid > 0 AND delta > 0 ORDER BY id DESC LIMIT 1").get(id)?.p;
      const ref = cur.cost > 0 ? cur.cost : lastBuy || 0, unit = paid / delta;
      if (ref > 0 && (unit > ref * 1.5 || unit < ref * 0.5) && req.body?.confirm_price !== true) {
        const pct = Math.round(Math.abs(unit - ref) / ref * 100);
        const e = new HttpError(409, `Price Rs ${r4(unit)} per ${cur.unit} is ${pct}% ${unit > ref ? "higher" : "lower"} than usual (Rs ${r4(ref)}). "Paid in total" is for the whole quantity. Check it, or confirm.`);
        e.code = "price"; throw e;
      }
    }
    // Step 149: "Took the money from the cash drawer" writes a Cash out for what was handed over now (cash_paid, or all of paid)
    const drawerAmt = cashPaid !== null ? cashPaid : paid;
    const fromDrawer = req.body?.from_drawer === true;
    if (fromDrawer) {
      if (kind !== "purchase" || !(drawerAmt > 0)) throw new HttpError(400, "Write what you paid (Paid in total / Paid now) to take it from the drawer");
      drawerCheck();
    }
    let newCost = null;
    if (kind === "purchase" && paid > 0) {
      const unitPrice = paid / delta, onHand = Math.max(0, cur.qty);
      newCost = setCost || !(cur.cost > 0) || onHand <= 0 ? r4(unitPrice) : r4((onHand * cur.cost + delta * unitPrice) / (onHand + delta));
    }
    db.transaction(() => {
      db.prepare("UPDATE ingredients SET qty = ROUND(qty + ?, 3) WHERE id = ?").run(delta, id);
      const drawerId = fromDrawer ? drawerOut(drawerAmt, `Stock: ${cur.name}${supplier ? " (" + supplier + ")" : ""}`, req.user.name) : null;
      db.prepare("INSERT INTO stock_moves (ingredient_id, at, date, delta, kind, note, staff, paid, supplier, cost_after, cost_before, cash_paid, drawer_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(id, nowIso(), today(), delta, kind, note || null, req.user.name, paid, supplier || null, newCost, newCost !== null ? cur.cost : null, cashPaid, drawerId);
      if (newCost !== null) db.prepare("UPDATE ingredients SET cost = ? WHERE id = ?").run(newCost, id);   // old orders keep their own cost (Step 33)
    })();
    auth.audit(req.user, "stock." + kind, `${cur.name} ${delta > 0 ? "+" : ""}${delta} ${cur.unit}${note ? " (" + note + ")" : ""}${supplier ? ", from " + supplier : ""}${paid !== null ? ", paid Rs " + paid : ""}${cashPaid !== null ? ` (Rs ${cashPaid} now, Rs ${Math.round((paid - cashPaid) * 100) / 100} owed)` : ""}${fromDrawer ? ", from the cash drawer" : ""}${newCost !== null ? `, cost ${cur.cost} -> ${newCost} per ${cur.unit}${setCost ? " (set from price)" : " (average)"}` : ""}`);
    dirty = true; notify();
    const row = db.prepare("SELECT * FROM ingredients WHERE id = ?").get(id);
    if (req.user.role !== "manager") delete row.cost;   // cashiers never see costs
    else if (newCost !== null) row.costChange = { from: cur.cost, to: newCost, unitPrice: r4(paid / delta) };
    res.json(row);
  }));

  // Step 37: suppliers written before, newest first (for the suggestion list in the Received box)
  app.get("/api/stock/suppliers", R("cashier"), wrap((req, res) => {
    const seen = new Map();
    for (const r of db.prepare("SELECT supplier FROM stock_moves WHERE supplier IS NOT NULL AND supplier != '' ORDER BY id DESC LIMIT 500").all()) if (!seen.has(r.supplier.toLowerCase())) seen.set(r.supplier.toLowerCase(), r.supplier);
    res.json([...seen.values()].slice(0, 30));
  }));

  // Step 148: what is owed to each supplier (manager). bought = sum of prices written for that supplier, handed over at once = cash_paid
  // (or the whole price when cash_paid is empty), later payments = supplier_payments. Names are matched without caring about capital letters.
  function ledger() {
    const by = new Map();
    const get = (name) => { const k = name.toLowerCase(); if (!by.has(k)) by.set(k, { supplier: name, bought: 0, paidAtOnce: 0, payments: 0, last: [] }); return by.get(k); };
    for (const r of db.prepare("SELECT supplier, paid, cash_paid FROM stock_moves WHERE kind = 'purchase' AND supplier IS NOT NULL AND supplier != '' AND paid IS NOT NULL ORDER BY id").all()) {
      const s = get(r.supplier); s.supplier = r.supplier; s.bought += r.paid; s.paidAtOnce += r.cash_paid === null ? r.paid : r.cash_paid;
    }
    for (const r of db.prepare("SELECT id, supplier, amount, date, staff, note FROM supplier_payments ORDER BY id").all()) {
      const s = get(r.supplier); s.payments += r.amount; s.last.unshift({ id: r.id, amount: r.amount, date: r.date, staff: r.staff || "", note: r.note || "" });
    }
    const m2 = (n) => Math.round(n * 100) / 100;
    const list = [...by.values()].map((s) => ({ supplier: s.supplier, bought: m2(s.bought), paid: m2(s.paidAtOnce + s.payments), owed: m2(s.bought - s.paidAtOnce - s.payments), payments: s.last.slice(0, 5) }));
    list.sort((a, b) => (b.owed > 0) - (a.owed > 0) || b.owed - a.owed || a.supplier.localeCompare(b.supplier));
    return { suppliers: list, totalOwed: m2(list.reduce((a, s) => a + Math.max(0, s.owed), 0)) };
  }
  app.get("/api/stock/suppliers/ledger", R("manager"), wrap((req, res) => res.json(ledger())));
  // Step 150: the full statement of one supplier (manager): every purchase with a price written and every payment, oldest first,
  // with the amount still owed after each line. The last balance always equals "owed" in the ledger. ?format=csv gives an Excel file.
  function statementOf(name) {
    const s = ledger().suppliers.find((x) => x.supplier.toLowerCase() === name.toLowerCase());
    if (!s) return null;
    const key = s.supplier.toLowerCase(), m2 = (n) => Math.round(n * 100) / 100, raw = [];
    for (const r of db.prepare("SELECT m.id, m.at, m.date, m.delta, m.paid, m.cash_paid, m.supplier, m.staff, g.name, g.unit FROM stock_moves m LEFT JOIN ingredients g ON g.id = m.ingredient_id WHERE m.kind = 'purchase' AND m.supplier IS NOT NULL AND m.supplier != '' AND m.paid IS NOT NULL ORDER BY m.id").all()) {
      if (r.supplier.toLowerCase() !== key) continue;
      raw.push({ at: r.at || "", ord: 0, id: r.id, date: r.date, kind: "purchase", what: `${r.name || "(deleted item)"} ${r3(r.delta)} ${r.unit || ""}`.trim(), bought: r.paid, paid: r.cash_paid === null ? r.paid : r.cash_paid, staff: r.staff || "" });
    }
    for (const r of db.prepare("SELECT id, supplier, amount, date, at, staff, note FROM supplier_payments ORDER BY id").all()) {
      if (r.supplier.toLowerCase() !== key) continue;
      raw.push({ at: r.at || "", ord: 1, id: r.id, date: r.date, kind: "payment", what: r.note ? `Payment (${r.note})` : "Payment", bought: 0, paid: r.amount, staff: r.staff || "" });
    }
    raw.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0) || a.ord - b.ord || a.id - b.id);
    let bal = 0;
    const lines = raw.map((l) => { bal = m2(bal + l.bought - l.paid); return { ...(l.kind === "payment" ? { id: l.id } : {}), date: l.date, kind: l.kind, what: l.what, bought: m2(l.bought), paid: m2(l.paid), balance: bal, staff: l.staff }; });
    return { supplier: s.supplier, bought: s.bought, paid: s.paid, owed: s.owed, lines };
  }
  app.get("/api/stock/suppliers/statement", R("manager"), wrap((req, res) => {
    const name = String(req.query?.supplier ?? "").trim().replace(/\s+/g, " ").slice(0, 40);
    const st = name ? statementOf(name) : null;
    if (!st) throw new HttpError(404, "Unknown supplier");
    if (String(req.query?.format || "") !== "csv") return res.json(st);
    const header = ["Date", "Supplier", "What", "Bought (Rs)", "Paid (Rs)", "Still owed after this (Rs)", "Entered by"];
    const rows = st.lines.map((l) => [l.date, st.supplier, l.what, l.bought, l.paid, l.balance, l.staff]);
    rows.push(["Total", st.supplier, "", st.bought, st.paid, st.owed, ""]);
    auth.audit(req.user, "stock.supplierexport", `${st.supplier} statement (${st.lines.length} lines)`);
    const file = `pizza-supplier_${st.supplier.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30) || "supplier"}_${today()}.csv`;
    res.set({ "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${file}"`, "Cache-Control": "no-store" });
    res.send(require("./exports").toCsv(header, rows));
  }));
  // Step 151: take back a wrong supplier payment (manager). The amount is owed again; if the money came out of the drawer, that Cash out
  // line goes too (unless that day is already closed, then it stays and the answer says so). The Activity log keeps a record.
  app.post("/api/stock/suppliers/payments/:id/undo", R("manager"), wrap((req, res) => {
    const p = db.prepare("SELECT * FROM supplier_payments WHERE id = ?").get(Number(req.params.id));
    if (!p) throw new HttpError(404, "Payment not found (maybe it was already undone)");
    let drawerGone = false;
    if (p.drawer_id) {
      const cm = db.prepare("SELECT date FROM cash_moves WHERE id = ?").get(p.drawer_id), day = cm && db.prepare("SELECT closed FROM cash_days WHERE date = ?").get(cm.date);
      drawerGone = !!cm && !!day && !day.closed;
    }
    db.transaction(() => {
      if (drawerGone) db.prepare("DELETE FROM cash_moves WHERE id = ?").run(p.drawer_id);
      db.prepare("DELETE FROM supplier_payments WHERE id = ?").run(p.id);
    })();
    auth.audit(req.user, "stock.supplierpay.undo", `${p.supplier}: payment of Rs ${p.amount} (${p.date}) undone${p.drawer_id ? (drawerGone ? ", drawer Cash out removed" : ", drawer Cash out kept (day closed)") : ""}`);
    res.json({ ok: true, drawerRemoved: drawerGone, drawerKept: !!p.drawer_id && !drawerGone, ...ledger() });
  }));
  // body: { supplier, amount, note }  a payment to a supplier for what is owed
  app.post("/api/stock/suppliers/pay", R("manager"), wrap((req, res) => {
    const name = String(req.body?.supplier ?? "").trim().replace(/\s+/g, " ").slice(0, 40), amount = Number(req.body?.amount), note = String(req.body?.note ?? "").trim().slice(0, 80);
    const s = ledger().suppliers.find((x) => x.supplier.toLowerCase() === name.toLowerCase());
    if (!s) throw new HttpError(404, "Unknown supplier");
    if (!Number.isFinite(amount) || amount <= 0) throw new HttpError(400, "Enter the amount paid (more than 0)");
    if (amount > s.owed + 0.005) throw new HttpError(400, `Only Rs ${Math.max(0, s.owed)} is owed to ${s.supplier}`);
    const fromDrawer = req.body?.from_drawer === true;
    if (fromDrawer) drawerCheck();
    db.transaction(() => {
      const drawerId = fromDrawer ? drawerOut(Math.round(amount * 100) / 100, `Supplier: ${s.supplier}`, req.user.name) : null;
      db.prepare("INSERT INTO supplier_payments (supplier, amount, date, at, staff, note, drawer_id) VALUES (?, ?, ?, ?, ?, ?, ?)").run(s.supplier, Math.round(amount * 100) / 100, today(), nowIso(), req.user.name, note || null, drawerId);
    })();
    auth.audit(req.user, "stock.supplierpay", `${s.supplier}: paid Rs ${amount}${note ? " (" + note + ")" : ""}${fromDrawer ? ", from the cash drawer" : ""}`);
    res.json(ledger());
  }));

  // Step 147: undo a wrong "Received" (manager). Only the newest movement of that ingredient, and only a purchase: the quantity is taken
  // off again, the cost goes back to what it was before (if nobody changed it since), and the line disappears from history and
  // Reports. The Activity log keeps a record. Orders already taken are not touched.
  app.post("/api/stock/moves/:moveId/undo", R("manager"), wrap((req, res) => {
    const m = db.prepare("SELECT * FROM stock_moves WHERE id = ?").get(Number(req.params.moveId));
    if (!m || m.kind !== "purchase") throw new HttpError(404, "Only a Received entry can be undone");
    const newest = db.prepare("SELECT MAX(id) id FROM stock_moves WHERE ingredient_id = ?").get(m.ingredient_id).id;
    if (newest !== m.id) throw new HttpError(409, "Something else happened to this ingredient after it (an order, waste or count). Only the newest entry can be undone; use Count to correct the stock instead.");
    const g = db.prepare("SELECT name, unit, cost FROM ingredients WHERE id = ?").get(m.ingredient_id);
    const backCost = m.cost_after !== null && m.cost_before !== null && g.cost === m.cost_after;
    // Step 149: if the money came out of the drawer, the Cash out line goes too, unless that day is already closed
    let drawerGone = false;
    if (m.drawer_id) {
      const cm = db.prepare("SELECT date FROM cash_moves WHERE id = ?").get(m.drawer_id), day = cm && db.prepare("SELECT closed FROM cash_days WHERE date = ?").get(cm.date);
      drawerGone = !!cm && !!day && !day.closed;
    }
    db.transaction(() => {
      if (drawerGone) db.prepare("DELETE FROM cash_moves WHERE id = ?").run(m.drawer_id);
      db.prepare("UPDATE ingredients SET qty = ROUND(qty - ?, 3) WHERE id = ?").run(m.delta, m.ingredient_id);
      if (backCost) db.prepare("UPDATE ingredients SET cost = ? WHERE id = ?").run(m.cost_before, m.ingredient_id);
      db.prepare("DELETE FROM stock_moves WHERE id = ?").run(m.id);
    })();
    auth.audit(req.user, "stock.undo", `${g.name}: Received +${m.delta} ${g.unit}${m.paid !== null ? ", paid Rs " + m.paid : ""} undone${backCost ? `, cost back to ${m.cost_before}` : ""}${m.drawer_id ? (drawerGone ? ", drawer Cash out removed" : ", drawer Cash out kept (day closed)") : ""}`);
    dirty = true; notify();
    res.json({ ok: true, costRestored: backCost, drawerRemoved: drawerGone, drawerKept: !!m.drawer_id && !drawerGone });
  }));

  // Step 143: price history of one ingredient (manager): every purchase with a price, its price per unit, how it moved against the
  // purchase before, and the average cost it left behind
  app.get("/api/stock/:id/prices", R("manager"), wrap((req, res) => {
    const id = Number(req.params.id), g = db.prepare("SELECT name, unit, cost, qty FROM ingredients WHERE id = ?").get(id);
    if (!g) throw new HttpError(404, "Ingredient not found");
    const rows = db.prepare("SELECT date, delta qty, paid, supplier, cost_after FROM stock_moves WHERE ingredient_id = ? AND kind = 'purchase' AND paid > 0 AND delta > 0 ORDER BY id DESC LIMIT 60").all(id);
    const list = rows.map((r, k) => {
      const price = r4(r.paid / r.qty), prev = rows[k + 1] ? rows[k + 1].paid / rows[k + 1].qty : null;
      return { date: r.date, qty: r.qty, paid: r.paid, price, supplier: r.supplier || "", costAfter: r.cost_after, changePct: prev ? Math.round(((price - prev) / prev) * 1000) / 10 : null };
    });
    res.json({ name: g.name, unit: g.unit, cost: g.cost, qty: g.qty, purchases: list });
  }));

  // Step 144: menu price check (manager). For every active menu item + size that has a recipe: what one piece costs TODAY (recipe x average
  // ingredient cost), the menu price, profit and margin, and whether the margin is under the target (Rules: default 50%). Also how the cost
  // moved since the last time that piece was sold (order_items.cost_each), and a price that would bring the margin back to the target.
  const targetPct = () => { const v = Number(auth.getSetting("targetMarginPct", "50")); return v > 0 && v < 95 ? v : 50; };
  function margins() {
    const target = targetPct();
    const rows = db.prepare(
      `SELECT mi.id, mi.name, mi.category, mp.size, mp.price,
              (SELECT SUM(rl.qty * g.cost) FROM recipe_lines rl JOIN ingredients g ON g.id = rl.ingredient_id WHERE rl.item_id = mi.id AND rl.size = mp.size) cost,
              (SELECT COUNT(*) FROM recipe_lines rl JOIN ingredients g ON g.id = rl.ingredient_id WHERE rl.item_id = mi.id AND rl.size = mp.size AND g.cost <= 0) nocost,
              (SELECT COUNT(*) FROM recipe_lines rl WHERE rl.item_id = mi.id AND rl.size = mp.size) lines
       FROM menu_items mi JOIN menu_prices mp ON mp.item_id = mi.id WHERE mi.active = 1 ORDER BY mi.category, mi.name, mp.id`).all();
    const lastCost = db.prepare("SELECT oi.cost_each c FROM order_items oi WHERE oi.item_name = ? AND COALESCE(oi.size,'Regular') = ? AND oi.cost_each > 0 ORDER BY oi.id DESC LIMIT 1");
    const list = [];
    for (const r of rows) {
      if (!r.lines) continue;                                   // no recipe: nothing to say
      const size = r.size || "Regular", cost = r4(r.cost || 0);
      const o = { item: r.name, category: r.category, size, price: r.price, cost, missingCost: r.nocost };
      if (cost > 0 && r.price > 0) {
        o.profit = Math.round((r.price - cost) * 100) / 100;
        o.margin = Math.round(((r.price - cost) / r.price) * 1000) / 10;
        o.low = o.margin < target;
        if (o.low) o.suggested = Math.ceil(cost / (1 - target / 100) / 10) * 10;   // rounded up to the next Rs 10
      }
      const lc = lastCost.get(r.name, size)?.c;
      if (lc && cost > 0) { o.lastSoldCost = r4(lc); o.costChangePct = Math.round(((cost - lc) / lc) * 1000) / 10; }
      list.push(o);
    }
    // Step 241: deals. Cost = fixed parts + for each "any Pizza (Medium)" the AVERAGE cost of those pizzas (costMax = the dearest choices).
    const pieceCost = new Map(rows.filter((r) => r.lines).map((r) => [r.name + "|" + (r.size || "Regular"), { c: r4(r.cost || 0), cat: String(r.category || "").trim().toLowerCase(), name: r.name }]));
    const dealRows = db.prepare("SELECT mi.id, mi.name, mi.category, mp.size, mp.price FROM menu_items mi JOIN menu_prices mp ON mp.item_id = mi.id WHERE mi.active = 1 AND EXISTS (SELECT 1 FROM deal_parts d WHERE d.deal_id = mi.id)").all();
    for (const d of dealRows) {
      let avg = 0, max = 0, missing = [], choice = false;
      for (const p of db.prepare("SELECT item_name, category, size, qty FROM deal_parts WHERE deal_id = ? ORDER BY pos, id").all(d.id)) {
        if (p.item_name) {
          const x = pieceCost.get(p.item_name + "|" + p.size);
          if (!x || !(x.c > 0)) { missing.push(p.item_name); continue; }
          avg += x.c * p.qty; max += x.c * p.qty;
        } else {
          choice = true;
          const cs = [...pieceCost.entries()].filter(([k, x]) => x.cat === String(p.category).trim().toLowerCase() && k.endsWith("|" + p.size) && x.c > 0).map(([, x]) => x.c);
          if (!cs.length) { missing.push("any " + p.category); continue; }
          avg += (cs.reduce((a, c) => a + c, 0) / cs.length) * p.qty; max += Math.max(...cs) * p.qty;
        }
      }
      const o = { item: d.name, category: d.category, size: d.size || "Regular", price: d.price, cost: r4(avg), deal: true, costMax: r4(max), averaged: choice, missingCost: missing.length, missingParts: missing };
      if (avg > 0 && d.price > 0) {
        o.profit = Math.round((d.price - avg) * 100) / 100;
        o.margin = Math.round(((d.price - avg) / d.price) * 1000) / 10;
        o.low = o.margin < target;
        if (o.low) o.suggested = Math.ceil(avg / (1 - target / 100) / 10) * 10;
      }
      list.push(o);
    }
    list.sort((a, b) => (b.low ? 1 : 0) - (a.low ? 1 : 0) || (a.margin ?? 999) - (b.margin ?? 999));
    return { target, items: list, lowCount: list.filter((x) => x.low).length };
  }
  app.get("/api/stock/margins", R("manager"), wrap((req, res) => res.json(margins())));
  app.put("/api/stock/margins/target", R("manager"), wrap((req, res) => {
    const v = Number(req.body?.pct);
    if (!Number.isFinite(v) || v < 1 || v > 90) throw new HttpError(400, "Target margin must be between 1 and 90 (%)");
    auth.setSetting("targetMarginPct", String(Math.round(v * 10) / 10));
    auth.audit(req.user, "stock.target", `target margin ${v}%`);
    res.json(margins());
  }));

  // Step 153: plain-language suggestions for the Reports page (manager). Looks at stock, supplier udhaar, menu margins, unpaid orders,
  // the cash drawer and the last two weeks of sales, and says what to do. It only reads: nothing is changed. Works even when today has no orders.
  const ymdAdd = (s, n) => { const [y, m, d] = s.split("-").map(Number), dt = new Date(y, m - 1, d + n); return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`; };
  const rsText = (n) => "Rs " + Math.round(n).toLocaleString("en-US");
  const hour12 = (h) => `${h % 12 || 12} ${h < 12 ? "am" : "pm"}`;
  const nameList = (a, n = 3) => a.slice(0, n).join(", ") + (a.length > n ? ` (+${a.length - n} aur)` : "");
  function suggestions() {
    const t = today(), out = [];
    const add = (level, text, link, linkText) => out.push({ level, text, ...(link ? { link, linkText } : {}) });
    const sales = (from, to) => db.prepare("SELECT COALESCE(SUM(total),0) s, COUNT(*) n FROM orders WHERE order_date BETWEEN ? AND ? AND status != 'cancelled'").get(from, to);
    // stock
    const low = overview().filter((i) => i.active && (i.status === "out" || i.status === "low"));
    if (low.length) {
      const gone = low.filter((i) => i.status === "out");
      add(gone.length ? "bad" : "warn", `${gone.length ? "Khatam: " + nameList(gone.map((i) => i.name)) + ". " : ""}${low.length - gone.length ? "Kam: " + nameList(low.filter((i) => i.status === "low").map((i) => i.name)) + ". " : ""}Maal mangwa lein.`, "/stock.html", "Buy list");
    }
    // supplier udhaar
    const led = ledger(), owing = led.suppliers.filter((x) => x.owed > 0);
    if (owing.length) add("warn", `Suppliers ka baqi ${rsText(led.totalOwed)}: ${nameList(owing.map((x) => `${x.supplier} ${rsText(x.owed)}`))}.`, "/stock.html", "Suppliers");
    // menu margins
    const mg = margins();
    if (mg.lowCount) {
      const w = mg.items.find((x) => x.low);
      add("bad", `${mg.lowCount} item/size ka munafa target (${mg.target}%) se kam hai. Sab se kam: ${w.item} ${w.size} (${w.margin}%)${w.suggested ? `, qeemat Rs ${w.suggested} rakhein` : ""}.`, "/stock.html", "Margins");
    }
    const dear = mg.items.filter((x) => x.costChangePct >= 10);
    if (dear.length) add("warn", `Maal mehnga hua: ${nameList(dear.map((x) => `${x.item} ${x.size} (+${x.costChangePct}%)`))} ki cost pichli bikri se zyada hai. Qeemat dobara dekhein.`, "/stock.html", "Margins");
    // Step 158: monthly bills (rent, electricity...) that are late or due today / within 3 days
    const bl = billsMod.list(t), blLate = bl.rows.filter((x) => x.status === "late" || x.status === "due"), blSoon = bl.rows.filter((x) => x.status === "upcoming" && x.days <= 3);
    if (blLate.length) add("warn", `${blLate.some((x) => x.earlier) ? "Bill baqi" : "Is mahine ke bill baqi"}: ${nameList(blLate.map((x) => `${x.name}${x.earlier ? " " + x.monthLabel : ""} ${rsText(x.amount)}${x.status === "late" ? ` (${x.days} din late)` : " (aaj)"}`))}.`, "/cash.html", "Monthly bills");   // Step 159: earlier months too
    else if (blSoon.length) add("info", `Jald due bill: ${nameList(blSoon.map((x) => `${x.name} ${rsText(x.amount)} (${x.days} din mein)`))}.`, "/cash.html", "Monthly bills");
    // unpaid orders of earlier days
    const un = db.prepare("SELECT COUNT(*) n, COALESCE(SUM(total - paid),0) s FROM orders WHERE order_date < ? AND status != 'cancelled' AND total > paid + 0.004").get(t);
    if (un.n) add("warn", `${un.n} purane order ke ${rsText(un.s)} abhi tak wasool nahi hue.`, "/reports.html", "Reports > Not paid yet");
    // drawer of an earlier day never closed
    const open = db.prepare("SELECT date FROM cash_days WHERE closed = 0 AND date < ? ORDER BY date DESC LIMIT 1").get(t);
    if (open) add("warn", `${open.date} ka cash drawer band nahi hua. Count kar ke band kar dein.`, "/cash.html", "Cash drawer");
    // sales: last 7 finished days against the 7 before
    const a = sales(ymdAdd(t, -7), ymdAdd(t, -1)), b = sales(ymdAdd(t, -14), ymdAdd(t, -8));
    if (b.s > 0 && b.n >= 5) {
      const pct = Math.round(((a.s - b.s) / b.s) * 100);
      if (pct <= -20) add("warn", `Pichle 7 din ki bikri ${Math.abs(pct)}% kam (${rsText(a.s)} vs ${rsText(b.s)}). Offer ya combo soch lein.`);
      else if (pct >= 20) add("ok", `Pichle 7 din ki bikri ${pct}% barhi (${rsText(a.s)} vs ${rsText(b.s)}). Stock aur staff isi hisaab se rakhein.`);
    }
    // last 14 days: cancels, best seller, items nobody orders, busiest hour
    const f = ymdAdd(t, -13), win = sales(f, t), canc = db.prepare("SELECT COUNT(*) n FROM orders WHERE order_date BETWEEN ? AND ? AND status = 'cancelled'").get(f, t).n;
    if (win.n + canc >= 20 && canc / (win.n + canc) >= 0.15) add("warn", `Pichle 14 din mein ${canc} order cancel hue (${Math.round((canc / (win.n + canc)) * 100)}%). Wajah dekhein.`, "/reports.html", "Reports");
    if (win.n >= 10) {
      const best = db.prepare("SELECT oi.item_name n, SUM(oi.qty) q FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.order_date BETWEEN ? AND ? AND o.status != 'cancelled' GROUP BY oi.item_name ORDER BY q DESC LIMIT 1").get(f, t);
      if (best) add("info", `Sab se zyada bikne wali: ${best.n} (${best.q} piece, pichle 14 din). Iska stock kabhi khatam na hone dein.`);
    }
    if (win.n >= 30) {
      const sold = new Set(db.prepare("SELECT DISTINCT oi.item_name n FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.order_date BETWEEN ? AND ? AND o.status != 'cancelled'").all(f, t).map((r) => r.n));
      const dead = db.prepare("SELECT name FROM menu_items WHERE active = 1 ORDER BY name").all().map((r) => r.name).filter((n) => !sold.has(n));
      if (dead.length) add("info", `14 din mein ek bhi nahi bike: ${nameList(dead, 4)}. Menu se hide karein ya offer lagayein.`, "/menu.html", "Menu");
      const hr = db.prepare("SELECT CAST(strftime('%H', created_at, 'localtime') AS INTEGER) h, COUNT(*) n FROM orders WHERE order_date BETWEEN ? AND ? AND status != 'cancelled' GROUP BY h ORDER BY n DESC, h LIMIT 1").get(f, t);
      if (hr) add("info", `Sab se zyada rush ${hour12(hr.h)} ke qareeb (${hr.n} order, 14 din mein). Us waqt se pehle kitchen aur maal tayyar rakhein.`);
    }
    if (!win.n && !canc) add("info", "Pichle 14 din mein koi order nahi. Kuch orders ke baad yahan bikri, munafa aur maal ke mashware aayenge.");
    const rank = { bad: 0, warn: 1, info: 2, ok: 3 };
    out.sort((x, y) => rank[x.level] - rank[y.level]);
    if (!out.some((x) => x.level === "bad" || x.level === "warn")) out.unshift({ level: "ok", text: "Abhi koi masla nahi dikh raha: stock, hisaab aur munafa theek hain." });
    return { date: t, suggestions: out.slice(0, 8) };
  }
  app.get("/api/reports/suggestions", R("manager"), wrap((req, res) => res.json(suggestions())));

  // Step 146: shopping list. From the last 14 days of sales (fewer if the shop is newer) it works out how much of each ingredient goes
  // per day, how many days the shelf lasts, and how much to buy to cover `days` days (default 3). Ingredients at or under their alert
  // level or empty are always listed. Cost and supplier hints only for a manager.
  function shopping(days, withCost) {
    days = Math.min(30, Math.max(1, Math.round(Number(days)) || 3));
    const t0 = today();
    const first = db.prepare("SELECT MIN(date) d FROM stock_moves WHERE kind = 'sale'").get().d;
    const span = first ? Math.min(14, Math.max(1, Math.round((Date.parse(t0) - Date.parse(first)) / 864e5))) : 1;
    const used = new Map(db.prepare("SELECT ingredient_id, -SUM(delta) q FROM stock_moves WHERE kind IN ('sale','restore') AND date < ? AND date >= date(?, '-14 day') GROUP BY ingredient_id").all(t0, t0).map((r) => [r.ingredient_id, Math.max(0, r.q)]));
    const sup = db.prepare("SELECT supplier FROM stock_moves WHERE ingredient_id = ? AND kind = 'purchase' AND supplier IS NOT NULL AND supplier != '' ORDER BY id DESC LIMIT 1");
    const items = [];
    for (const g of db.prepare("SELECT * FROM ingredients WHERE active = 1").all()) {
      const perDay = r3((used.get(g.id) || 0) / span), alert = g.min_qty > 0 && g.qty <= g.min_qty, empty = g.qty <= 0 && (g.min_qty > 0 || perDay > 0);
      const want = perDay * days, need = want - Math.max(0, g.qty);
      if (!(alert || empty || need > 0.0005)) continue;
      const step = g.unit === "g" || g.unit === "ml" ? 100 : g.unit === "pcs" ? 1 : 0.5;   // buy in round amounts
      let buy = Math.ceil(Math.max(need, alert || empty ? g.min_qty * 2 - Math.max(0, g.qty) : 0) / step) * step;
      if (!(buy > 0)) continue;
      const row = { id: g.id, name: g.name, unit: g.unit, qty: g.qty, perDay, daysLeft: perDay > 0 ? Math.round((Math.max(0, g.qty) / perDay) * 10) / 10 : null, buy: r3(buy), status: empty ? "out" : alert ? "low" : "soon" };
      if (withCost) { row.supplier = sup.get(g.id)?.supplier || ""; row.estCost = g.cost > 0 ? Math.round(buy * g.cost) : null; }
      items.push(row);
    }
    items.sort((a, b) => (a.daysLeft ?? -1) - (b.daysLeft ?? -1) || a.name.localeCompare(b.name));
    return { days, basedOnDays: span, items, estTotal: withCost ? items.reduce((a, i) => a + (i.estCost || 0), 0) : undefined };
  }
  app.get("/api/stock/shopping", R("cashier"), wrap((req, res) => res.json(shopping(req.query.days, req.user.role === "manager"))));

  app.get("/api/stock/moves", R("cashier"), wrap((req, res) => {
    const limit = Math.min(300, Math.max(1, parseInt(req.query.limit, 10) || 100)), ing = Number(req.query.ingredient) || null;
    const rows = db.prepare(
      `SELECT m.*, g.name ingredient, g.unit FROM stock_moves m JOIN ingredients g ON g.id = m.ingredient_id
       ${ing ? "WHERE m.ingredient_id = ?" : ""} ORDER BY m.id DESC LIMIT ?`).all(...(ing ? [ing, limit] : [limit]));
    if (req.user.role !== "manager") rows.forEach((m) => { delete m.paid; delete m.cost_before; delete m.cost_after; delete m.cash_paid; delete m.drawer_id; });   // prices are for managers only
    else {   // Step 147: only the newest movement of an ingredient, if it is a purchase, can be undone
      const newest = new Map(db.prepare("SELECT ingredient_id, MAX(id) id FROM stock_moves GROUP BY ingredient_id").all().map((r) => [r.ingredient_id, r.id]));
      rows.forEach((m) => { m.undoable = m.kind === "purchase" && newest.get(m.ingredient_id) === m.id; });
    }
    res.json(rows);
  }));

  // ---------- recipes (manager) ----------
  app.get("/api/stock/recipes", R(), wrap((req, res) => {
    const rows = db.prepare("SELECT item_id, size, ingredient_id, qty FROM recipe_lines ORDER BY item_id, size, id").all();
    const out = new Map();
    for (const r of rows) { const k = r.item_id + "|" + r.size; if (!out.has(k)) out.set(k, { item_id: r.item_id, size: r.size, lines: [] }); out.get(k).lines.push({ ingredient_id: r.ingredient_id, qty: r.qty }); }
    res.json([...out.values()]);
  }));
  // body: { size, lines: [{ ingredient_id, qty }] }  replaces the recipe of that item + size (empty list = no recipe)
  app.put("/api/stock/recipes/:itemId", R(), wrap((req, res) => {
    const itemId = Number(req.params.itemId), item = db.prepare("SELECT * FROM menu_items WHERE id = ?").get(itemId);
    if (!item) throw new HttpError(404, "Menu item not found");
    const size = String(req.body?.size || "Regular").slice(0, 20), raw = Array.isArray(req.body?.lines) ? req.body.lines : [];
    if (raw.length > 20) throw new HttpError(400, "A recipe can have at most 20 ingredients");
    const merged = new Map();
    for (const l of raw) {
      const ing = Number(l?.ingredient_id), qty = Number(l?.qty);
      if (!db.prepare("SELECT 1 FROM ingredients WHERE id = ?").get(ing)) throw new HttpError(400, "Unknown ingredient in the recipe");
      if (!(qty > 0) || qty > 1e6) throw new HttpError(400, "Each quantity must be more than 0");
      merged.set(ing, r3((merged.get(ing) || 0) + qty));
    }
    db.transaction(() => {
      db.prepare("DELETE FROM recipe_lines WHERE item_id = ? AND size = ?").run(itemId, size);
      const ins = db.prepare("INSERT INTO recipe_lines (item_id, size, ingredient_id, qty) VALUES (?, ?, ?, ?)");
      for (const [ing, q] of merged) ins.run(itemId, size, ing, q);
    })();
    auth.audit(req.user, "stock.recipe", `${item.name} (${size}): ${merged.size} ingredient(s)`);
    dirty = true; notify();
    res.json({ ok: true, lines: merged.size });
  }));

  return { sync, notify, alerts, assertEnough, shortText, mode };
};
