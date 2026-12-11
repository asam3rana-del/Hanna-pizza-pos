// Step 158: monthly bills (rent, electricity, salary...). The manager writes each bill once (amount, due day); every month it shows as
// Paid / Due / Late / Coming up. "Pay" writes an ordinary expense (Step 157) marked with the bill and the month, so Reports count it as
// always; deleting that expense makes the bill unpaid again. Nothing is paid automatically.
const db = require("./db");

const money = (n) => Math.round(Number(n) * 100) / 100;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dayNo = (s) => { const [y, m, d] = s.split("-").map(Number); return Date.UTC(y, m - 1, d) / 86400000; };

// due day 31 in a 30-day month (or 29/30 in February) means the last day of that month
function dueDate(month, day) {
  const [y, m] = month.split("-").map(Number), last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${month}-${String(Math.min(day, last)).padStart(2, "0")}`;
}
function monthLabel(month) { const [y, m] = month.split("-").map(Number); return `${MONTHS[m - 1]} ${y}`; }

// Step 159 (rebuilt): month `month` moved `n` months back, like 2026-10 -> 2026-09
function monthBack(month, n) { const [y, m] = month.split("-").map(Number), d = new Date(Date.UTC(y, m - 1 - n, 1)); return d.toISOString().slice(0, 7); }
const EARLIER_MONTHS = 6;

// All active bills for the month of `today`, worst first (late, due today, coming up, paid).
// Step 159 (rebuilt): unpaid bills of up to 6 earlier months stay in the list (red "N days late", name with the month, on top),
// but only months whose due date was on or after the day the bill was written (a bill written today is not late for last month).
function list(today) {
  const month = today.slice(0, 7);
  const paid = db.prepare("SELECT id, date, amount FROM expenses WHERE bill_id = ? AND bill_month = ? ORDER BY id DESC LIMIT 1");
  const rows = [];
  for (const b of db.prepare("SELECT * FROM monthly_bills WHERE active = 1 ORDER BY due_day, name").all()) {
    const base = { id: b.id, name: b.name, amount: money(b.amount), category: b.category, method: b.method, due_day: b.due_day };
    const due = dueDate(month, b.due_day), p = paid.get(b.id, month), diff = dayNo(due) - dayNo(today);
    const status = p ? "paid" : diff < 0 ? "late" : diff === 0 ? "due" : "upcoming";
    rows.push({ ...base, month, monthLabel: monthLabel(month), earlier: false, due_date: due, status, days: status === "late" ? -diff : status === "upcoming" ? diff : 0, paid_on: p ? p.date : null, paid_amount: p ? money(p.amount) : null, expense_id: p ? p.id : null });
    const wd = new Date(b.created_at), written = isNaN(wd) ? "" : `${wd.getFullYear()}-${String(wd.getMonth() + 1).padStart(2, "0")}-${String(wd.getDate()).padStart(2, "0")}`;   // the PC's own date
    for (let n = 1; n <= EARLIER_MONTHS; n++) {
      const m = monthBack(month, n), d = dueDate(m, b.due_day);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(written) || d < written) break;   // older months are older still
      if (paid.get(b.id, m)) continue;
      rows.push({ ...base, month: m, monthLabel: monthLabel(m), earlier: true, due_date: d, status: "late", days: dayNo(today) - dayNo(d), paid_on: null, paid_amount: null, expense_id: null });
    }
  }
  const rank = { late: 0, due: 1, upcoming: 2, paid: 3 };
  rows.sort((a, b) => (b.earlier - a.earlier) || rank[a.status] - rank[b.status] || a.due_date.localeCompare(b.due_date) || a.name.localeCompare(b.name));
  const open = rows.filter((r) => r.status !== "paid"), earlier = rows.filter((r) => r.earlier);
  return { month, monthLabel: monthLabel(month), rows, lateCount: rows.filter((r) => r.status === "late").length, dueCount: rows.filter((r) => r.status === "due").length,
    unpaidTotal: money(open.reduce((a, r) => a + r.amount, 0)), paidTotal: money(rows.reduce((a, r) => a + (r.paid_amount || 0), 0)),
    earlierCount: earlier.length, earlierTotal: money(earlier.reduce((a, r) => a + r.amount, 0)) };
}

module.exports = { list, dueDate, monthLabel, monthBack, EARLIER_MONTHS };
