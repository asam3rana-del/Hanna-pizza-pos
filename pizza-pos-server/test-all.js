// Step 237: runs EVERY test-*.js file (all screens, stock, bills, Shop check...) in this folder one after the other and shows one line per file plus a total.
// Run:  node test-all.js          -> one PASS/FAIL line per test file, then the total; exit code 1 if any file fails.
//       node test-all.js -v       -> also shows the lines of the files that failed.
// Each test file runs in its own process on its own throw-away copy and empty database, so nothing in your real data is touched.
const fs = require("fs"), path = require("path"), { spawnSync } = require("child_process");
const verbose = process.argv.includes("-v");
const dir = process.argv.find((a) => a.startsWith("--dir="))?.slice(6) || __dirname;   // --dir= is only for testing this runner itself
let files = []; try { files = fs.readdirSync(dir); } catch { console.log("Cannot read the folder " + dir); process.exit(1); }
files = files.filter((f) => /^test-.*\.js$/.test(f) && !/^test-all/.test(f)).sort();
if (!files.length) { console.log("No test-*.js files found in " + dir); process.exit(1); }
let failedFiles = 0, passLines = 0, failLines = 0;
const started = Date.now();
for (const f of files) {
  const r = spawnSync(process.execPath, [path.join(dir, f)], { cwd: dir, encoding: "utf8", timeout: 120000 });
  const out = (r.stdout || "") + (r.stderr || "");
  const p = (out.match(/^PASS /gm) || []).length, x = (out.match(/^FAIL /gm) || []).length;
  const ok = r.status === 0 && x === 0 && p > 0;
  passLines += p; failLines += x;
  if (!ok) failedFiles++;
  const why = ok ? "" : r.error ? "  (could not run: " + r.error.message + ")" : r.status === null ? "  (stopped: took too long)" : p === 0 && x === 0 ? "  (no PASS/FAIL lines: the file crashed)" : "";
  console.log((ok ? "PASS " : "FAIL ") + f + "  " + p + " passed" + (x ? ", " + x + " failed" : "") + why);
  if (!ok && verbose) console.log(out.split("\n").filter((l) => /^FAIL|Error|crash/i.test(l)).map((l) => "      " + l.slice(0, 200)).join("\n"));
}
const secs = ((Date.now() - started) / 1000).toFixed(1);
console.log("\n" + (failedFiles ? failedFiles + " of " + files.length + " test file(s) FAILED" : "All " + files.length + " test files passed") + "  (" + passLines + " checks passed, " + failLines + " failed, " + secs + " s)");
process.exit(failedFiles ? 1 : 0);
