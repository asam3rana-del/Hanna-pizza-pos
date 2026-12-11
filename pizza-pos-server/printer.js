// Direct ESC/POS printing to network (LAN) thermal printers, port 9100. No internet needed.
const net = require("net");
const fs = require("fs");
const path = require("path");

const FILE = path.join(__dirname, "printers.json");
const DEFAULTS = {
  shopName: "Pizza Shop",   // Step 238: plain default; each shop writes its own name in Printers > Shop name
  shopPhone: "",
  shopAddress: "",
  footer: "Thank you!",
  width: 42,                       // characters per line: 42 for 80mm paper, 32 for 58mm
  kitchen: { ip: "", port: 9100 },
  receipt: { ip: "", port: 9100 },
  autoKitchen: true,               // print kitchen slip when an order is placed
  autoReceipt: false,              // also print the customer bill when an order is placed
  slipMode: "text",                // "text" = printer's own letters (English only), "image" = slips drawn as pictures by the screen (Urdu works)
  logoOnBill: true                 // Step 264: print the shop's logo (if one is set) at the top of the customer's bill
};

function load() {
  try {
    const s = require("./safefile").readJson(FILE);   // Step 263: falls back to printers.json.bak if the file was cut
    return { ...DEFAULTS, ...s, kitchen: { ...DEFAULTS.kitchen, ...s.kitchen }, receipt: { ...DEFAULTS.receipt, ...s.receipt } };
  } catch { return JSON.parse(JSON.stringify(DEFAULTS)); }
}
function save(input) {
  const cur = load();
  const next = {
    shopName: String(input.shopName ?? cur.shopName).slice(0, 40),
    shopPhone: String(input.shopPhone ?? cur.shopPhone).slice(0, 30),
    shopAddress: String(input.shopAddress ?? cur.shopAddress ?? "").slice(0, 80),
    footer: String(input.footer ?? cur.footer).slice(0, 60),
    width: [32, 42, 48].includes(Number(input.width)) ? Number(input.width) : cur.width,
    kitchen: { ip: String(input.kitchen?.ip ?? cur.kitchen.ip).trim(), port: Number(input.kitchen?.port) || 9100 },
    receipt: { ip: String(input.receipt?.ip ?? cur.receipt.ip).trim(), port: Number(input.receipt?.port) || 9100 },
    autoKitchen: input.autoKitchen === undefined ? cur.autoKitchen : !!input.autoKitchen,
    autoReceipt: input.autoReceipt === undefined ? cur.autoReceipt : !!input.autoReceipt,
    slipMode: input.slipMode === undefined ? cur.slipMode : input.slipMode === "image" ? "image" : "text",
    logoOnBill: input.logoOnBill === undefined ? cur.logoOnBill !== false : !!input.logoOnBill
  };
  require("./safefile").writeJson(FILE, next);   // Step 263: never half-written by a power cut
  return next;
}

// ---- ESC/POS builder ----
const ESC = 0x1b, GS = 0x1d;
class Doc {
  constructor(width) { this.w = width; this.b = []; this.raw(ESC, 0x40); }
  raw(...bytes) { this.b.push(Buffer.from(bytes)); return this; }
  text(s) { this.b.push(Buffer.from(String(s).replace(/[^\x20-\x7e\xa0-\xff\n]/g, "?"), "latin1")); return this; }
  line(s = "") { return this.text(s + "\n"); }
  align(a) { return this.raw(ESC, 0x61, { left: 0, center: 1, right: 2 }[a]); }
  bold(on) { return this.raw(ESC, 0x45, on ? 1 : 0); }
  size(w, h) { return this.raw(GS, 0x21, ((w - 1) << 4) | (h - 1)); }   // 1..8
  rule(ch = "-") { return this.line(ch.repeat(this.w)); }
  row(left, right) {                                                   // left text, right-aligned value
    const space = Math.max(1, this.w - String(left).length - String(right).length);
    if (String(left).length + String(right).length + 1 > this.w) {
      const keep = this.w - String(right).length - 1;
      left = String(left).slice(0, Math.max(1, keep));
    }
    return this.line(left + " ".repeat(Math.max(1, this.w - String(left).length - String(right).length)) + right);
  }
  cut() { return this.raw(ESC, 0x64, 4).raw(GS, 0x56, 0x42, 0x00); }   // feed + partial cut
  beep() { return this.raw(ESC, 0x42, 2, 2); }                          // ignored by printers without a buzzer
  // Step 264: a black-and-white picture (the logo), put in the middle of the paper (58 mm = 384 dots, 80 mm = 576 dots)
  image(r) {
    const paper = this.w <= 32 ? 384 : 576, w = Math.min(r.width, paper), rb = w / 8, src = Buffer.from(r.data, "base64"), srb = r.width / 8;
    const pad = Math.floor((paper - w) / 16), out = paper / 8;        // left margin in bytes
    const rows = Buffer.alloc(out * r.height);
    for (let y = 0; y < r.height; y++) src.copy(rows, y * out + pad, y * srb, y * srb + rb);
    this.raw(ESC, 0x61, 0);
    for (let y = 0; y < r.height; y += 128) {
      const h = Math.min(128, r.height - y);
      this.raw(GS, 0x76, 0x30, 0, out & 255, out >> 8, h & 255, h >> 8);
      this.b.push(rows.subarray(y * out, (y + h) * out));
    }
    return this;
  }
  build() { return Buffer.concat(this.b); }
}

