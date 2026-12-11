// CSV downloads of the sales data, for Excel / Google Sheets (manager only, Step 21).
// GET /api/reports/export?kind=orders|items|payments|reservations|cashmoves|expenses|customers|exceptions|unpaid|daily&from=YYYY-MM-DD&to=YYYY-MM-DD
const db = require("./db");
const customers = require("./customers");

const money = (n) => Math.round(Number(n || 0) * 100) / 100;

// One CSV cell. Numbers stay numbers. Text that Excel could run as a formula (starts with = @ + -)
// gets a ' in front, so a customer name like =HYPERLINK(...) can never do anything when the file is opened.
// A phone number such as +92 300 1234567 is left alone (digits and + - ( ) . space only).
function cell(v) {
  if (v === null || v === undefined) return "";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "";
  let s = String(v);
  if (/^[=@\t\r]/.test(s) || (/^[+-]/.test(s) && !/^[+-]?[\d\s().-]+$/.test(s))) s = "'" + s;
  return /[",\r\n]|^\s|\s$/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
// BOM first so Excel reads Urdu (UTF-8) correctly; CRLF line ends like Excel's own files.
function toCsv(header, rows) {
  return "\uFEFF" + [header, ...rows].map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
}

const LIVE = "o.status != 'cancelled'";

const KINDS = {
  orders: {
    header: ["Date", "Order no", "Time", "Type", "Table", "Customer", "Phone", "Address", "Status", "Counts in sales", "Items (qty)",
      "Subtotal", "Discount", "Delivery charge", "Total", "Paid", "Unpaid", "Refunded", "Taken by", "Rider", "Delivery area"],
    rows(from, to) {
      return db.prepare(
        `SELECT o.order_date, o.order_no, strftime('%H:%M', o.created_at, 'localtime') tm, o.type, o.table_no, o.customer_name, o.phone, o.address,
                o.status, o.merged_into, o.subtotal, o.discount, o.delivery_fee, o.total, o.paid, o.refunded, o.created_by, o.rider_name, o.delivery_zone,
                (SELECT COALESCE(SUM(qty),0) FROM order_items WHERE order_id = o.id) qty
         FROM orders o WHERE o.order_date BETWEEN ? AND ? ORDER BY o.order_date, o.order_no, o.id`).all(from, to)
        .map((o) => {
          const live = o.status !== "cancelled";
          return [o.order_date, o.order_no, o.tm, o.type, o.table_no, o.customer_name, o.phone, o.address,
            o.merged_into ? "merged" : o.status, live ? "Yes" : "No", o.qty,
            money(o.subtotal), money(o.discount), money(o.delivery_fee), money(o.total), money(o.paid),
            live ? money(Math.max(o.total - o.paid, 0)) : 0, money(o.refunded), o.created_by, o.rider_name, o.delivery_zone];
        });
    }
  },
  items: {
    header: ["Date", "Order no", "Status", "Counts in sales", "Item", "Size", "Qty", "Unit price", "Line total", "Note"],
    rows(from, to) {
      return db.prepare(
        `SELECT o.order_date, o.order_no, o.status, o.merged_into, oi.item_name, oi.size, oi.qty, oi.unit_price, oi.line_total, oi.note
         FROM order_items oi JOIN orders o ON o.id = oi.order_id
         WHERE o.order_date BETWEEN ? AND ? ORDER BY o.order_date, o.order_no, oi.id`).all(from, to)
        .map((r) => [r.order_date, r.order_no, r.merged_into ? "merged" : r.status, r.status !== "cancelled" ? "Yes" : "No",
          r.item_name, r.size, r.qty, money(r.unit_price), money(r.line_total), r.note]);
    }
  },
  payments: {
    header: ["Date", "Time", "Order no", "Kind", "Method", "Amount", "Customer handed over", "Paid by", "Staff", "Reason"],
    rows(from, to) {
      // money in is positive, refunds are negative, so a column total is the money really kept
      return db.prepare(
        `SELECT date, at, strftime('%H:%M', at, 'localtime') tm, order_no, 'payment' kind, method, applied amount, tendered, payer, staff, NULL reason FROM payments WHERE date BETWEEN ? AND ?
         UNION ALL
         SELECT date, at, strftime('%H:%M', at, 'localtime') tm, order_no, 'refund' kind, method, -amount amount, NULL tendered, NULL payer, staff, reason FROM refunds WHERE date BETWEEN ? AND ?
         ORDER BY date, at`).all(from, to, from, to)
        .map((r) => [r.date, r.tm, r.order_no, r.kind, r.method, money(r.amount), r.tendered == null ? null : money(r.tendered), r.payer, r.staff, r.reason]);
    }
  },
  reservations: {
    header: ["Date", "Time", "Guest", "Phone", "Guests", "Table", "Status", "Note", "Booked by", "Seated at"],
    rows(from, to) {
      const label = { booked: "Waiting", seated: "Seated", cancelled: "Cancelled", no_show: "No-show" };
      return db.prepare(
        `SELECT date, time, name, phone, party, table_name, status, note, created_by, strftime('%H:%M', seated_at, 'localtime') seated
         FROM reservations WHERE date BETWEEN ? AND ? ORDER BY date, time, id`).all(from, to)
        .map((r) => [r.date, r.time, r.name, r.phone, r.party, r.table_name, label[r.status] || r.status, r.note, r.created_by, r.seated]);
    }
  },
  cashmoves: {
    header: ["Date", "Time", "Kind", "Amount", "Reason", "Staff", "Category"],
    rows(from, to) {
      // cash out is negative so a column total is the net change in the drawer from these moves
      return db.prepare(
        `SELECT date, strftime('%H:%M', at, 'localtime') tm, kind, amount, reason, staff, category FROM cash_moves WHERE date BETWEEN ? AND ? ORDER BY date, id`).all(from, to)
        .map((r) => [r.date, r.tm, r.kind === "in" ? "cash in" : "cash out", money(r.kind === "in" ? r.amount : -r.amount), r.reason, r.staff, r.kind === "in" ? "" : (r.category || "No category")]);
    }
  },
  expenses: {   // Step 157: paid outside the drawer
    header: ["Date", "Amount", "Category", "Reason", "Paid by", "Staff"],
    rows(from, to) {
      const label = { bank: "Bank", easypaisa: "Easypaisa/JazzCash", owner: "Owner's pocket", other: "Other" };
      return db.prepare("SELECT date, amount, category, reason, method, staff FROM expenses WHERE date BETWEEN ? AND ? ORDER BY date, id").all(from, to)
        .map((r) => [r.date, money(r.amount), r.category, r.reason, label[r.method] || r.method, r.staff]);
    }
  },
  customers: {
    header: ["Customer", "Phone", "Orders", "Spent", "Average order", "Last order", "Ordered before this period", "Note"],
    rows(from, to) {
      // best spender first; every customer who ordered in the period, not just the top 10 of the screen
      // Step 45: the standing customer note (Step 42) is the last column
      const notes = new Map(db.prepare("SELECT phone_key, note FROM customer_notes").all().map((r) => [r.phone_key, r.note]));
      return customers.list(from, to).map((c) => [c.name, c.phone, c.orders, c.spent, c.avg, c.last, c.before ? "Yes" : "No", notes.get(customers.keyOf(c.phone)) || ""]);
    }
  },
  exceptions: {
    // Step 64: discounts, cancelled orders, refunds and failed deliveries in one list, one line each (filter by Kind in Excel)
    header: ["Date", "Time", "Kind", "Order no", "Amount", "Reason", "Staff", "Rider"],
    rows(from, to) {
      const out = [];
      db.prepare(
        `SELECT order_date d, strftime('%H:%M', created_at, 'localtime') tm, order_no, discount, discount_reason, created_by
         FROM orders WHERE order_date BETWEEN ? AND ? AND status != 'cancelled' AND discount > 0`).all(from, to)
        .forEach((r) => out.push([r.d, r.tm, "Discount", r.order_no, money(r.discount), r.discount_reason, r.created_by, null, r.d + " " + r.tm]));
      db.prepare(
        `SELECT order_date d, strftime('%H:%M', updated_at, 'localtime') tm, order_no, total, cancel_reason, rider_name
         FROM orders WHERE order_date BETWEEN ? AND ? AND status = 'cancelled' AND merged_into IS NULL`).all(from, to)
        .forEach((r) => out.push([r.d, r.tm, "Cancelled order", r.order_no, money(r.total), r.cancel_reason, null, r.rider_name, r.d + " " + r.tm]));
      db.prepare(
        `SELECT date d, strftime('%H:%M', at, 'localtime') tm, order_no, amount, reason, staff FROM refunds WHERE date BETWEEN ? AND ?`).all(from, to)
        .forEach((r) => out.push([r.d, r.tm, "Refund", r.order_no, money(r.amount), r.reason, r.staff, null, r.d + " " + r.tm]));
      db.prepare(
        `SELECT date d, strftime('%H:%M', at, 'localtime') tm, order_no, total, reason, staff, rider_name FROM delivery_failures WHERE date BETWEEN ? AND ?`).all(from, to)
        .forEach((r) => out.push([r.d, r.tm, "Failed delivery", r.order_no, money(r.total), r.reason, r.staff, r.rider_name, r.d + " " + r.tm]));
      return out.sort((a, b) => (a[8] < b[8] ? -1 : a[8] > b[8] ? 1 : 0) || a[3] - b[3]).map((r) => r.slice(0, 8));
    }
  },
  unpaid: {
    // Step 66: every order of the dates that is not cancelled and still owes money (the whole list, not only the first 30 of Reports)
    header: ["Date", "Order no", "Time", "Type", "Table", "Customer", "Phone", "Status", "Total", "Paid", "Still owed", "Taken by", "Rider"],
    rows(from, to) {
      return db.prepare(
        `SELECT order_date d, order_no, strftime('%H:%M', created_at, 'localtime') tm, type, table_no, customer_name, phone, status, total, paid, created_by, rider_name
         FROM orders WHERE order_date BETWEEN ? AND ? AND status != 'cancelled' AND total > paid + 0.004 ORDER BY order_date, order_no`).all(from, to)
        .map((r) => [r.d, r.order_no, r.tm, r.type, r.table_no, r.customer_name, r.phone, r.status, money(r.total), money(r.paid), money(r.total - r.paid), r.created_by, r.rider_name]);
    }
  },
  daily: {
    header: ["Date", "Orders", "Gross", "Discount", "Delivery charges", "Sales", "Unpaid", "Cancelled orders",
      "Received: cash", "Received: card", "Received: easypaisa", "Received: bank", "Received: other", "Refunds", "Money received (after refunds)"],
    rows(from, to) {
      const sales = new Map(db.prepare(
        `SELECT order_date d, COUNT(*) n, COALESCE(SUM(subtotal),0) gross, COALESCE(SUM(discount),0) disc, COALESCE(SUM(delivery_fee),0) fee,
                COALESCE(SUM(total),0) sales, COALESCE(SUM(CASE WHEN total > paid THEN total - paid ELSE 0 END),0) unpaid
         FROM orders WHERE order_date BETWEEN ? AND ? AND status != 'cancelled' GROUP BY order_date`).all(from, to).map((r) => [r.d, r]));
      const cancelled = new Map(db.prepare(
        "SELECT order_date d, COUNT(*) n FROM orders WHERE order_date BETWEEN ? AND ? AND status = 'cancelled' AND merged_into IS NULL GROUP BY order_date").all(from, to).map((r) => [r.d, r.n]));
      const got = new Map(), refunded = new Map();
      const add = (m, d, k, v) => { if (!m.has(d)) m.set(d, {}); m.get(d)[k] = (m.get(d)[k] || 0) + v; };
      const col = (m) => (["cash", "card", "easypaisa", "bank"].includes(m) ? m : "other");
      db.prepare("SELECT date d, method m, COALESCE(SUM(applied),0) v FROM payments WHERE date BETWEEN ? AND ? GROUP BY date, method").all(from, to)
        .forEach((r) => add(got, r.d, col(r.m), r.v));
      db.prepare("SELECT date d, method m, COALESCE(SUM(amount),0) v FROM refunds WHERE date BETWEEN ? AND ? GROUP BY date, method").all(from, to)
        .forEach((r) => { add(got, r.d, col(r.m), -r.v); add(refunded, r.d, "all", r.v); });
      const days = [...new Set([...sales.keys(), ...cancelled.keys(), ...got.keys()])].sort();
      return days.map((d) => {
        const s = sales.get(d) || { n: 0, gross: 0, disc: 0, fee: 0, sales: 0, unpaid: 0 }, g = got.get(d) || {};
        const rec = ["cash", "card", "easypaisa", "bank", "other"].map((k) => money(g[k]));
        return [d, s.n, money(s.gross), money(s.disc), money(s.fee), money(s.sales), money(s.unpaid), cancelled.get(d) || 0,
          ...rec, money((refunded.get(d) || {}).all), money(rec.reduce((a, b) => a + b, 0))];
      });
    }
  }
};

function mount(app, { auth, R, reports }) {
  app.get("/api/reports/export", R("manager"), reports.wrap((req, res) => {
    const kind = String(req.query.kind || "");
    if (!Object.prototype.hasOwnProperty.call(KINDS, kind)) throw new auth.HttpError(400, "kind must be orders, items, payments, reservations, cashmoves, expenses, customers, exceptions, unpaid or daily");
    const { from, to } = reports.range(req.query);
    const k = KINDS[kind], rows = k.rows(from, to);
    const name = `pizza-${kind}_${from}${from === to ? "" : "_to_" + to}.csv`;
    auth.audit(req.user, "report.export", `${kind} ${from}..${to} (${rows.length} rows)`);
    res.set({ "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}"`, "Cache-Control": "no-store" });
    res.send(toCsv(k.header, rows));
  }));
}

module.exports = mount;
module.exports.toCsv = toCsv;
module.exports.cell = cell;
