const CACHE = "personal-dashboard-v10";
const SHELL = ["./", "./index.html", "./css/app.css", "./js/app.js", "./js/firebase-config.js", "./manifest.webmanifest", "./icons/icon.svg"];
const SHELL_PATHS = new Set(SHELL.map((p) => new URL(p, self.location.href).pathname));

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  // Only the static app shell is cached. Firebase/Auth/API traffic and any
  // non-GET or cross-origin request always go straight to the network,
  // so private data and sessions are never stored in Cache Storage.
  if (e.request.method !== "GET" || url.origin !== self.location.origin || !SHELL_PATHS.has(url.pathname)) return;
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
