// Step 264: turns a picture the manager picks (PNG / JPG, any size) into the shop logo:
//   png    : at most 300 x 300, for the screens
//   raster : black-and-white printer dots (Floyd-Steinberg dithering, so shaded / coloured logos still print well),
//            at most 320 dots wide (fits 58 mm paper) and 200 high; width is a multiple of 8
// LogoTool.make(file) -> { png: "data:image/png;base64,...", raster: { width, height, data }, preview: <canvas of the dots> }
(function () {
  function load(file) {
    return new Promise((res, rej) => {
      if (!file || !/^image\//.test(file.type)) return rej(new Error("Choose a picture (PNG or JPG)"));
      if (file.size > 8 * 1024 * 1024) return rej(new Error("The picture is too big (at most 8 MB)"));
      const url = URL.createObjectURL(file), img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); res(img); };
      img.onerror = () => { URL.revokeObjectURL(url); rej(new Error("This picture could not be opened")); };
      img.src = url;
    });
  }
  const fit = (w, h, mw, mh) => { const k = Math.min(1, mw / w, mh / h); return [Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))]; };
  function dots(img, maxW = 320, maxH = 200) {
    let [w, h] = fit(img.naturalWidth || img.width, img.naturalHeight || img.height, maxW, maxH);
    const W = Math.max(8, Math.ceil(w / 8) * 8);                       // printer rows are whole bytes
    const c = document.createElement("canvas"); c.width = W; c.height = h;
    const x = c.getContext("2d"); x.fillStyle = "#fff"; x.fillRect(0, 0, W, h);   // see-through parts print as white
    x.drawImage(img, Math.floor((W - w) / 2), 0, w, h);
    const px = x.getImageData(0, 0, W, h).data, g = new Float32Array(W * h);
    for (let i = 0; i < W * h; i++) g[i] = 0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2];
    const rb = W / 8, bytes = new Uint8Array(rb * h);
    for (let y = 0; y < h; y++) for (let xx = 0; xx < W; xx++) {
      const i = y * W + xx, old = g[i], v = old < 128 ? 0 : 255, e = old - v;
      if (!v) bytes[y * rb + (xx >> 3)] |= 0x80 >> (xx & 7);
      if (xx + 1 < W) g[i + 1] += e * 7 / 16;
      if (y + 1 < h) { if (xx > 0) g[i + W - 1] += e * 3 / 16; g[i + W] += e * 5 / 16; if (xx + 1 < W) g[i + W + 1] += e / 16; }
    }
    const pv = document.createElement("canvas"); pv.width = W; pv.height = h;
    const p = pv.getContext("2d"), id = p.createImageData(W, h);
    for (let y = 0; y < h; y++) for (let xx = 0; xx < W; xx++) { const on = bytes[y * rb + (xx >> 3)] & (0x80 >> (xx & 7)), k = (y * W + xx) * 4; id.data[k] = id.data[k + 1] = id.data[k + 2] = on ? 0 : 255; id.data[k + 3] = 255; }
    p.putImageData(id, 0, 0);
    let bin = ""; for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
    return { raster: { width: W, height: h, data: btoa(bin) }, preview: pv };
  }
  function screenPng(img) {
    const [w, h] = fit(img.naturalWidth || img.width, img.naturalHeight || img.height, 300, 300);
    const c = document.createElement("canvas"); c.width = Math.max(8, w); c.height = Math.max(8, h);
    c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL("image/png");
  }
  async function make(file) {
    const img = await load(file);
    const png = screenPng(img);
    if (png.length * 0.75 > 300 * 1024) throw new Error("This picture is too detailed; use a simpler logo");
    return { png, ...dots(img) };
  }
  window.LogoTool = { make, dots };
})();
