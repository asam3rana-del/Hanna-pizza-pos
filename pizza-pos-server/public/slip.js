// Draws kitchen slips / bills as pictures (so Urdu letters print) and sends them to the thermal printer
// through the server. Needs a screen whose browser can show Urdu (every phone, tablet and Windows PC can).
(function () {
  const FONTS = '"Noto Nastaliq Urdu","Jameel Noori Nastaleeq","Urdu Typesetting","Noto Naskh Arabic","Segoe UI",Tahoma,Arial,sans-serif';
  const isUrdu = (s) => /[؀-ۿ]/.test(String(s));
  const money = (n) => String(Math.round(n));
  const label = (i) => i.share > 0 && i.share < 1 ? `1/2 ${i.item_name}` : `${i.qty} x ${i.item_name}${i.size && i.size !== "Regular" ? " (" + i.size + ")" : ""}`;   // Step 242: a half
  const where = (o) => o.type === "dine-in" ? (o.table_no ? "TABLE " + o.table_no : "DINE-IN") : o.type.toUpperCase();
  const stamp = (iso) => new Date(iso).toLocaleString("en-GB", { hour12: false }).replace(",", "");

  // tiny layout engine: draw lines top to bottom on a tall canvas, then cut it to the used height
  function paper(width) {
    const W = width, M = 8, c = document.createElement("canvas");
    c.width = W; c.height = 5000;
    const x = c.getContext("2d");
    x.fillStyle = "#fff"; x.fillRect(0, 0, W, c.height); x.fillStyle = "#000"; x.textBaseline = "alphabetic";
    let y = 6;
    const font = (size, bold) => (x.font = `${bold ? "bold " : ""}${size}px ${FONTS}`);
    const api = {
      text(text, { size = 24, bold = false, align = "auto" } = {}) {
        text = String(text ?? ""); if (!text) return api;
        const rtl = isUrdu(text), maxW = W - 2 * M;
        font(size, bold); x.direction = rtl ? "rtl" : "ltr";
        const words = text.split(/\s+/), lines = []; let cur = "";
        for (const w of words) {
          const t = cur ? cur + " " + w : w;
          if (cur && x.measureText(t).width > maxW) { lines.push(cur); cur = w; } else cur = t;
        }
        if (cur) lines.push(cur);
        const a = align === "auto" ? (rtl ? "right" : "left") : align;
        for (const ln of lines) {
          y += size * (rtl ? 1.55 : 1.25);
          x.textAlign = a;
          x.fillText(ln, a === "center" ? W / 2 : a === "right" ? W - M : M, y);
          if (rtl) y += size * 0.2;
        }
        return api;
      },
      row(left, right, { size = 24, bold = false } = {}) {
        font(size, bold); x.direction = "ltr";
        const rw = x.measureText(String(right)).width;
        let l = String(left);
        while (l.length > 1 && x.measureText(l).width > W - 2 * M - rw - 10) l = l.slice(0, -1);
        y += size * 1.25;
        x.textAlign = "left"; x.fillText(l, M, y);
        x.textAlign = "right"; x.fillText(String(right), W - M, y);
        return api;
      },
      rule(ch = "-") { y += 8; x.save(); x.lineWidth = ch === "=" ? 3 : 2; x.setLineDash(ch === "=" ? [] : [6, 4]); x.beginPath(); x.moveTo(M, y); x.lineTo(W - M, y); x.stroke(); x.restore(); y += 8; return api; },
      gap(n = 8) { y += n; return api; },
      // Step 264: a picture (the shop logo) in the middle, at most maxW wide
      image(img, maxW = 320, maxH = 200) {
        if (!img) return api;
        const k = Math.min(1, maxW / img.width, maxH / img.height), w = Math.round(img.width * k), h = Math.round(img.height * k);
        const lx = Math.round((W - w) / 2), ly = Math.round(y + 4);
        x.drawImage(img, lx, ly, w, h);
        // the printer has only black and white: dither the logo here (Floyd-Steinberg) so light colours do not vanish
        const id = x.getImageData(lx, ly, w, h), d = id.data, g = new Float32Array(w * h);
        for (let i = 0; i < w * h; i++) { const a = d[i * 4 + 3] / 255; g[i] = 255 * (1 - a) + a * (0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]); }
        for (let yy = 0; yy < h; yy++) for (let xx = 0; xx < w; xx++) {
          const i = yy * w + xx, v = g[i] < 128 ? 0 : 255, e = g[i] - v;
          d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = v; d[i * 4 + 3] = 255;
          if (xx + 1 < w) g[i + 1] += e * 7 / 16;
          if (yy + 1 < h) { if (xx > 0) g[i + w - 1] += e * 3 / 16; g[i + w] += e * 5 / 16; if (xx + 1 < w) g[i + w + 1] += e / 16; }
        }
        x.putImageData(id, lx, ly); y += h + 8;
        return api;
      },
      done() {
        const out = document.createElement("canvas"); out.width = W; out.height = Math.ceil((y + 12) / 8) * 8;
        out.getContext("2d").drawImage(c, 0, 0);
        return out;
      }
    };
    return api;
  }

  const inDeal = (o, i) => !!(i.parent_id && (o.items || []).some((x) => x.id === i.parent_id && x.part));   // Step 257: extra on a deal's pizza
  function itemLines(p, o, { star = false } = {}) {
    for (const i of o.items) {
      if (i.part) { p.text((star ? (i.fresh ? "* " : "  ") : "") + "    - " + label(i) + (i.name_ur ? "  " + i.name_ur : ""), { size: 26, bold: true }); continue; }   // Step 241: inside a deal
      if (i.parent_id) { p.text((star ? (i.fresh ? "* " : "  ") : "") + (inDeal(o, i) ? "      + " : "    + ") + i.item_name + (i.name_ur ? "  " + i.name_ur : ""), { size: 26, bold: true }); continue; }   // Step 240: extra
      p.text((star ? (i.fresh ? "* " : "  ") : "") + label(i), { size: 28, bold: true });
      if (i.name_ur) p.text(i.name_ur, { size: 32, bold: true });
      if (i.note) p.text(">> " + i.note, { size: 24 });
    }
  }

  const builders = {
    kitchen(o, cfg, opts = {}) {
      const p = paper(cfg.px);
      p.text(opts.reprint ? "KITCHEN (REPRINT)" : "KITCHEN", { size: 34, bold: true, align: "center" })
       .text("#" + o.order_no, { size: 80, bold: true, align: "center" })
       .text(where(o), { size: 38, bold: true, align: "center" })
       .text(stamp(o.created_at), { size: 22, align: "center" }).rule("=");
      itemLines(p, o);
      p.rule("=");
      if (o.note) p.text("NOTE: " + o.note, { size: 26, bold: true });
      if (o.type === "delivery") {
        if (o.delivery_zone) p.text("AREA: " + o.delivery_zone, { size: 28, bold: true });
        p.text("Ph: " + (o.phone || ""), { size: 24 }).text(o.address || "", { size: 24 });
        if (o.customer_note) p.text("CUSTOMER: " + o.customer_note, { size: 26, bold: true });   // Step 43
      }
      return p.gap(20).done();
    },
    change(o, cfg, opts = {}) {
      const p = paper(cfg.px);
      p.text("ORDER CHANGED", { size: 34, bold: true, align: "center" })
       .text("#" + o.order_no, { size: 80, bold: true, align: "center" })
       .text(where(o), { size: 38, bold: true, align: "center" }).rule("=");
      for (const c of opts.changes || []) p.text(c, { size: 28, bold: true });
      p.rule("=").text("FULL ORDER NOW:", { size: 22 });
      itemLines(p, o, { star: true });
      p.rule("=");
      if (o.note) p.text("NOTE: " + o.note, { size: 26, bold: true });
      return p.gap(20).done();
    },
    receipt(o, cfg) {
      const p = paper(cfg.px), S = 24;
      const z = (n) => String(n).padStart(2, "0");
      const dmy = (iso) => { const d = new Date(iso); return `${z(d.getDate())}/${z(d.getMonth() + 1)}/${String(d.getFullYear()).slice(2)}`; };
      const hm = (iso) => new Date(iso).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: true }).toLowerCase();
      const typeName = { "dine-in": "Dine-In", takeaway: "Take Away", delivery: "Delivery" }[o.type] || o.type;
      const ps = (o.pay_summary || []).filter((q) => q.tendered > 0);
      const cashIn = ((o.pay_summary || []).find((q) => q.method === "cash") || {}).tendered || 0;
      const nowIso = new Date().toISOString();
      if (cfg.logoImg && cfg.logoOnBill !== false) p.image(cfg.logoImg, Math.min(320, cfg.px - 32));   // Step 264
      p.text(cfg.shopName, { size: 36, bold: true, align: "center" });
      if (cfg.shopAddress) p.text(cfg.shopAddress, { size: 22, align: "center" });
      if (cfg.shopPhone) p.text(cfg.shopPhone, { size: 22, align: "center" });
      p.rule();
      if (o.paid >= o.total && o.total > 0) p.text("Paid", { size: 26, bold: true, align: "center" });
      p.row("Token# " + o.order_no, o.type === "dine-in" && o.table_no ? "Table# " + o.table_no : "", { size: S, bold: true })
       .row("Invoice#: " + o.id, "Date: " + dmy(o.created_at) + " " + hm(o.created_at), { size: 20 })
       .row("Order Type: " + typeName, "User: " + (o.created_by || ""), { size: 20 });
      p.rule().text("Order Detail", { size: 26, bold: true, align: "center" }).row("", "Qty   Rate   Total", { size: 20 });
      for (const i of o.items) {
        if (i.part) { p.text("  - " + label(i), { size: S }); continue; }   // Step 241
        p.text((i.parent_id ? (inDeal(o, i) ? "    + " : "  + ") : "") + i.item_name + (!i.parent_id && i.size && i.size !== "Regular" ? " " + i.size : ""), { size: S });   // Step 240
        if (i.name_ur) p.text(i.name_ur, { size: 26 });
        p.row("    " + i.qty + " x " + money(i.unit_price ?? i.line_total / (i.qty || 1)), money(i.line_total), { size: S });
      }
      p.rule().row("Sub Total", money(o.subtotal) + " Rs", { size: S });
      if (o.discount > 0) p.row("Discount", "-" + money(o.discount) + " Rs", { size: S });
      if (o.delivery_fee > 0) p.row("Delivery charge", money(o.delivery_fee) + " Rs", { size: S });
      p.row("GRAND TOTAL", money(o.total) + " Rs", { size: 30, bold: true });
      if (o.paid > 0) {
        if (o.payers && o.payers.length) o.payers.forEach((q) => p.row(q.payer + " (" + q.methods.join("/") + ")", money(q.amount) + " Rs", { size: S }));
        else if (ps.length > 1) ps.forEach((q) => p.row("Paid (" + q.method + ")", money(q.tendered) + " Rs", { size: S }));
        else p.row("Payment Mode : " + (o.payment_method || "cash"), money(ps[0] ? ps[0].tendered : o.paid) + " Rs", { size: S, bold: true });
        if (cashIn > o.total && ps.length <= 1) p.row("Change Due", money(cashIn - o.total) + " Rs", { size: S, bold: true });
        else if (o.paid < o.total) p.row("Balance due", money(o.total - o.paid) + " Rs", { size: S });
        if (o.paid_at) p.text("Paid At: [" + dmy(o.paid_at).replace(/\//g, "-") + " " + hm(o.paid_at) + "]", { size: 22, bold: true });
        if (o.paid_by) p.text("Paid By: " + o.paid_by, { size: 22, bold: true });
      }
      if (o.refunded > 0) p.row("Refunded", "-" + money(o.refunded) + " Rs", { size: S });
      p.rule().text("Customer Detail", { size: 26, bold: true, align: "center" }).text(o.customer_name || "Walk in", { size: 22 });
      if (o.phone) p.text("Ph: " + o.phone, { size: 22 });
      p.text("Order Taker: " + (o.created_by || ""), { size: 22 }).text("Printed:" + dmy(nowIso) + " " + hm(nowIso), { size: 20 });
      p.rule();
      if (cfg.footer) p.text(cfg.footer, { size: 24, align: "center" });
      p.text("Software By Hanna Solution", { size: 22, align: "center" });
      return p.gap(20).done();
    },
    test(o, cfg) {
      const p = paper(cfg.px);
      p.text("TEST PRINT", { size: 38, bold: true, align: "center" }).text(cfg.shopName, { size: 26, align: "center" }).rule("=")
       .text("اردو پرنٹ ٹیسٹ — پیزا، پنیر، پیاز نہیں", { size: 34, bold: true })
       .text("Roman Urdu: Print bilkul theek hai.", { size: 26 })
       .text(">> زیادہ مرچ، کم نمک", { size: 28 })
       .rule("=").text(new Date().toLocaleString(), { size: 22, align: "center" });
      return p.gap(20).done();
    }
  };

  function toRaster(canvas) {
    const { width, height } = canvas, d = canvas.getContext("2d").getImageData(0, 0, width, height).data, rb = width / 8;
    const bytes = new Uint8Array(rb * height);
    for (let yy = 0; yy < height; yy++) for (let xx = 0; xx < width; xx++) {
      const k = (yy * width + xx) * 4;
      if (d[k + 3] > 0 && 0.299 * d[k] + 0.587 * d[k + 1] + 0.114 * d[k + 2] < 150) bytes[yy * rb + (xx >> 3)] |= 0x80 >> (xx & 7);
    }
    let bin = ""; for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
    return { width, height, data: btoa(bin) };
  }

  // ---- Android app: a Bluetooth printer paired to THIS phone (see pizza-pos-android) ----
  const app = () => window.AndroidApp;
  const hasLocal = (target) => { try { return !!app() && typeof app().has === "function" && !!app().has(target); } catch (e) { return false; } };
  const waiting = {}; let seq = 0;
  window.__btDone = (id, error) => { const w = waiting[id]; if (!w) return; delete waiting[id]; error ? w.rej(new Error(error)) : w.res(); };
  function btSend(target, r) {
    return new Promise((res, rej) => {
      const id = ++seq; waiting[id] = { res, rej };
      setTimeout(() => { if (waiting[id]) { delete waiting[id]; rej(new Error("The Bluetooth printer did not answer")); } }, 60000);
      try { app().printRaster(id, target, r.width, r.height, r.data); } catch (e) { delete waiting[id]; rej(e); }
    });
  }

  // Step 264: the shop logo as a picture (loaded once; again when it changes)
  let logoCache = { at: undefined, img: null };
  async function logoImage() {
    try {
      const at = (await (await fetch("/api/shop")).json()).logo || null;
      if (at === logoCache.at) return logoCache.img;
      if (!at) { logoCache = { at, img: null }; return null; }
      const img = new Image(); img.src = "/api/shop/logo.png?v=" + encodeURIComponent(at);
      await img.decode(); logoCache = { at, img }; return img;
    } catch (e) { return logoCache.img; }
  }
  async function draw(kind, order, printers, opts, px) {
    try { await Promise.all([document.fonts.load('24px "Noto Nastaliq Urdu"'), document.fonts.load('24px "Urdu Typesetting"'), document.fonts.ready]); } catch (e) {}
    const cfg = { ...printers, px: px || (Number(printers.width) === 32 ? 384 : 576), logoImg: kind === "receipt" ? await logoImage() : null };
    return builders[kind](order, cfg, opts);
  }
  // kind: kitchen | change | receipt | test ; the picture goes to the kitchen printer, except for receipt
  async function print(kind, order, printers, opts) {
    const target = kind === "receipt" || (kind === "test" && opts && opts.target === "receipt") ? "receipt" : "kitchen";
    const local = hasLocal(target);                                   // Bluetooth printer chosen in the phone settings?
    const dots = local ? Number(app().paperDots(target)) || 384 : undefined;
    const canvas = await draw(kind, order || {}, printers, opts, dots), r = toRaster(canvas);
    if (local) {                                                      // print from the phone itself, the server is not involved
      await btSend(target, r);
      if (opts && opts.reprintOrder) fetch("/api/print/log", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reprint_order: opts.reprintOrder }) }).catch(() => {});
      return;
    }
    const res = await fetch("/api/print/image", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ target, ...r, reprint_order: opts && opts.reprintOrder }) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Print failed");
  }
  window.Slip = { draw, toRaster, print, isUrdu, hasLocal };
})();
