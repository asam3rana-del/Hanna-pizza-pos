// Step 264: the shop's own logo. The manager picks a picture on Printers / Shop setup; the SCREEN turns it into
//   png    : a small picture (at most 400 x 400) for the screens (login, cashier header, customer track page, order board)
//   raster : black-and-white printer dots (at most 576 wide, a multiple of 8, at most 400 high), for the bill
// Both are kept in the database (setting "shopLogo"), so they go with every backup and every update keeps them.
const MAX_PNG = 300 * 1024;
let getSetting = () => null, setSetting = () => {};
function get() {
  try { const v = JSON.parse(getSetting("shopLogo", "null")); return v && v.png && v.raster ? v : null; } catch { return null; }
}
function check(b) {
  const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(String(b.png || ""));
  if (!m) throw Object.assign(new Error("The picture must be a PNG made by the screen"), { status: 400 });
  const png = Buffer.from(m[1], "base64");
  if (png.length < 60 || png.length > MAX_PNG) throw Object.assign(new Error("The picture is too big (at most 300 KB)"), { status: 400 });
  if (png.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") throw Object.assign(new Error("That is not a PNG picture"), { status: 400 });
  const w = png.readUInt32BE(16), h = png.readUInt32BE(20);
  if (w < 8 || h < 8 || w > 400 || h > 400) throw Object.assign(new Error("The picture must be between 8 and 400 dots on each side"), { status: 400 });
  const r = b.raster || {}, rw = Number(r.width), rh = Number(r.height);
  if (!Number.isInteger(rw) || rw < 8 || rw > 576 || rw % 8 || !Number.isInteger(rh) || rh < 8 || rh > 400) throw Object.assign(new Error("Bad printer picture size"), { status: 400 });
  const data = Buffer.from(String(r.data || ""), "base64");
  if (data.length !== (rw / 8) * rh) throw Object.assign(new Error("Printer picture data does not match its size"), { status: 400 });
  return { png: m[1], raster: { width: rw, height: rh, data: data.toString("base64") }, size: { w, h }, at: new Date().toISOString() };
}
function mount(app, { auth, R, broadcast }) {
  getSetting = auth.getSetting; setSetting = auth.setSetting;
  app.put("/api/settings/logo", R("manager"), (req, res) => {
    try {
      const l = check(req.body || {});
      setSetting("shopLogo", JSON.stringify(l));
      auth.audit(req.user, "settings.logo", `${l.size.w}x${l.size.h}, printer ${l.raster.width}x${l.raster.height}`);
      res.json({ ok: true, at: l.at }); broadcast("shop_changed", {});
    } catch (e) { res.status(e.status || 500).json({ error: e.status ? e.message : "Server error" }); }
  });
  app.delete("/api/settings/logo", R("manager"), (req, res) => {
    setSetting("shopLogo", "null");
    auth.audit(req.user, "settings.logo", "removed");
    res.json({ ok: true }); broadcast("shop_changed", {});
  });
}
// the picture itself; server.js puts this BEFORE the login check (the login page and the customer's track page show it)
function servePng(req, res) {
  const l = get();
  if (!l) return res.status(404).json({ error: "No logo" });
  res.set("Cache-Control", "public, max-age=300");
  res.type("png").send(Buffer.from(l.png, "base64"));
}
function init(auth) { getSetting = auth.getSetting; setSetting = auth.setSetting; }
module.exports = { mount, get, check, servePng, init };
