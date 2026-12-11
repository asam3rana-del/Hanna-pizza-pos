// Step 261: indexes for the lookups a busy shop does all day, so screens stay fast after a year of orders (tested with 55,000 orders:
// the orders of one past day opened in 690 ms before, because every order's payments were found by reading ALL payments).
// Run once at start (after every module has made its tables); CREATE INDEX IF NOT EXISTS is quick when they are already there.
const db = require("./db");
const WANT = [
  ["idx_payments_order", "payments", "order_id"],
  ["idx_refunds_order", "refunds", "order_id"],
  ["idx_items_parent", "order_items", "parent_id"],
  ["idx_orders_rider", "orders", "rider_id, order_date"],
  ["idx_orders_phone", "orders", "phone, order_date, status"],   // covers "first order of each customer" (reports) without reading the orders
  ["idx_smoves_order", "stock_moves", "order_id"],
  ["idx_failures_order", "delivery_failures", "order_id"],
  ["idx_expenses_bill", "expenses", "bill_id, bill_month"],
  ["idx_promo_uses", "promo_uses", "promo_id, phone_key"],
  ["idx_settle_rider", "rider_settlements", "rider_id, date"],
  ["idx_fuel_rider", "fuel_payments", "rider_id, date"],
  ["idx_prices_item", "menu_prices", "item_id"],
  ["idx_recipe_ing", "recipe_lines", "ingredient_id"],
  ["idx_sessions_staff", "sessions", "staff_id"],
];
function ensure() {
  const made = [];
  for (const [name, table, cols] of WANT) {
    const t = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
    if (!t) continue;   // a table this copy does not have (yet)
    const have = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
    if (!cols.split(",").every((c) => have.has(c.trim()))) continue;
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ?").get(name)) continue;
    db.exec(`CREATE INDEX IF NOT EXISTS ${name} ON ${table}(${cols})`);
    made.push(name);
  }
  if (made.length) try { db.exec("ANALYZE"); } catch {}   // lets SQLite pick the new indexes well
  return { made, wanted: WANT.map((w) => w[0]) };
}
module.exports = { ensure, WANT };
