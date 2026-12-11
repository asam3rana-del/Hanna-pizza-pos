// Step 266: self-test of the Hanna Series look (theme.css, brand files) on every screen. Run:  node test-theme.js
const fs = require("fs"), path = require("path");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra).slice(0, 500) : "")); if (!ok) fails++; };
const pub = path.join(__dirname, "public");
const pages = fs.readdirSync(pub).filter((f) => f.endsWith(".html"));
const bad = [], dup = [], old = [];
for (const f of pages) {
  const s = fs.readFileSync(path.join(pub, f), "utf8"), head = s.toLowerCase().indexOf("</head>");
  const at = s.indexOf('<link rel="stylesheet" href="/theme.css">');
  if (at < 0 || at > head) bad.push(f);
  if (s.split('href="/theme.css"').length - 1 !== 1) dup.push(f);
  const m = s.match(/#(c93c26|a3271a|2b2420|f4efe8|fffaf3|e0d6ca|7d7066|1b6fd1)\b/gi); if (m) old.push(f + ": " + [...new Set(m)].join(" "));
}
t(`all ${pages.length} screens load the theme inside their real <head> (not inside a print window's script)`, pages.length >= 26 && !bad.length, bad);
t("the theme is loaded once per screen", !dup.length, dup);
t("no old colours left in the screens", !old.length, old);
const rep = fs.readFileSync(path.join(pub, "reports.html"), "utf8");
t("warnings stay RED, not gold (loss, low stock, overpaid, Remove)", !pages.some((f) => /#765A14/i.test(fs.readFileSync(path.join(pub, f), "utf8"))) && /i\.low \? "#B02E33"/.test(rep) && /profitEach < 0 \? "#B02E33"/.test(rep));
t("kitchen screen and order board use the matte black version", ["kitchen.html", "board.html"].every((f) => /<html lang="en" class="hanna-dark">/.test(fs.readFileSync(path.join(pub, f), "utf8"))));
const css = fs.readFileSync(path.join(pub, "theme.css"), "utf8");
t("theme: Hanna palette (matte black header, champagne gold accent), light and dark", /--accent:#8F6F1C/.test(css) && /:root\.hanna-dark\{/.test(css) && /:root:not\(\.hanna-dark\)\{/.test(css) && /linear-gradient\(180deg,#1E1D23/.test(css));
const png = (f) => { const b = fs.readFileSync(path.join(pub, f)); return b.subarray(0, 8).toString("hex") === "89504e470d0a1a0a" ? [b.readUInt32BE(16), b.readUInt32BE(20)] : null; };
const sizes = { "icon-192.png": [192, 192], "icon-512.png": [512, 512], "brand/icon-1024.png": [1024, 1024], "brand/apple-touch-icon.png": [180, 180], "brand/mark-96.png": [96, 96], "brand/wordmark.png": [1200, 300], "brand/wordmark-dark.png": [1200, 300] };
const wrong = Object.entries(sizes).filter(([f, s]) => JSON.stringify(png(f)) !== JSON.stringify(s));
t("brand pictures there in HD at the right sizes (app icons, mark, wordmarks)", !wrong.length, wrong.map(([f]) => [f, png(f)]));
for (const f of ["brand/hanna-pizza-icon.svg", "brand/hanna-pizza-icon-foreground.svg", "brand/hanna-pizza-wordmark.svg", "brand/hanna-pizza-wordmark-dark.svg"]) {
  const s = fs.readFileSync(path.join(pub, f), "utf8");
  if (!(s.startsWith("<?xml") && s.includes("</svg>") && s.includes('aria-label="Hanna Pizza POS'))) t("master SVG ok: " + f, false);
}
t("master SVG files (to make any size later) are there and whole", true);
const ico = fs.readFileSync(path.join(pub, "favicon.ico"));
t("favicon.ico is a real icon file (holds the 256 px picture)", ico.readUInt16LE(2) === 1 && ico.readUInt32LE(18) === 22 && ico.subarray(22, 30).toString("hex") === "89504e470d0a1a0a");
const man = JSON.parse(fs.readFileSync(path.join(pub, "manifest.json"), "utf8"));
t("installed web app: name Hanna Pizza POS, black theme colour, icons up to 1024", man.name === "Hanna Pizza POS" && man.theme_color === "#15151A" && man.icons.some((i) => i.sizes === "1024x1024"));
const online = require("./online");
t("customer track page from the internet gets the look too (theme and brand pictures, nothing else)", online.PUBLIC_PATHS.test("/theme.css") && online.PUBLIC_PATHS.test("/brand/mark-96.png") && !online.PUBLIC_PATHS.test("/brand/../pizza.db") && !online.PUBLIC_PATHS.test("/cashier.html"));
t("every screen with a login shows the Hanna mark in its title bar (auth.js)", /hanna-mark/.test(fs.readFileSync(path.join(pub, "auth.js"), "utf8")));
console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
process.exit(fails ? 1 : 0);
