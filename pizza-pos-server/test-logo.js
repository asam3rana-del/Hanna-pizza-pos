// Step 264: self-test of the shop logo (real server.js, throw-away copy). Run:  node test-logo.js
const zlib = require("zlib");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra).slice(0, 400) : "")); if (!ok) fails++; };
// a real PNG (w x h, red circle on white) made here
function png(w, h) {
  const crcT = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcT[n] = c >>> 0; }
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const l = Buffer.alloc(4); l.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = y * (w * 3 + 1) + 1 + x * 3, inC = (x - w / 2) ** 2 + (y - h / 2) ** 2 < (Math.min(w, h) / 3) ** 2; raw[o] = 255; raw[o + 1] = inC ? 0 : 255; raw[o + 2] = inC ? 0 : 255; }
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
(async () => {
  try {
    const { call, login, tmp } = require("./testkit-server");
    const path = require("path"), printer = require(path.join(tmp, "printer.js")), online = require(path.join(tmp, "online.js"));
    const mgr = await login("Owner", "135790"), cas = await login("Sara", "2468", "cashier");
    const P = png(120, 60), url = "data:image/png;base64," + P.toString("base64");
    const raster = { width: 64, height: 32, data: Buffer.alloc(8 * 32, 0xff).toString("base64") };
    const put = (b, tok = mgr) => call("PUT", "/api/settings/logo", b, tok);
    t("no logo at first: /api/shop says null, the picture is 404", (await call("GET", "/api/shop")).body.logo === null && (await call("GET", "/api/shop/logo.png")).code === 404);
    t("only the manager sets it", (await put({ png: url, raster }, cas)).code === 403);
    const bad = async (b, re) => { const r = await put(b); return r.code === 400 && re.test(r.body.error); };
    t("refused: not a PNG / a JPG / too big a picture / printer dots not a multiple of 8 / data not matching",
      await bad({ png: "data:image/jpeg;base64,/9j/4AAQ", raster }, /PNG made by the screen/) && await bad({ png: "data:image/png;base64," + Buffer.from("not a png at all, just some text here to be long enough for the size check").toString("base64"), raster }, /not a PNG/)
      && await bad({ png: "data:image/png;base64," + png(500, 40).toString("base64"), raster }, /between 8 and 400/) && await bad({ png: url, raster: { ...raster, width: 60 } }, /size/)
      && await bad({ png: url, raster: { ...raster, height: 31 } }, /does not match/));
    let r = await put({ png: url, raster });
    const shop = (await call("GET", "/api/shop")).body;
    t("saved; /api/shop gives its time (used in the picture's address)", r.code === 200 && shop.logo && shop.logo === r.body.at, shop);
    r = await call("GET", "/api/shop/logo.png");
    t("the picture is served WITHOUT login (login page, customer's track page), same bytes", r.code === 200 && Buffer.isBuffer(r.body) && r.body.equals(P));
    t("from the internet too (the track page): it is on the public list", online.PUBLIC_PATHS.test("/api/shop/logo.png") && !online.PUBLIC_PATHS.test("/api/shop/logo.png.bak"));

    const order = { id: 1, order_no: 7, type: "takeaway", created_at: new Date().toISOString(), items: [{ id: 1, item_name: "Fries", qty: 1, unit_price: 200, line_total: 200 }], subtotal: 200, total: 200, paid: 0, pay_summary: [] };
    const slip = (cfg) => printer.receiptSlip(order, { ...printer.load(), ...cfg });   // a Buffer of printer bytes
    const b80 = slip({ width: 42 }), i80 = b80.indexOf(Buffer.from([0x1d, 0x76, 0x30, 0]));
    t("text bill (80 mm): starts with the logo as printer dots (GS v 0), full paper width 576 = 72 bytes a row, 32 rows",
      i80 >= 0 && i80 < 10 && b80[i80 + 4] === 72 && b80[i80 + 5] === 0 && b80[i80 + 6] === 32, [i80, b80.subarray(i80, i80 + 8)]);
    const row0 = b80.subarray(i80 + 8, i80 + 8 + 72);
    t("logo in the middle of the paper (blank left and right, its 8 bytes in the centre)", row0.subarray(0, 32).every((x) => x === 0) && row0.subarray(32, 40).every((x) => x === 0xff) && row0.subarray(40).every((x) => x === 0), [...row0]);
    const b58 = slip({ width: 32 }), i58 = b58.indexOf(Buffer.from([0x1d, 0x76, 0x30, 0]));
    t("58 mm paper: 384 dots = 48 bytes a row", i58 >= 0 && b58[i58 + 4] === 48);
    t("'Print the logo on the bill' off: no picture, shop name still there", slip({ width: 42, logoOnBill: false }).indexOf(Buffer.from([0x1d, 0x76, 0x30])) === -1 && slip({ width: 42, logoOnBill: false }).toString("latin1").includes(printer.load().shopName));
    const saved = (await call("PUT", "/api/settings/printers", { logoOnBill: false }, mgr)).body;
    t("the setting is saved with the printer settings", saved.logoOnBill === false && printer.load().logoOnBill === false);
    await call("PUT", "/api/settings/printers", { logoOnBill: true }, mgr);
    const ks = printer.kitchenSlip(order, printer.load());
    t("kitchen slips never get the logo (paper and time)", Buffer.isBuffer(ks) && ks.length > 20 && !ks.includes(Buffer.from([0x1d, 0x76, 0x30])));
    r = await call("DELETE", "/api/settings/logo", null, mgr);
    t("removed: /api/shop null, picture 404, bill without it", r.code === 200 && (await call("GET", "/api/shop")).body.logo === null && (await call("GET", "/api/shop/logo.png")).code === 404 && slip({ width: 42 }).indexOf(Buffer.from([0x1d, 0x76, 0x30])) === -1);
  } catch (e) { t("test ran without crashing", false, String(e && e.stack || e)); }
  console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
  process.exit(fails ? 1 : 0);
})();
