// Step 265: self-test of the error list and the support file (real server.js, throw-away copy). Run:  node test-errlog.js
let fails = 0;
const t = (name, ok, extra) => { process.stdout.write((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra).slice(0, 500) : "") + "\n"); if (!ok) fails++; };
(async () => {
  try {
    const { call, login, tmp } = require("./testkit-server");
    const path = require("path"), errlog = require(path.join(tmp, "errlog.js")), printer = require(path.join(tmp, "printer.js")), check = require(path.join(tmp, "check.js"));
    const mgr = await login("Owner", "135790"), cas = await login("Sara", "2468", "cashier");
    const list = async () => (await call("GET", "/api/errors", null, mgr)).body.errors;
    await call("DELETE", "/api/errors", null, mgr);
    t("only the manager sees the list", (await call("GET", "/api/errors", null, cas)).code === 403);
    console.error("Kitchen printer 192.168.1.50 did not answer");
    console.error("Order 1234 could not be printed"); console.error("Order 5678 could not be printed");
    console.error("(node:1234) ExperimentalWarning: SQLite is an experimental feature and might change at any time");
    console.error("(Use `node --trace-warnings ...` to show where the warning was created)");
    let L = await list();
    t("Node's own notices (SQLite experimental...) are not counted as errors", !L.some((e) => /ExperimentalWarning|trace-warnings/.test(e.message)), L.map((e) => e.message));
    const pr = L.find((e) => /could not be printed/.test(e.message));
    t("whatever the server prints as an error is saved", L.some((e) => /Kitchen printer/.test(e.message) && e.source === "server"));
    t("the same error with other numbers is ONE line, counted (2x)", pr && pr.count === 2 && L.filter((e) => /could not be printed/.test(e.message)).length === 1, L);

    // an unexpected error inside a request: saved, and the screen gets a clear message (not a crash)
    const realLoad = printer.load; printer.load = () => { throw new Error("printers.json exploded"); };
    const r = await call("GET", "/api/shop");
    printer.load = realLoad;
    L = await list();
    t("an error inside a request: 500 with a clear message, saved with where it happened", r.code === 500 && /saved in Home > Errors/.test(r.body.error) && L.some((e) => e.message === "printers.json exploded" && e.page === "GET /api/shop"), [r, L[0]]);
    t("the server keeps working after it", (await call("GET", "/api/shop")).code === 200);

    // a screen's error
    const ce = (b, tok) => call("POST", "/api/client-error", b, tok);
    t("a screen reports an error without login (login page)", (await ce({ message: "TypeError: x is undefined (login.html:12)", page: "/login.html · Android" })).body.ok === true);
    await ce({ message: "ReferenceError: foo is not defined", stack: "at render (cashier.html:900)\npin: 2468 phone 0300-1234567", page: "/cashier.html · Windows" }, cas);
    L = await list();
    const sc = L.find((e) => /foo is not defined/.test(e.message));
    t("screen errors: who and which screen", sc && sc.source === "screen" && sc.staff === "Sara" && sc.page === "/cashier.html · Windows", sc);
    t("PINs and customer phone numbers are hidden", sc && !/2468/.test(sc.detail) && !/1234567/.test(sc.detail) && /\*\*\*/.test(sc.detail) && /03xx-xxxxxxx/.test(sc.detail), sc && sc.detail);
    let limited = false; for (let i = 0; i < 35; i++) { const x = await ce({ message: "loop error " + i + " abc" + "x".repeat(i), page: "/x" }); if (x.body.limited) { limited = true; break; } }
    t("a broken screen in a loop is stopped (30 reports an hour from one address)", limited);

    // support file
    const sf = await call("GET", "/api/errors/support-file", null, mgr), txt = String(sf.body);
    t("support file: version, Install ID, computer, database, Shop check problems, errors, log lines", sf.code === 200 && /PIZZA POS SUPPORT FILE/.test(txt) && /Version: /.test(txt) && /Install ID: /.test(txt) && /Computer: /.test(txt) && /SHOP CHECK PROBLEMS/.test(txt) && /ERRORS \(/.test(txt) && /foo is not defined/.test(txt) && /NEWEST LOG LINES/.test(txt), txt.slice(0, 600));
    t("support file has no PINs or phone numbers", !/135790|2468/.test(txt) && !/0300-?1234567/.test(txt));
    t("cashier can not download it", (await call("GET", "/api/errors/support-file", null, cas)).code === 403);

    // Shop check
    let c = check.errorsLine();
    t("Shop check: yellow when errors were saved today", c.status === "warn" && /different errors/.test(c.detail), c);
    errlog.record({ source: "server", message: "CRASH (uncaught): TypeError: boom" });
    c = check.errorsLine();
    t("Shop check: RED after a crash", c.status === "bad" && /CRASHED/.test(c.detail), c);
    // size limit
    for (let i = 0; i < 520; i++) errlog.record({ source: "server", message: "distinct error kind " + "abcdefghij"[i % 10] + "-" + String.fromCharCode(65 + (i % 26)) + "-" + Math.floor(i / 260) + "-" + (i % 7) + "-" + (i % 11) + "-" + (i % 13) });
    const n = require(path.join(tmp, "db.js")).prepare("SELECT COUNT(*) n FROM error_log").get().n;
    t("at most 500 kept (oldest go first)", n <= 500 && n > 100, n);
    await call("DELETE", "/api/errors", null, mgr);
    t("Clear empties it; Shop check green", (await list()).length === 0 && check.errorsLine().status === "ok");
  } catch (e) { t("test ran without crashing", false, String(e && e.stack || e)); }
  process.stdout.write(fails ? `\n${fails} check(s) FAILED\n` : "\nAll checks passed\n");
  process.exit(fails ? 1 : 0);
})();
