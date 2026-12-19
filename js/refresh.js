/* In-app Refresh (Duy's rule, 19/12/2026, every build).
   A Home Screen web app has no browser refresh button, so the app carries
   its own, in the header on every tab and on the sign-in / lock screens,
   which is where a stale cache leaves you with no way out.

   Refresh means fetching the new version for real. It probes the network
   first and only clears this app's shell cache once the new page has
   actually come back, because clearing first is how an offline tap turns
   into a blank screen. It never touches localStorage, the Firestore
   offline copy, the sign-in session or the device lock. */
(function () {
  "use strict";
  var me = document.currentScript;
  var PREFIX = (me && me.dataset.cachePrefix) || "";
  var busy = false;
  var dirty = new Set();

  /* Text typed into a form that hasn't been saved yet. Search boxes don't
     count, and a field the app has already re-rendered away (a saved sheet,
     a closed dialog) doesn't either. */
  function track(e) {
    var el = e.target;
    if (!el || !el.matches || !el.matches("input, textarea, select")) return;
    if (el.type === "search" || el.hasAttribute("data-search") || el.type === "hidden") return;
    var changed;
    if (el.tagName === "SELECT") {
      changed = [...el.options].some(function (o) { return o.selected !== o.defaultSelected; });
    } else if (el.type === "checkbox" || el.type === "radio") {
      changed = el.checked !== el.defaultChecked;
    } else {
      changed = el.value !== el.defaultValue;
    }
    if (changed) dirty.add(el); else dirty.delete(el);
  }
  document.addEventListener("input", track, true);
  document.addEventListener("change", track, true);

  function unsaved() {
    return [...dirty].some(function (el) {
      if (!el.isConnected) return false;
      var dlg = el.closest("dialog");
      if (dlg && !dlg.open) return false;
      if (el.closest("[hidden]")) return false;
      return true;
    });
  }

  var noteEl = null, noteTimer = null;
  function note(msg) {
    if (!noteEl) {
      noteEl = document.createElement("div");
      noteEl.className = "refresh-note";
      noteEl.setAttribute("role", "status");
      noteEl.setAttribute("aria-live", "polite");
      document.body.appendChild(noteEl);
    }
    noteEl.textContent = msg;
    noteEl.classList.add("show");
    clearTimeout(noteTimer);
    noteTimer = setTimeout(function () { noteEl.classList.remove("show"); }, 4200);
  }

  function setBusy(on) {
    busy = on;
    document.querySelectorAll(".refresh-btn").forEach(function (b) {
      b.disabled = on;
      b.classList.toggle("is-busy", on);
      b.querySelector(".refresh-label").textContent = on ? "Refreshing" : "Refresh";
    });
  }

  async function probe() {
    /* Both files, uncached, with a timeout. index.html proves the site is
       reachable; sw.js proves the new shell can install. */
    var stamp = Date.now();
    for (var name of ["index.html", "sw.js"]) {
      var url = new URL("./" + name, location.href);
      url.searchParams.set("refresh", stamp);
      var ctl = new AbortController();
      var t = setTimeout(function () { ctl.abort(); }, 8000);
      try {
        var res = await fetch(url.href, { cache: "no-store", credentials: "same-origin", signal: ctl.signal });
        if (!res.ok) throw new Error(name + " " + res.status);
        await res.text();
      } finally { clearTimeout(t); }
    }
  }

  async function refresh() {
    if (busy) return;
    if (unsaved() && !window.confirm(
      "You have text in a form that may not be saved yet.\n\nRefresh anyway and lose it?")) return;
    if (navigator.onLine === false) {
      note("You're offline right now, so this is the copy already on your phone.");
      return;
    }
    setBusy(true);
    try {
      await probe();
    } catch (e) {
      setBusy(false);
      note("Couldn't reach the new version, so nothing was cleared. You're still on the copy already on your phone.");
      return;
    }
    try {
      if ("serviceWorker" in navigator) {
        var reg = await navigator.serviceWorker.getRegistration();
        if (reg) await reg.update().catch(function () {});
      }
      if ("caches" in window && PREFIX) {
        var keys = await caches.keys();
        /* Every dashboard shares the certifiedinsomnia.github.io origin,
           so only this app's own shell caches go. */
        await Promise.all(keys.filter(function (k) { return k.startsWith(PREFIX); })
          .map(function (k) { return caches.delete(k); }));
      }
    } catch (e) { /* the reload below still gets the network copy */ }
    location.reload();
  }

  function makeButton() {
    var b = document.createElement("button");
    b.type = "button";
    b.className = "btn btn-ghost refresh-btn";
    b.setAttribute("aria-label", "Refresh the app and load the newest version");
    b.innerHTML = '<svg class="refresh-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" ' +
      'stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>' +
      '<span class="refresh-label">Refresh</span>';
    b.addEventListener("click", refresh);
    return b;
  }

  function mountHeader() {
    var bar = document.querySelector(".topbar");
    if (!bar || bar.querySelector(".refresh-btn")) return;
    var actions = bar.querySelector(".topbar-actions");
    if (!actions) {
      actions = document.createElement("div");
      actions.className = "topbar-actions";
      /* Adopt a loose Sign out button so the header stays one actions row. */
      var loose = bar.querySelector(":scope > button");
      bar.appendChild(actions);
      if (loose) actions.appendChild(loose);
    }
    actions.insertBefore(makeButton(), actions.firstChild);
  }

  function mountGate() {
    var card = document.querySelector("#gate .gate-card");
    if (!card || card.querySelector(".refresh-btn")) return;
    var row = document.createElement("div");
    row.className = "refresh-gate-row";
    row.appendChild(makeButton());
    card.insertBefore(row, card.firstChild);
  }

  function mount() { mountHeader(); mountGate(); }
  mount();
  /* Gate screens are re-rendered wholesale (sign-in, lock, PIN), so watch
     for the card being replaced and put the button back. */
  var gate = document.getElementById("gate");
  if (gate && "MutationObserver" in window) {
    new MutationObserver(mountGate).observe(gate, { childList: true, subtree: false });
  }
  window.__appRefresh = refresh;
})();
