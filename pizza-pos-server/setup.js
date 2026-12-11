// Step 253: setting up a new shop quickly.
//   GET /api/setup        : the setup list with what is done (shop details, menu, printers, staff, backup, license, cash drawer)
//   POST /api/setup/hide-demo : hide the demo menu items (they stay in old orders; nothing is deleted)
//   POST /api/menu/import : the whole menu pasted from Excel / a CSV file. One row per size:
//        Name, Category, Size, Price[, Urdu name]      or for one-size items      Name, Category, Price[, Urdu name]
//     Tabs (copied from Excel) or commas. A first row with "name" in it is a header and skipped. Rows of the same name make one
//     item with several sizes. An item whose name is already on the menu gets the new category / prices (its old sizes are replaced).
//     All or nothing: with any mistake nothing is saved and every mistake is listed with its line number. dryRun = preview only.
const db = require("./db");

const SAMPLE = ["Chicken Tikka", "Fajita", "Cheese Lover", "Fries", "Garlic Bread", "Cold Drink"];   // db.js demo menu

function splitLine(line, sep) {
  if (sep === "\t") return line.split("\t").map((x) => x.trim());
  const out = []; let cur = "", q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; }
    else if (c === '"') q = true; else if (c === ",") { out.push(cur.trim()); cur = ""; } else cur += c;
  }
  out.push(cur.trim());
  return out;
}
const isNum = (s) => /^\d+(\.\d+)?$/.test(String(s).replace(/,/g, "").replace(/^rs\.?\s*/i, "").trim());
const toNum = (s) => Number(String(s).replace(/,/g, "").replace(/^rs\.?\s*/i, "").trim());

function parseMenu(text) {
  const lines = String(text || "").replace(/\r/g, "").split("\n");
  const sep = lines.some((l) => l.includes("\t")) ? "\t" : ",";
  const items = new Map(), errors = [];
  lines.forEach((raw, idx) => {
    const lineNo = idx + 1;
    if (!raw.trim()) return;
    const c = splitLine(raw, sep).filter((x, i, a) => i < a.length || x);
    while (c.length && c[c.length - 1] === "") c.pop();
    if (lineNo === 1 && c.some((x) => /^(item\s*)?name$/i.test(x))) return;   // header row
    let name, cat, size, price, ur;
    if (c.length >= 3 && isNum(c[2])) [name, cat, , ur] = [c[0], c[1], null, c[3]], size = "Regular", price = c[2];
    else if (c.length >= 4) [name, cat, size, price, ur] = c;   // the price is checked below (a clear "not a number")
    else { errors.push({ line: lineNo, error: "Needs: Name, Category, Size, Price (or Name, Category, Price)" }); return; }
    name = String(name || "").replace(/\s+/g, " ").trim(); cat = String(cat || "").replace(/\s+/g, " ").trim(); size = String(size || "Regular").trim() || "Regular";
    if (!name || name.length > 60) { errors.push({ line: lineNo, error: "Item name is empty or longer than 60 letters" }); return; }
    if (!cat || cat.length > 40) { errors.push({ line: lineNo, error: "Category is empty or longer than 40 letters" }); return; }
    if (size.length > 30) { errors.push({ line: lineNo, error: "Size is longer than 30 letters" }); return; }
    const p = toNum(price);
    if (!(p >= 0 && p <= 1000000)) { errors.push({ line: lineNo, error: `Price "${price}" is not a number` }); return; }
    const k = name.toLowerCase(), it = items.get(k) || { name, category: cat, name_ur: null, prices: [], lines: [] };
    if (it.category.toLowerCase() !== cat.toLowerCase()) { errors.push({ line: lineNo, error: `${name} is in "${it.category}" on line ${it.lines[0]}, here in "${cat}"` }); return; }
    if (it.prices.some((x) => x.size.toLowerCase() === size.toLowerCase())) { errors.push({ line: lineNo, error: `${name} (${size}) is twice` }); return; }
    it.prices.push({ size, price: Math.round(p * 100) / 100 }); it.lines.push(lineNo);
    if (ur && String(ur).trim()) it.name_ur = String(ur).trim().slice(0, 60);
    items.set(k, it);
  });
  if (!items.size && !errors.length) errors.push({ line: 0, error: "Nothing to import: paste the rows first" });
  return { items: [...items.values()], errors };
}

