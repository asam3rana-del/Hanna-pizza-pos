// Step 154: checks the unit conversion of the Received / Wasted / Count box in public/stock.html (kg <-> g, L <-> ml, dozen <-> pcs).
// Run:  node test-units.js      -> PASS/FAIL lines; exit code 1 if anything fails. Needs no database.
const fs = require("fs"), path = require("path");
let fails = 0;
const t = (name, ok, extra) => { console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); if (!ok) fails++; };
try {
  const html = fs.readFileSync(path.join(__dirname, "public", "stock.html"), "utf8");
  const code = html.match(/const UNIT_KEY[\s\S]*?\nfunction mvQtyOwn\(\)\{[\s\S]*?\n\}\n/)[0];
  const el = { mvQty: { value: "" }, mvUnit: { value: "own" } }, $ = (id) => el[id];
  let mvCur;
  eval(code + ";globalThis.conv = (unit, u, q) => { mvCur = { i: { unit } }; el.mvUnit.value = u; el.mvQty.value = q; return mvQtyOwn(); };");
  const cases = [
    ["g", "kg", "10", "10000", "10 kg typed for a gram ingredient is saved as 10000 g"],
    ["g", "own", "10", "10", "own unit chosen: nothing changes"],
    ["kg", "g", "500", "0.5", "500 g typed for a kg ingredient is saved as 0.5 kg"],
    ["ml", "l", "1.5", "1500", "1.5 L for a ml ingredient is 1500 ml"],
    ["L", "ml", "250", "0.25", "250 ml for a litre ingredient is 0.25 L"],
    ["ltr", "ml", "500", "0.5", "the older unit name ltr counts as litre"],
    ["KG", "g", "250", "0.25", "capital letters do not matter"],
    ["pcs", "dozen", "2", "24", "2 dozen for a pcs ingredient is 24 pcs"],
    ["dozen", "pcs", "6", "0.5", "6 pcs for a dozen ingredient is 0.5 dozen"],
    ["g", "kg", "", "", "empty quantity stays empty"],
    ["g", "kg", "0.0005", "0.5", "small values are rounded to 3 decimals, not lost"],
    ["slice", "own", "3", "3", "a unit with no bigger/smaller partner is untouched"],
  ];
  for (const [unit, u, q, want, name] of cases) { const got = conv(unit, u, q); t(name, got === want, { unit, u, q, got, want }); }
  t("units without a partner (tsp, slice, cup ...) get no conversion list", !/CONV = \{[^}]*slice/.test(code) && !/CONV = \{[^}]*tsp/.test(code));
} catch (e) { t("test crashed", false, String((e && e.stack) || e)); }
console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
process.exit(fails ? 1 : 0);
