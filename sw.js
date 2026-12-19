const CACHE = "personal-dashboard-v24";
const SHELL = ["./", "./index.html", "./css/app.css", "./js/refresh.js", "./js/app.js", "./js/firebase-config.js", "./manifest.webmanifest", "./icons/icon.svg", "./icons/icon-192.png", "./icons/icon-512.png", "./data/feed.json"];
/* The Firebase SDK itself must be cached too, or a cold start with no
   connection cannot even load Auth/Firestore to read the saved rentals.
   These three pinned modules are the only cross-origin files cached. */
const SDK = [
  "https://www.gstatic.com/firebasejs/11.0.2/firebase-app.js",
  "https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js",
  "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js",
];
const SHELL_PATHS = new Set(SHELL.map((p) => new URL(p, self.location.href).pathname));

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches.open(CACHE)
      .then((c) => c.addAll(SHELL).then(() => Promise.allSettled(SDK.map((u) => c.add(u)))))
      .then(() => self.skipWaiting())
  );
});
self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      // Charlotte shares this origin and Cache Storage. Only old Personal
      // caches belong to this worker; deleting everything else used to
      // wipe Charlotte's offline shell on every Personal update.
      .then((keys) => Promise.all(
        keys.filter((k) => k.startsWith("personal-dashboard-") && k !== CACHE)
          .map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET") return;
  // Pinned Firebase SDK modules: cache first (they never change).
  if (SDK.includes(url.href)) {
    e.respondWith(caches.match(e.request).then((hit) => hit || fetch(e.request).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
      return res;
    })));
    return;
  }
  // Only the static app shell and the public deals/stocks feed are cached
  // here. Firebase/Auth/API traffic and every other cross-origin request
  // always go straight to the network; rentals live in Firestore's own
  // IndexedDB cache, never in Cache Storage.
  if (url.origin !== self.location.origin || !SHELL_PATHS.has(url.pathname)) return;
  e.respondWith(
    fetch(e.request).then((res) => {
      if (res.ok) {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy));
      }
      return res;
    }).catch(() => caches.match(e.request).then((hit) => hit || caches.match("./index.html")))
  );
});