const money = (n) => String(Math.round(n));
const label = (i) => i.share > 0 && i.share < 1 ? `1/2 ${i.item_name}` : `${i.qty} x ${i.item_name}${i.size && i.size !== "Regular" ? " (" + i.size + ")" : ""}`;   // Step 242: a half
const where = (o) => o.type === "dine-in" ? (o.table_no ? "TABLE " + o.table_no : "DINE-IN") : o.type.toUpperCase();
const stamp = (iso) => new Date(iso).toLocaleString("en-GB", { hour12: false }).replace(",", "");

// Step 257: an extra / crust on a pizza that is inside a deal (its parent line is a deal part)
const inDeal = (o, i) => !!(i.parent_id && (o.items || []).some((p) => p.id === i.parent_id && p.part));

function kitchenSlip(o, cfg, opts = {}) {
  const d = new Doc(cfg.width).beep();
  d.align("center").bold(true).size(2, 2).line(opts.reprint ? "KITCHEN (REPRINT)" : "KITCHEN").size(3, 3).line("#" + o.order_no).size(2, 2).line(where(o)).size(1, 1).bold(false);
  d.line(stamp(o.created_at)).align("left").rule("=");
  for (const i of o.items) {
    if (i.part) { d.bold(true).line("    - " + label(i)).bold(false); continue; }               // Step 241: what is inside a deal
    if (i.parent_id) { d.bold(true).line((inDeal(o, i) ? "      + " : "    + ") + i.item_name).bold(false); continue; }   // Step 240: extra / topping under its pizza (257: deeper under a deal's pizza)
    d.bold(true).size(1, 2).line(label(i)).size(1, 1).bold(false);
    if (i.note) d.line("   >> " + i.note);
  }
  d.rule("=");
  if (o.note) d.bold(true).line("NOTE: " + o.note).bold(false);
  if (o.type === "delivery") {
    if (o.delivery_zone) d.bold(true).line("AREA: " + o.delivery_zone).bold(false);
    d.line("Ph: " + (o.phone || "")).line((o.address || ""));
    if (o.customer_note) d.bold(true).line("CUSTOMER: " + o.customer_note).bold(false);   // Step 43
  }
  return d.cut().build();
}

// Printed when an order is edited after the kitchen already got it: what changed, then the full order as it is now.
function changeSlip(o, changes, cfg) {
  const d = new Doc(cfg.width).beep();
  d.align("center").bold(true).size(2, 2).line("ORDER CHANGED").size(3, 3).line("#" + o.order_no).size(2, 2).line(where(o)).size(1, 1).bold(false);
  d.line(stamp(new Date().toISOString())).align("left").rule("=");
  for (const c of changes) d.bold(true).size(1, 2).line(c).size(1, 1).bold(false);
  d.rule("=").line("FULL ORDER NOW:");
  for (const i of o.items) {
    d.bold(true).line((i.fresh ? "* " : "  ") + (i.part ? "    - " + label(i) : i.parent_id ? (inDeal(o, i) ? "      + " : "    + ") + i.item_name : label(i))).bold(false);   // Step 240 / 241
    if (i.note) d.line("     >> " + i.note);
  }
  d.rule("=");
  if (o.note) d.bold(true).line("NOTE: " + o.note).bold(false);
  return d.cut().build();
}

