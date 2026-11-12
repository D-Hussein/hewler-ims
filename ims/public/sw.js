/* Service worker: lets the web app open without a connection.
   - Pages and the app's own files: network first, the cached copy when offline (so a
     new version is picked up on the next online load, never a stale mix).
   - /api/*: never cached here — private data is handled by public/js/offline.js
     (IndexedDB + a media cache it controls) and cleared on logout. */

const VERSION = "hewler-shell-v2";
const SHELL = [
  "/", "/css/style.css", "/css/welcome.css", "/css/lms.css", "/css/study.css", "/css/marketing.css", "/vendor/fonts/tajawal/tajawal.css",
  "/js/config.js", "/js/api.js", "/js/app.js", "/js/lms.js", "/js/accounts.js", "/js/fsrs.js", "/js/study.js", "/js/practice.js", "/js/assignments.js", "/js/offline.js", "/js/native.js", "/js/mkt-render.js", "/js/marketing.js",
  "/vendor/katex/katex.min.css", "/vendor/katex/katex.min.js",
  "/images/favicon.png", "/images/apple-touch-icon.png", "/images/icon-192.png", "/images/logo.png", "/manifest.webmanifest",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => Promise.all(SHELL.map((u) => c.add(u).catch(() => null)))).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith("hewler-shell-") && k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  const sameOrigin = url.origin === self.location.origin;
  if (sameOrigin && url.pathname.startsWith("/api/")) return; // network only
  const isFont = url.hostname === "fonts.googleapis.com" || url.hostname === "fonts.gstatic.com";
  if (!sameOrigin && !isFont) return;

  if (req.mode === "navigate") {
    // The SPA: any page path is served by index.html ("/").
    e.respondWith(fetch(req).then((r) => { if (r.ok) caches.open(VERSION).then((c) => c.put("/", r.clone())); return r; })
      .catch(() => caches.match("/")));
    return;
  }
  e.respondWith(fetch(req).then((r) => {
    if (r.ok || r.type === "opaque") { const copy = r.clone(); caches.open(VERSION).then((c) => c.put(req, copy)); }
    return r;
  }).catch(() => caches.match(req).then((m) => m || Response.error())));
});