function mount(app, { auth, R, broadcast, printer, today }) {
  const { HttpError } = auth;
  const wrap = (fn) => (req, res) => {
    try { fn(req, res); }
    catch (e) { res.status(e.status || 500).json({ error: e.status ? e.message : "Server error" }); if (!e.status) console.error(e); }
  };
  app.post("/api/menu/import", R("manager"), wrap((req, res) => {
    const b = req.body || {}, p = parseMenu(b.text);
    const find = db.prepare("SELECT id, name, category, name_ur FROM menu_items WHERE name = ? COLLATE NOCASE AND active = 1 ORDER BY id LIMIT 1");
    const preview = p.items.map((it) => ({ name: it.name, category: it.category, name_ur: it.name_ur, prices: it.prices, action: find.get(it.name) ? "update" : "add" }));
    if (p.errors.length) return res.status(b.dryRun ? 200 : 400).json({ error: p.errors.length + " line(s) have a mistake. Nothing was saved.", errors: p.errors, items: preview });
    if (b.dryRun) return res.json({ errors: [], items: preview });
    let added = 0, updated = 0;
    db.transaction(() => {
      const ins = db.prepare("INSERT INTO menu_items (name, category, name_ur) VALUES (?, ?, ?)"), price = db.prepare("INSERT INTO menu_prices (item_id, size, price) VALUES (?, ?, ?)");
      for (const it of p.items) {
        const cur = find.get(it.name);
        let id;
        if (cur) { db.prepare("UPDATE menu_items SET category = ?, name_ur = ? WHERE id = ?").run(it.category, it.name_ur || cur.name_ur, cur.id); db.prepare("DELETE FROM menu_prices WHERE item_id = ?").run(cur.id); id = cur.id; updated++; }
        else { id = Number(ins.run(it.name, it.category, it.name_ur).lastInsertRowid); added++; }
        it.prices.forEach((x) => price.run(id, x.size, x.price));
      }
    })();
    auth.audit(req.user, "menu.import", `${added} added, ${updated} updated`);
    res.status(201).json({ added, updated, items: preview });
    broadcast("menu_changed", {});
  }));
  app.post("/api/setup/hide-demo", R("manager"), wrap((req, res) => {
    const r = db.prepare(`UPDATE menu_items SET active = 0 WHERE active = 1 AND name IN (${SAMPLE.map(() => "?").join(",")})`).run(...SAMPLE);
    auth.audit(req.user, "menu.hideDemo", `${r.changes} demo item(s) hidden`);
    res.json({ hidden: r.changes });
    broadcast("menu_changed", {});
  }));
  app.get("/api/setup", R("manager"), wrap((req, res) => {
    const cfg = printer.load();
    const active = db.prepare("SELECT name FROM menu_items WHERE active = 1").all().map((r) => r.name);
    const demo = active.filter((n) => SAMPLE.includes(n)), own = active.length - demo.length;
    const staff = db.prepare("SELECT role, COUNT(*) n FROM staff WHERE active = 1 GROUP BY role").all();
    const by = Object.fromEntries(staff.map((s) => [s.role, s.n]));
    let bk = {}, cl = {}; try { bk = require("./backup").load(); } catch {} try { cl = require("./cloud").load(); } catch {}
    let lic = null; try { lic = require("./license").status(); } catch {}
    const day = db.prepare("SELECT closed FROM cash_days WHERE date = ?").get(today());
    const steps = [
      { id: "shop", title: "Shop details", done: !!String(cfg.shopName || "").trim() && cfg.shopName !== "Pizza Shop" && !!String(cfg.shopPhone || "").trim(),
        text: cfg.shopName && cfg.shopName !== "Pizza Shop" ? `${cfg.shopName}${cfg.shopPhone ? " · " + cfg.shopPhone : " · no phone yet"}` : "Write the shop's name, address and phone (they print on every bill)." },
      { id: "menu", title: "Menu", done: own > 0 && !demo.length, text: `${own} of your own item(s)${demo.length ? `, ${demo.length} demo item(s) still on (${demo.join(", ")})` : ""}.` },
      { id: "printers", title: "Printers", done: !!(cfg.kitchen.ip && cfg.receipt.ip), text: `Kitchen ${cfg.kitchen.ip || "not set"} · Bill ${cfg.receipt.ip || "not set"}${cfg.slipMode === "image" ? " · Urdu picture slips" : ""}. Cashier > Printers, then Test.`, link: "/cashier.html" },
      { id: "staff", title: "Staff", done: (by.cashier || 0) + (by.waiter || 0) > 0, text: ["manager", "cashier", "waiter", "kitchen", "rider"].map((r) => `${by[r] || 0} ${r}`).join(" · ") + ". Every person their own PIN.", link: "/staff.html" },
      { id: "backup", title: "Backup", done: !!(bk.enabled && (String(bk.extraFolder || "").trim() || cl.enabled)), text: `Daily backup ${bk.enabled ? "at " + bk.time : "OFF"} · second copy (USB) ${String(bk.extraFolder || "").trim() || "not set"} · online ${cl.enabled ? "on" : "off"}. Keep at least one copy away from this PC: Cashier > Backup, or Online backup.`, link: "/cloud.html" },
      { id: "license", title: "License", done: !!lic && lic.state === "licensed", text: lic ? lic.message : "", link: "/license.html" },
      { id: "drawer", title: "Cash drawer", done: !!day, text: day ? (day.closed ? "Today is closed." : "Today is open.") : "Open the day with the cash in the drawer.", link: "/cash.html" },
    ];
    res.json({ steps, done: steps.filter((s) => s.done).length, total: steps.length, shop: { shopName: cfg.shopName, shopPhone: cfg.shopPhone, shopAddress: cfg.shopAddress || "", footer: cfg.footer } });
  }));
}
module.exports = { mount, parseMenu, SAMPLE };
