// Step 139: quick self-test of the home page (no browser, no server, no database touched).
// Run:  node test-home.js      -> PASS/FAIL lines; exit code 1 if anything fails.
const fs = require("fs"), path = require("path"), vm = require("vm");
const dir = path.join(__dirname, "public");
const html = fs.readFileSync(path.join(dir, "index.html"), "utf8");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra ? "  -> " + extra : "")); if (!ok) fails++; };
const scripts = [...html.matchAll(/<script(?![^>]*src)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
t("index.html has an inline script", scripts.length > 0);
scripts.forEach((s, i) => { try { new vm.Script(s); t("script " + (i + 1) + " parses", true); } catch (e) { t("script " + (i + 1) + " parses", false, e.message); } });
const links = [...html.matchAll(/<a href="([^"]+)"/g)].map((m) => m[1]);
t("home page has links", links.length >= 10, String(links.length));
const missing = links.filter((l) => !fs.existsSync(path.join(dir, l.replace(/^\//, ""))));
t("every link points to a real screen file", missing.length === 0, missing.join(", "));
const screens = fs.readdirSync(dir).filter((f) => f.endsWith(".html") && f !== "index.html" && f !== "track.html");   // Step 245: track.html is the customer's page (from the WhatsApp link), not a staff screen
const unlinked = screens.filter((f) => !links.includes("/" + f));
t("every screen is reachable from the home page", unlinked.length === 0, unlinked.join(", "));
t("no old 'next step' text or hard-coded API test links", !/next step/i.test(html) && !/href="\/api\//.test(html));
t("shop name comes from /api/shop and is set as text (not HTML)", /fetch\("\/api\/shop"\)/.test(html) && /getElementById\("shop"\)\.textContent = n/.test(html));
console.log(fails ? "\n" + fails + " check(s) FAILED" : "\nAll checks passed");
process.exit(fails ? 1 : 0);