const dmy = (iso) => { const d = new Date(iso); const z = (n) => String(n).padStart(2, "0"); return `${z(d.getDate())}/${z(d.getMonth() + 1)}/${String(d.getFullYear()).slice(2)}`; };
const hm = (iso) => new Date(iso).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: true }).toLowerCase();
const typeName = (o) => ({ "dine-in": "Dine-In", takeaway: "Take Away", delivery: "Delivery" }[o.type] || o.type);
const cashIn = (o) => ((o.pay_summary || []).find((q) => q.method === "cash") || {}).tendered || 0;

function receiptSlip(o, cfg) {
  const d = new Doc(cfg.width);
  const lg = cfg.logoOnBill !== false && require("./logo").get();   // Step 264
  if (lg) d.image(lg.raster).raw(ESC, 0x64, 1);
  d.align("center").bold(true).size(2, 2).line(cfg.shopName).size(1, 1).bold(false);
  if (cfg.shopAddress) d.line(cfg.shopAddress);
  if (cfg.shopPhone) d.line(cfg.shopPhone);
  d.align("left").rule();
  if (o.paid >= o.total && o.total > 0) d.align("center").bold(true).line("Paid").bold(false).align("left");
  d.bold(true).row("Token# " + o.order_no, o.type === "dine-in" && o.table_no ? "Table# " + o.table_no : "").bold(false);
  d.row("Invoice#: " + o.id, "Date: " + dmy(o.created_at) + " " + hm(o.created_at));
  d.row("Order Type: " + typeName(o), "User: " + (o.created_by || ""));
  d.rule().align("center").bold(true).line("Order Detail").bold(false).align("left");
  d.row("", "Qty  Rate  Total");
  for (const i of o.items) {
    if (i.part) { d.line("  - " + label(i)); continue; }   // Step 241: inside a deal, no price of its own
    d.line((i.parent_id ? (inDeal(o, i) ? "    + " : "  + ") : "") + i.item_name + (!i.parent_id && i.size && i.size !== "Regular" ? " " + i.size : ""));   // Step 240: "+ Extra Cheese"
    d.row("   " + i.qty + " x " + money(i.unit_price ?? i.line_total / (i.qty || 1)), money(i.line_total));
  }
  d.rule().row("Sub Total", money(o.subtotal) + " Rs");
  if (o.discount > 0) d.row("Discount", "-" + money(o.discount) + " Rs");
  if (o.delivery_fee > 0) d.row("Delivery charge", money(o.delivery_fee) + " Rs");
  d.bold(true).size(1, 2).row("GRAND TOTAL", money(o.total) + " Rs").size(1, 1).bold(false);
  if (o.paid > 0) {
    const ps = (o.pay_summary || []).filter((q) => q.tendered > 0);
    if (o.payers && o.payers.length) o.payers.forEach((q) => d.row(q.payer + " (" + q.methods.join("/") + ")", money(q.amount) + " Rs"));
    else if (ps.length > 1) ps.forEach((q) => d.row("Paid (" + q.method + ")", money(q.tendered) + " Rs"));
    else { d.bold(true).row("Payment Mode : " + (o.payment_method || "cash"), money(ps[0] ? ps[0].tendered : o.paid) + " Rs").bold(false); }
    if (cashIn(o) > o.total && ps.length <= 1) d.bold(true).row("Change Due", money(cashIn(o) - o.total) + " Rs").bold(false);
    else if (o.paid < o.total) d.row("Balance due", money(o.total - o.paid) + " Rs");
    if (o.paid_at) d.bold(true).line("Paid At: [" + dmy(o.paid_at).replace(/\//g, "-") + " " + hm(o.paid_at) + "]").bold(false);
    if (o.paid_by) d.bold(true).line("Paid By: " + o.paid_by).bold(false);
  }
  if (o.refunded > 0) d.row("Refunded", "-" + money(o.refunded) + " Rs");
  d.rule().align("center").bold(true).line("Customer Detail").bold(false).align("left");
  d.line(o.customer_name || "Walk in");
  if (o.phone) d.line("Ph: " + o.phone);
  d.line("Order Taker: " + (o.created_by || "")).line("Printed:" + dmy(new Date().toISOString()) + " " + hm(new Date().toISOString()));
  d.rule().align("center");
  if (cfg.footer) d.line(cfg.footer);
  d.line("Software By Hanna Solution");
  return d.cut().build();
}

function send(ip, port, buf) {
  return new Promise((resolve, reject) => {
    if (!ip) return reject(new Error("Printer IP is not set"));
    const sock = net.createConnection({ host: ip, port }, () => sock.end(buf));
    sock.setTimeout(4000, () => { sock.destroy(); reject(new Error("Printer timeout (" + ip + ")")); });
    sock.on("error", (e) => reject(new Error("Cannot reach printer " + ip + ": " + e.code)));
    sock.on("close", (hadErr) => { if (!hadErr) resolve(); });
  });
}

async function printOrder(order, target, opts = {}) {
  const cfg = load();
  if (target === "kitchen") return send(cfg.kitchen.ip, cfg.kitchen.port, kitchenSlip(order, cfg, opts));
  if (target === "receipt") return send(cfg.receipt.ip, cfg.receipt.port, receiptSlip(order, cfg));
  throw new Error("target must be kitchen or receipt");
}

// Raster slip: width/height in dots, data = base64 of packed 1-bit rows. Sent as ESC/POS "GS v 0" in slices.
async function printImage(target, img) {
  if (target !== "kitchen" && target !== "receipt") throw new Error("target must be kitchen or receipt");
  const width = Number(img.width), height = Number(img.height);
  if (!Number.isInteger(width) || width < 8 || width > 832 || width % 8) throw new Error("bad picture width");
  if (!Number.isInteger(height) || height < 1 || height > 8000) throw new Error("bad picture height");
  const bytes = Buffer.from(String(img.data || ""), "base64"), rowBytes = width / 8;
  if (bytes.length !== rowBytes * height) throw new Error("picture data does not match its size");
  const cfg = load(), p = cfg[target];
  const parts = [Buffer.from([ESC, 0x40]), ...(target === "kitchen" ? [Buffer.from([ESC, 0x42, 2, 2])] : [])];
  for (let y = 0; y < height; y += 128) {
    const h = Math.min(128, height - y);
    parts.push(Buffer.from([GS, 0x76, 0x30, 0, rowBytes & 255, rowBytes >> 8, h & 255, h >> 8]), bytes.subarray(y * rowBytes, (y + h) * rowBytes));
  }
  parts.push(Buffer.from([ESC, 0x64, 4, GS, 0x56, 0x42, 0x00]));          // feed + partial cut
  return send(p.ip, p.port, Buffer.concat(parts));
}

async function printChange(order, changes) {
  const cfg = load();
  return send(cfg.kitchen.ip, cfg.kitchen.port, changeSlip(order, changes, cfg));
}

async function printTest(target) {
  const cfg = load();
  const p = cfg[target];
  if (!p) throw new Error("target must be kitchen or receipt");
  const d = new Doc(cfg.width).align("center").bold(true).size(2, 2).line("TEST PRINT").size(1, 1).bold(false)
    .line(target.toUpperCase() + " printer").line(cfg.shopName).line(new Date().toLocaleString()).rule("=").line("Printer is working.");
  return send(p.ip, p.port, d.cut().build());
}

// Step 246: Z report (day closed) / X report (day still open) on the bill printer. Plain text, so it also works in picture-slip shops.
function zSlip(z, cfg) {
  const d = new Doc(cfg.width), rs = (n) => "Rs " + Math.round(Number(n) || 0).toLocaleString("en-US");
  const hm = (iso) => (iso ? new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) : "");
  d.align("center").bold(true).size(2, 2).line(z.kind === "Z" ? "Z REPORT" : "X REPORT").size(1, 1).line(cfg.shopName).bold(false);
  d.line(z.kind === "Z" ? `Day ${z.date}  Z #${z.zNo}` : `Day ${z.date} (still open)`).line("Printed " + stamp(z.printedAt)).align("left").rule("=");
  const s = z.sales;
  d.bold(true).line("SALES").bold(false);
  d.row("Orders", String(s.orders)).row("Items total", rs(s.gross));
  if (s.discount) d.row(`Discounts (${s.discountOrders})`, "-" + rs(s.discount));
  if (s.deliveryFees) d.row("Delivery charges", rs(s.deliveryFees));
  d.bold(true).row("SALES", rs(s.sales)).bold(false);
  if (s.refunds.amount) d.row(`Refunds (${s.refunds.count})`, "-" + rs(s.refunds.amount));
  d.row("Net sales", rs(s.netSales)).row("Average order", rs(s.avgOrder));
  if (s.cancelled.orders) d.row(`Cancelled (${s.cancelled.orders})`, rs(s.cancelled.value));
  if (s.unpaid) d.row(`Not paid yet (${s.unpaidOrders.length})`, rs(s.unpaid));
  d.rule().bold(true).line("MONEY RECEIVED").bold(false);
  for (const m of z.byMethod) d.row(m.method, rs(m.amount));
  d.row("Total", rs(z.received));
  if (z.byType.length) { d.rule().bold(true).line("BY TYPE").bold(false); for (const t of z.byType) d.row(`${t.type} (${t.orders})`, rs(t.sales)); }
  if (z.drawer) {
    const w = z.drawer;
    d.rule().bold(true).line("CASH DRAWER").bold(false);
    d.row("Opened " + hm(w.openedAt) + " " + (w.openedBy || ""), "").row("Opening cash", rs(w.opening)).row("+ Cash sales", rs(w.cashSales));
    if (w.cashIn) d.row("+ Cash in", rs(w.cashIn));
    if (w.cashOut) d.row("- Cash out", rs(w.cashOut));
    if (w.cashRefunds) d.row("- Cash refunds", rs(w.cashRefunds));
    d.bold(true).row("Expected in drawer", rs(w.expected)).bold(false);
    if (w.counted !== null) {
      d.row("Counted", rs(w.counted));
      d.bold(true).row(w.difference < 0 ? "SHORT" : w.difference > 0 ? "OVER" : "Difference", rs(Math.abs(w.difference))).bold(false);
      d.line("Closed " + hm(w.closedAt) + " by " + (w.closedBy || ""));
      if (w.note) d.line("Note: " + w.note);
    }
    const outs = w.moves.filter((m) => m.kind === "out");
    if (outs.length) { d.line("Cash out:"); for (const m of outs) d.row("  " + (m.category ? m.category + ": " : "") + m.reason, rs(m.amount)); }
    const ins = w.moves.filter((m) => m.kind === "in");
    if (ins.length) { d.line("Cash in:"); for (const m of ins) d.row("  " + m.reason, rs(m.amount)); }
  } else d.rule().line("Cash drawer was not opened this day.");
  if (z.expensesOutside.total) { d.rule().bold(true).line("PAID OUTSIDE THE DRAWER").bold(false); for (const e of z.expensesOutside.rows) d.row("  " + e.category + ": " + e.reason, rs(e.amount)); }
  if (z.byStaff.length) { d.rule().bold(true).line("BY STAFF").bold(false); for (const x of z.byStaff) d.row(`${x.staff} (${x.orders})`, rs(x.sales)); }
  const rd = z.riders;
  if (rd.delivered.length || rd.notHandedIn.length) {
    d.rule().bold(true).line("RIDERS").bold(false);
    for (const x of rd.delivered) d.row(x.rider + " deliveries", String(x.deliveries));
    for (const x of rd.settled) if (x.difference) d.row(x.rider + " cash difference", rs(x.difference));
    for (const x of rd.notHandedIn) d.bold(true).row(`${x.rider} NOT handed in (${x.orders})`, rs(x.due)).bold(false);
  }
  if (z.fuel && (z.fuel.due || z.fuel.paid)) {   // Step 249
    d.rule().bold(true).line("RIDER PETROL").bold(false);
    for (const x of z.fuel.riders) d.row(`${x.rider} (${x.trips} trips)`, rs(x.due) + (x.left ? " NOT PAID" : " paid"));
  }
  if (z.items.length) { d.rule().bold(true).line("ITEMS").bold(false); for (const i of z.items.slice(0, 25)) d.row(`${i.qty} x ${i.name}`, rs(i.sales)); if (z.items.length > 25) d.line(`(+${z.items.length - 25} more items)`); }
  if (z.openOrders) d.rule().bold(true).line(`${z.openOrders} order(s) were still open`).bold(false);
  d.rule("=").align("center").line("Signature: ______________").line("Software By Hanna Solution");
  return d.cut().build();
}
async function printZ(z) { const cfg = load(); return send(cfg.receipt.ip, cfg.receipt.port, zSlip(z, cfg)); }

module.exports = { load, save, printOrder, printChange, printImage, printTest, kitchenSlip, changeSlip, receiptSlip, zSlip, printZ };
