// Step 238: a thin bar on top of the screen while the shop is on the free trial, near the license end date, or stopped.
// Nothing shows when the license is fine. The bar can be closed for this browser tab (it comes back next time).
(function () {
  const COLORS = { trial: "#d99a00", expiring: "#d99a00", moved: "#c0301f", grace: "#c0301f", expired: "#c0301f" };
  function show(d) {
    if (!d || !COLORS[d.state] || !document.body) return;
    try { if (d.canSell && sessionStorage.getItem("posLicenseBar") === d.state + d.daysLeft) return; } catch {}
    const bar = document.createElement("div");
    bar.id = "licenseBar";
    bar.setAttribute("role", d.canSell ? "status" : "alert");
    bar.style.cssText = `background:${COLORS[d.state]};color:#fff;padding:7px 12px;font:600 14px system-ui,Arial,sans-serif;display:flex;gap:10px;align-items:center;position:relative;z-index:50`;
    const txt = document.createElement("span");
    txt.style.flex = "1";
    txt.textContent = d.message || "";
    const link = document.createElement("a");
    link.href = "/license.html"; link.textContent = "License"; link.style.cssText = "color:#fff;text-decoration:underline";
    bar.append(txt, link);
    if (d.canSell) {
      const x = document.createElement("button");
      x.textContent = "✕"; x.setAttribute("aria-label", "Hide");
      x.style.cssText = "background:transparent;border:0;color:#fff;font-size:16px;cursor:pointer";
      x.onclick = () => { bar.remove(); try { sessionStorage.setItem("posLicenseBar", d.state + d.daysLeft); } catch {} };
      bar.append(x);
    }
    bar.id = "license-bar";   // Step 266: theme.css pins it to the top on the login screen
    document.body.prepend(bar);
  }
  const go = () => fetch("/api/license").then((r) => r.json()).then(show).catch(() => {});
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", go); else go();
})();
