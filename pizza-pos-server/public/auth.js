// Shared by every screen: keeps the login token, adds it to every /api request,
// sends the person to the login screen when needed, and shows "Name (role) · Log out" in the header.
(function () {
  const TK = "pos_token", UK = "pos_user";
  const onLogin = location.pathname.endsWith("/login.html");
  const origFetch = window.fetch.bind(window);

  // Step 266: the Hanna mark at the left of every screen's title (Hanna Software Series look, theme.css)
  const addMark = () => { try { const h = document.querySelector("body > header h1"); if (h && !h.querySelector(".hanna-mark")) { const i = new Image(); i.src = "/brand/mark-96.png"; i.alt = ""; i.className = "hanna-mark"; h.prepend(i); } } catch (e) {} };
  document.readyState === "loading" ? document.addEventListener("DOMContentLoaded", addMark) : addMark();

  // Step 268: a message (toast) shown while a pop-up window (dialog) is open used to appear BEHIND the dark, blurred
  // background of the pop-up, so it could not be read. Now it is moved into the open pop-up (on top), and back when it closes.
  (function toastOnTop() {
    const fix = () => {
      try {
        const t = document.getElementById("toast") || document.querySelector(".toast"); if (!t) return;
        const open = [...document.querySelectorAll("dialog[open]")].filter((d) => { try { return d.matches(":modal"); } catch (e) { return true; } }).pop();
        const home = open || document.body;
        if (t.parentElement !== home && getComputedStyle(t).display !== "none") home.appendChild(t);
        else if (!open && t.parentElement !== document.body) document.body.appendChild(t);
      } catch (e) {}
    };
    const start = () => { try { new MutationObserver(fix).observe(document.body, { subtree: true, attributes: true, attributeFilter: ["style", "class", "open"] }); } catch (e) {} };
    document.readyState === "loading" ? document.addEventListener("DOMContentLoaded", start) : start();
  })();

  // Step 265: an error on this screen is sent to the server's error list (Home > Errors), at most 5 per page and not the same twice
  (function reportErrors() {
    let sent = 0; const seen = new Set();
    const send = (message, stack) => {
      message = String(message || "").slice(0, 400);
      if (!message || sent >= 5 || seen.has(message) || /ResizeObserver loop|^Script error\.?$|Load failed|Failed to fetch|NetworkError|The user aborted/i.test(message)) return;
      seen.add(message); sent++;
      try {
        const t = localStorage.getItem(TK);
        origFetch("/api/client-error", { method: "POST", headers: { "Content-Type": "application/json", ...(t ? { Authorization: "Bearer " + t } : {}) },
          body: JSON.stringify({ message, stack: String(stack || "").slice(0, 2500), page: location.pathname + (navigator.userAgent ? " · " + (/Android/.test(navigator.userAgent) ? "Android" : /Windows/.test(navigator.userAgent) ? "Windows" : /iPhone|iPad/.test(navigator.userAgent) ? "iPhone" : "other") : "") }) }).catch(() => {});
      } catch (e) {}
    };
    window.addEventListener("error", (e) => { if (e && e.message) send(e.message + (e.filename ? " (" + String(e.filename).split("/").pop() + ":" + e.lineno + ")" : ""), e.error && e.error.stack); });
    window.addEventListener("unhandledrejection", (e) => { const r = e && e.reason; if (r && r.name === "AbortError") return; send("Unhandled: " + (r && r.message ? r.message : String(r)), r && r.stack); });
    window.__reportError = send;
  })();

  const POS = (window.POS = {
    token: () => localStorage.getItem(TK),
    user() { try { return JSON.parse(localStorage.getItem(UK) || "null"); } catch (e) { return null; } },
    save(token, user) {
      localStorage.setItem(TK, token); localStorage.setItem(UK, JSON.stringify(user));
      try { if (window.AndroidApp && window.AndroidApp.setSession) window.AndroidApp.setSession(token, user.name || "", user.role || ""); } catch (e) {}   // Android app: lets the background "order ready" alerts use this login
    },
    clear() {
      localStorage.removeItem(TK); localStorage.removeItem(UK);
      try { if (window.AndroidApp && window.AndroidApp.clearSession) window.AndroidApp.clearSession(); } catch (e) {}
    },
    goLogin() { if (!onLogin) location.replace("/login.html?next=" + encodeURIComponent(location.pathname)); },
    is(...roles) { const u = POS.user(); return !!u && (u.role === "manager" || roles.includes(u.role)); },
    wsUrl() { return (location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/ws?token=" + encodeURIComponent(POS.token() || ""); },
    link(url) { return url + (url.includes("?") ? "&" : "?") + "token=" + encodeURIComponent(POS.token() || ""); },   // for plain download links
    settings: {},
    async logout() {
      try { await origFetch("/api/auth/logout", { method: "POST", headers: { Authorization: "Bearer " + POS.token(), "Content-Type": "application/json" }, body: "{}" }); } catch (e) {}
      POS.clear(); location.replace("/login.html");
    }
  });

  const PUBLIC = /^\/api\/auth\/(login|setup|status|staff)(\?|$)/;
  window.fetch = function (input, init) {
    const url = typeof input === "string" ? input : input.url;
    const isApi = url.startsWith("/api/"), isPublic = PUBLIC.test(url);
    if (isApi && !isPublic) {
      init = { ...(init || {}) };
      init.headers = { ...(init.headers || {}), Authorization: "Bearer " + (POS.token() || "") };
    }
    return origFetch(input, init).then((r) => {
      if (r.status === 401 && isApi && !isPublic && !onLogin) { POS.clear(); POS.goLogin(); }   // session ended or staff removed
      return r;
    });
  };

  // resolves once the server confirmed who is logged in (role may have changed since last time)
  POS.ready = onLogin ? Promise.resolve(null) : (POS.token()
    ? fetch("/api/auth/me").then((r) => r.json()).then((d) => {
        if (d && d.user) { POS.save(POS.token(), d.user); POS.settings = d.settings || {}; }
        return d;
      }).catch(() => null)
    : (POS.goLogin(), Promise.resolve(null)));

  document.addEventListener("DOMContentLoaded", () => {
    const header = document.querySelector("header");
    if (onLogin || !header) return;
    const bar = document.createElement("span");
    bar.style.cssText = "display:flex;align-items:center;gap:8px;margin-left:12px;font-size:14px";
    bar.innerHTML = '<span id="posUser" style="opacity:.9"></span><button id="posLogout" style="background:transparent;color:inherit;border:1px solid #6d625a;border-radius:8px;padding:6px 10px;font:inherit;cursor:pointer">Log out</button>';
    header.appendChild(bar);
    const show = () => { const u = POS.user(); document.getElementById("posUser").textContent = u ? u.name + " (" + u.role + ")" : ""; };
    show(); POS.ready.then(show);
    document.getElementById("posLogout").onclick = () => POS.logout();
    if (window.AndroidApp) {                                  // inside the Android app: phone settings (server address, Bluetooth printers)
      const g = document.createElement("button");
      g.textContent = "⚙"; g.title = "Phone settings"; g.setAttribute("aria-label", "Phone settings");
      g.style.cssText = "background:transparent;color:inherit;border:1px solid #6d625a;border-radius:8px;padding:6px 10px;font:inherit;cursor:pointer";
      g.onclick = () => window.AndroidApp.openSettings();
      bar.insertBefore(g, document.getElementById("posLogout"));
    }
  });
})();
