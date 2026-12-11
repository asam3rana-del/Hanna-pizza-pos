// SQLite database + schema + sample menu
const path = require("path");
const fs = require("fs");

// Normally the better-sqlite3 library. If it is not installed (for example on an Android phone in Termux, where it cannot be
// built), fall back to the SQLite that is built into Node.js 22.13 or newer (node:sqlite) behind the same small interface.
function openDatabase(file) {
  try { const Database = require("better-sqlite3"); return new Database(file); }
  catch (e) {
    if (e.code !== "MODULE_NOT_FOUND" && !/better_sqlite3|bindings|NODE_MODULE_VERSION|invalid ELF|dlopen/i.test(String(e.message))) throw e;
    let DatabaseSync;
    try { ({ DatabaseSync } = require("node:sqlite")); }
    catch { throw new Error("better-sqlite3 is not installed and this Node.js has no built-in SQLite. Run npm install, or use Node.js 22.13 or newer."); }
    if (!openDatabase.said) console.log("Using Node's built-in SQLite (better-sqlite3 not available).");
    openDatabase.said = true;
    const d = new DatabaseSync(file);
    let depth = 0;
    return {
      exec: (sql) => d.exec(sql),
      pragma: (s) => { try { d.exec("PRAGMA " + s); } catch {} },
      prepare: (sql) => { const st = d.prepare(sql); return { run: (...a) => st.run(...a), get: (...a) => st.get(...a), all: (...a) => st.all(...a) }; },
      transaction: (fn) => (...a) => {            // nested calls become savepoints, like better-sqlite3
        const sp = "sp" + depth;
        d.exec(depth === 0 ? "BEGIN" : "SAVEPOINT " + sp); depth++;
        try { const r = fn(...a); depth--; d.exec(depth === 0 ? "COMMIT" : "RELEASE " + sp); return r; }
        catch (err) { depth--; try { d.exec(depth === 0 ? "ROLLBACK" : "ROLLBACK TO " + sp + "; RELEASE " + sp); } catch {} throw err; }
      },
      backup: async (dest) => { try { fs.unlinkSync(dest); } catch {} d.exec("VACUUM INTO '" + String(dest).replace(/'/g, "''") + "'"); },
      close: () => d.close()
    };
  }
}

const db = openDatabase(path.join(__dirname, "pizza.db"));
db.pragma("journal_mode = WAL");
db.pragma("synchronous = FULL");   // Step 263: a finished order is on the disk even if the power goes the next moment (better-sqlite3 defaults to NORMAL in WAL)
db.pragma("foreign_keys = ON");

db.exec(`
CREATE TABLE IF NOT EXISTS menu_items (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  name      TEXT NOT NULL,
  category  TEXT NOT NULL DEFAULT 'Pizza',
  active    INTEGER NOT NULL DEFAULT 1
);

-- one row per size, e.g. (Fajita, Small, 600), (Fajita, Large, 1400)
CREATE TABLE IF NOT EXISTS menu_prices (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id   INTEGER NOT NULL REFERENCES menu_items(id) ON DELETE CASCADE,
  size      TEXT NOT NULL DEFAULT 'Regular',
  price     REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS orders (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  order_no       INTEGER NOT NULL,            -- daily counter shown to kitchen/customer
  order_date     TEXT NOT NULL,               -- YYYY-MM-DD (local)
  type           TEXT NOT NULL DEFAULT 'dine-in', -- dine-in | takeaway | delivery
  table_no       TEXT,
  customer_name  TEXT,
  phone          TEXT,
  address        TEXT,
  status         TEXT NOT NULL DEFAULT 'new', -- new | preparing | ready | served | completed | cancelled
  subtotal       REAL NOT NULL DEFAULT 0,
  discount       REAL NOT NULL DEFAULT 0,
  total          REAL NOT NULL DEFAULT 0,
  paid           REAL NOT NULL DEFAULT 0,
  payment_method TEXT,
  note           TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS order_items (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id   INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  item_name  TEXT NOT NULL,
  size       TEXT,
  qty        INTEGER NOT NULL DEFAULT 1,
  unit_price REAL NOT NULL,
  line_total REAL NOT NULL,
  note       TEXT
);

CREATE INDEX IF NOT EXISTS idx_orders_date   ON orders(order_date);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
CREATE INDEX IF NOT EXISTS idx_items_order   ON order_items(order_id);
`);

// ---- staff, login sessions, audit trail, general settings (step 8) ----
db.exec(`
CREATE TABLE IF NOT EXISTS staff (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  name      TEXT NOT NULL,
  role      TEXT NOT NULL,                 -- waiter | cashier | manager | kitchen
  pin_hash  TEXT NOT NULL,                 -- salted scrypt hash, the PIN itself is never stored
  active    INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,             -- sha256 of the login token
  staff_id   INTEGER NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  last_seen  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS audit_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  at         TEXT NOT NULL,
  staff_id   INTEGER,
  staff_name TEXT,
  action     TEXT NOT NULL,
  detail     TEXT
);
CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_at ON audit_log(at);
`);
// older databases: remember which staff member took the order
if (!db.prepare("PRAGMA table_info(orders)").all().some((c) => c.name === "created_by")) {
  db.exec("ALTER TABLE orders ADD COLUMN created_by TEXT");
}

// ---- payments ledger + cash drawer / day closing (step 9) ----
db.exec(`
CREATE TABLE IF NOT EXISTS payments (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id  INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  order_no  INTEGER,
  date      TEXT NOT NULL,                 -- business date the money was received
  at        TEXT NOT NULL,
  method    TEXT NOT NULL DEFAULT 'cash',  -- cash | card | easypaisa | bank
  tendered  REAL NOT NULL,                 -- what the customer handed over
  applied   REAL NOT NULL,                 -- what counts as sale money (tendered minus change)
  staff     TEXT
);
CREATE TABLE IF NOT EXISTS cash_days (
  date          TEXT PRIMARY KEY,          -- business date
  opening_cash  REAL NOT NULL,
  opened_by     TEXT,
  opened_at     TEXT NOT NULL,
  closed        INTEGER NOT NULL DEFAULT 0,
  expected_cash REAL,
  counted_cash  REAL,
  difference    REAL,                      -- counted minus expected (negative = cash is short)
  note          TEXT,
  closed_by     TEXT,
  closed_at     TEXT,
  snapshot      TEXT                       -- JSON: the day's sales summary at the moment of closing
);
CREATE TABLE IF NOT EXISTS cash_moves (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  date    TEXT NOT NULL,
  at      TEXT NOT NULL,
  kind    TEXT NOT NULL,                   -- in | out
  amount  REAL NOT NULL,
  reason  TEXT NOT NULL,
  staff   TEXT
);
CREATE INDEX IF NOT EXISTS idx_payments_date ON payments(date);
CREATE INDEX IF NOT EXISTS idx_moves_date    ON cash_moves(date);
`);

// ---- order editing, refunds (step 10) ----
const addColumn = (table, col, def) => {
  if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
};
addColumn("orders", "kitchen_changes", "TEXT");                 // JSON list of changes the kitchen has not seen yet
addColumn("orders", "edit_count", "INTEGER NOT NULL DEFAULT 0");
addColumn("orders", "refunded", "REAL NOT NULL DEFAULT 0");     // total money handed back to the customer
addColumn("order_items", "fresh", "INTEGER NOT NULL DEFAULT 0"); // 1 = added/changed after the kitchen got the order, not yet seen
// ---- Step 42: a standing note per customer phone (gate code, "no onion ever", bell is broken), keyed by the last 10 digits ----
db.exec(`CREATE TABLE IF NOT EXISTS customer_notes (
  phone_key  TEXT PRIMARY KEY,
  note       TEXT NOT NULL,
  updated_by TEXT,
  updated_at TEXT NOT NULL
)`);
// ---- Urdu names for the kitchen (step 13) ----
addColumn("menu_items", "name_ur", "TEXT");
addColumn("order_items", "share", "REAL NOT NULL DEFAULT 1");   // Step 242: how much of the item's recipe one piece uses (0.5 = one half of a half & half pizza)
addColumn("order_items", "part", "INTEGER NOT NULL DEFAULT 0");   // Step 241: 1 = a part of a deal (price 0; the deal line holds the price)
db.exec(`CREATE TABLE IF NOT EXISTS deal_parts (   -- Step 241: what a deal holds. item_name = a fixed item; category = the customer chooses any item of it
  id INTEGER PRIMARY KEY AUTOINCREMENT, deal_id INTEGER NOT NULL REFERENCES menu_items(id) ON DELETE CASCADE, pos INTEGER NOT NULL,
  item_name TEXT, category TEXT, size TEXT NOT NULL DEFAULT 'Regular', qty INTEGER NOT NULL DEFAULT 1
)`);
addColumn("order_items", "parent_id", "INTEGER");   // Step 240: an extra / topping line belongs to this pizza line (NULL = a normal line)
addColumn("order_items", "name_ur", "TEXT");     // copied when the order is taken, like the price

// ---- stock / ingredients (step 15) ----
addColumn("payments", "payer", "TEXT");        // "Person 2": who paid this part when the bill was split between people
addColumn("orders", "split_cfg", "TEXT");        // JSON: how the bill is split between people (mode, people, item assignment)
addColumn("orders", "delivery_zone", "TEXT");                     // Step 27: delivery area chosen for the order (NULL = the standard charge)
addColumn("orders", "delivery_fee", "REAL NOT NULL DEFAULT 0");   // delivery charge, part of total but not of subtotal/discount
addColumn("orders", "stock_tracked", "INTEGER NOT NULL DEFAULT 0");   // 1 = this order's ingredients were taken off the stock
db.exec(`
CREATE TABLE IF NOT EXISTS ingredients (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  name    TEXT NOT NULL UNIQUE COLLATE NOCASE,
  unit    TEXT NOT NULL DEFAULT 'pcs',           -- kg, g, ltr, pcs ...
  qty     REAL NOT NULL DEFAULT 0,               -- what is in the shop now (can go below 0 when the count is behind)
  min_qty REAL NOT NULL DEFAULT 0,               -- alert when stock falls to this level
  active  INTEGER NOT NULL DEFAULT 1
);
-- how much of an ingredient ONE portion of a menu item (one size) uses
CREATE TABLE IF NOT EXISTS recipe_lines (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id       INTEGER NOT NULL REFERENCES menu_items(id) ON DELETE CASCADE,
  size          TEXT NOT NULL DEFAULT 'Regular',
  ingredient_id INTEGER NOT NULL REFERENCES ingredients(id) ON DELETE CASCADE,
  qty           REAL NOT NULL,
  UNIQUE (item_id, size, ingredient_id)
);
-- what was actually taken off the stock for each order (so edits and cancels give back exactly that)
CREATE TABLE IF NOT EXISTS order_usage (
  order_id      INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  ingredient_id INTEGER NOT NULL REFERENCES ingredients(id) ON DELETE CASCADE,
  qty           REAL NOT NULL,
  PRIMARY KEY (order_id, ingredient_id)
);
CREATE TABLE IF NOT EXISTS stock_moves (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  ingredient_id INTEGER NOT NULL REFERENCES ingredients(id) ON DELETE CASCADE,
  at            TEXT NOT NULL,
  date          TEXT NOT NULL,                   -- business date
  delta         REAL NOT NULL,                   -- + added to stock, - taken off
  kind          TEXT NOT NULL,                   -- sale | restore | purchase | waste | count
  order_id      INTEGER,
  order_no      INTEGER,
  note          TEXT,
  staff         TEXT
);
CREATE INDEX IF NOT EXISTS idx_moves_ing  ON stock_moves(ingredient_id, id);
CREATE INDEX IF NOT EXISTS idx_smoves_day ON stock_moves(date);
`);
addColumn("ingredients", "cost", "REAL NOT NULL DEFAULT 0");   // Step 31: what one unit costs (Rs per kg / pcs...), 0 = not entered
addColumn("stock_moves", "paid", "REAL");   // Step 36: what was paid in total for a purchase (Rs), NULL = not written down
addColumn("stock_moves", "supplier", "TEXT");   // Step 37: who the purchase was bought from (free text)
db.exec(`CREATE TABLE IF NOT EXISTS expenses (   -- Step 157: bills paid from outside the drawer (rent, salary by bank, electricity...), manager only
  id INTEGER PRIMARY KEY AUTOINCREMENT, date TEXT NOT NULL, at TEXT NOT NULL, amount REAL NOT NULL, category TEXT NOT NULL,
  reason TEXT NOT NULL, method TEXT NOT NULL, staff TEXT
);
CREATE INDEX IF NOT EXISTS idx_expenses_date ON expenses(date);`);
db.exec(`CREATE TABLE IF NOT EXISTS monthly_bills (   -- Step 158: bills that come every month (rent, electricity, salary...), manager only
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, amount REAL NOT NULL, category TEXT NOT NULL, method TEXT NOT NULL,
  due_day INTEGER NOT NULL, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL
);`);
addColumn("expenses", "bill_id", "INTEGER");   // Step 158: the monthly bill this expense paid (NULL = ordinary expense)
addColumn("expenses", "bill_month", "TEXT");   // Step 158: which month it paid, like 2026-10
addColumn("cash_moves", "category", "TEXT");   // Step 156: what a cash-out was for (Gas, Rent, Salary...); NULL = written before this step
addColumn("stock_moves", "drawer_id", "INTEGER");   // Step 149: the cash_moves row written when the money came out of the drawer
addColumn("stock_moves", "cash_paid", "REAL");   // Step 148: how much of "paid" was handed over at once; NULL = all of it. The rest is owed to the supplier
db.exec(`CREATE TABLE IF NOT EXISTS supplier_payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT, supplier TEXT NOT NULL, amount REAL NOT NULL, date TEXT NOT NULL, at TEXT NOT NULL, staff TEXT, note TEXT
)`);
addColumn("supplier_payments", "drawer_id", "INTEGER");   // Step 151: the cash_moves row written when this payment came out of the drawer (to undo it)
addColumn("stock_moves", "cost_before", "REAL");   // Step 147: the cost of one unit just before this purchase (to undo it)
addColumn("stock_moves", "cost_after", "REAL");   // Step 143: cost of one unit right after this purchase (average of old stock + new), NULL = cost not touched
// Step 33: what the ingredients of an order cost when the order was taken (Rs, whole line). NULL = not known (no cost was entered then).
{
  const hadCol = db.prepare("PRAGMA table_info(order_usage)").all().some((c) => c.name === "cost");
  addColumn("order_usage", "cost", "REAL");
  if (!hadCol) db.prepare("UPDATE order_usage SET cost = ROUND(qty * (SELECT g.cost FROM ingredients g WHERE g.id = order_usage.ingredient_id), 4) WHERE (SELECT g.cost FROM ingredients g WHERE g.id = order_usage.ingredient_id) > 0").run();   // older orders: freeze at today's cost, once
}

// Step 34: what the recipe of one piece cost when the order was taken (Rs). NULL = no recipe / no cost then (reports use today's recipe for it).
{
  const had = db.prepare("PRAGMA table_info(order_items)").all().some((c) => c.name === "cost_each");
  addColumn("order_items", "cost_each", "REAL");
  if (!had) {   // older orders: freeze once at today's recipes and costs
    const unit = db.prepare("SELECT SUM(rl.qty * g.cost) c FROM recipe_lines rl JOIN ingredients g ON g.id = rl.ingredient_id WHERE rl.item_id = (SELECT id FROM menu_items WHERE name = ? ORDER BY active DESC, id LIMIT 1) AND rl.size = ?");
    const set = db.prepare("UPDATE order_items SET cost_each = ? WHERE item_name = ? AND COALESCE(size,'Regular') = ?");
    for (const r of db.prepare("SELECT DISTINCT item_name, COALESCE(size,'Regular') size FROM order_items").all()) {
      const c = unit.get(r.item_name, r.size)?.c;
      if (c > 0) set.run(Math.round(c * 10000) / 10000, r.item_name, r.size);
    }
  }
}

// ---- tables (step 14) ----
addColumn("orders", "merged_into", "INTEGER");      // set on an order whose items were moved into another order (table merge)
db.exec(`
CREATE TABLE IF NOT EXISTS tables (
  id     INTEGER PRIMARY KEY AUTOINCREMENT,
  name   TEXT NOT NULL UNIQUE COLLATE NOCASE,
  seats  INTEGER,
  active INTEGER NOT NULL DEFAULT 1
);
`);

// ---- table reservations (step 24) ----
db.exec(`
CREATE TABLE IF NOT EXISTS reservations (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL,
  phone      TEXT,
  party      INTEGER NOT NULL,
  date       TEXT NOT NULL,          -- YYYY-MM-DD
  time       TEXT NOT NULL,          -- HH:MM (24 hour)
  table_name TEXT,                   -- NULL until a table is chosen
  note       TEXT,
  status     TEXT NOT NULL DEFAULT 'booked',   -- booked | seated | cancelled | no_show
  created_by TEXT,
  created_at TEXT NOT NULL,
  seated_at  TEXT,
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_reservations_date ON reservations(date, time);
`);
addColumn("reservations", "series_id", "INTEGER");   // Step 26: bookings made together as "every week" share the id of the first one

// ---- delivery: riders, hand-over status, cash settlement (step 12) ----
addColumn("orders", "rider_id", "INTEGER");
addColumn("orders", "rider_name", "TEXT");
addColumn("orders", "delivery_status", "TEXT");     // NULL | assigned | out | delivered | failed
addColumn("orders", "out_at", "TEXT");
addColumn("orders", "delivered_at", "TEXT");
addColumn("orders", "ready_at", "TEXT");
addColumn("orders", "discount_reason", "TEXT");   // Step 60: why a discount was given (optional, 60 characters)           // Step 53: first time the kitchen marked the order Ready (NULL = never / older orders)
addColumn("orders", "delivery_note", "TEXT");
addColumn("orders", "cancel_reason", "TEXT");     // Step 61: why an order was cancelled (optional, 60 characters)
db.exec(`
CREATE TABLE IF NOT EXISTS riders (
  id     INTEGER PRIMARY KEY AUTOINCREMENT,
  name   TEXT NOT NULL,
  phone  TEXT,
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS rider_settlements (   -- cash a rider handed over after deliveries
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  rider_id   INTEGER NOT NULL,
  rider_name TEXT,
  date       TEXT NOT NULL,
  at         TEXT NOT NULL,
  expected   REAL NOT NULL,
  counted    REAL NOT NULL,
  difference REAL NOT NULL,                      -- counted minus expected (negative = rider is short)
  orders     TEXT NOT NULL,                      -- JSON list of order numbers
  note       TEXT,
  staff      TEXT
);
CREATE INDEX IF NOT EXISTS idx_settle_date ON rider_settlements(date);
`);
addColumn("riders", "staff_id", "INTEGER");   // Step 243: the rider's own login (staff with role rider), NULL = no login
db.exec(`
CREATE TABLE IF NOT EXISTS delivery_failures (   -- Step 62: one row each time a delivery is marked "Not delivered"
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id   INTEGER NOT NULL,
  order_no   INTEGER,
  date       TEXT NOT NULL,
  at         TEXT NOT NULL,
  rider_name TEXT,
  reason     TEXT NOT NULL,
  total      REAL NOT NULL DEFAULT 0,
  staff      TEXT
);
CREATE TABLE IF NOT EXISTS refunds (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  order_no INTEGER,
  date     TEXT NOT NULL,                  -- business date the money was handed back
  at       TEXT NOT NULL,
  method   TEXT NOT NULL DEFAULT 'cash',
  amount   REAL NOT NULL,
  reason   TEXT NOT NULL,
  staff    TEXT
);
CREATE INDEX IF NOT EXISTS idx_refunds_date ON refunds(date);
`);

// Orders paid before the ledger existed get one ledger row each (safe to run on every start).
db.backfillPayments = () => db.prepare(
  `INSERT INTO payments (order_id, order_no, date, at, method, tendered, applied, staff)
   SELECT o.id, o.order_no, o.order_date, o.updated_at, LOWER(COALESCE(o.payment_method, 'cash')),
          o.paid, MIN(o.paid, o.total), o.created_by
   FROM orders o WHERE o.paid > 0 AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.order_id = o.id)`).run().changes;
db.backfillPayments();

// Seed a small sample menu the first time only
if (db.prepare("SELECT COUNT(*) c FROM menu_items").get().c === 0) {
  const addItem = db.prepare("INSERT INTO menu_items (name, category) VALUES (?, ?)");
  const addPrice = db.prepare("INSERT INTO menu_prices (item_id, size, price) VALUES (?, ?, ?)");
  const seed = db.transaction(() => {
    const pizzas = [
      ["Chicken Tikka", [["Small", 700], ["Medium", 1100], ["Large", 1500]]],
      ["Fajita", [["Small", 700], ["Medium", 1100], ["Large", 1500]]],
      ["Cheese Lover", [["Small", 650], ["Medium", 1000], ["Large", 1400]]],
    ];
    for (const [name, prices] of pizzas) {
      const id = addItem.run(name, "Pizza").lastInsertRowid;
      prices.forEach(([s, p]) => addPrice.run(id, s, p));
    }
    const sides = [["Fries", 250], ["Garlic Bread", 350], ["Cold Drink", 120]];
    for (const [name, price] of sides) {
      const id = addItem.run(name, "Sides & Drinks").lastInsertRowid;
      addPrice.run(id, "Regular", price);
    }
  });
  seed();
}

db.openFile = openDatabase;   // Step 262: open ANOTHER database file (a backup) to check it
module.exports = db;
