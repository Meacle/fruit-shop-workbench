const CACHE_NAME = "tata-wb-v4.1.0";
const OFFLINE_URL = "/static/offline.html";

const PRECACHE_URLS = [
  "/",
  "/manifest.json",
  "/static/offline.html",
  "/static/icons/icon.svg",
  "/static/icons/icon-192.png",
  "/static/icons/icon-512.png",
  "/static/css/workbench.css?v=4.1.0",
  "/static/vendor/tailwind.js",
  "/static/vendor/chart.umd.min.js",
  "/static/vendor/html5-qrcode.min.js?v=4.1.0",
  "/static/js/app.js?v=4.1.0",
  "/static/js/api.js?v=4.1.0",
  "/static/js/icons.js?v=4.1.0",
  "/static/js/charts.js?v=4.1.0",
  "/static/js/state.js?v=4.1.0",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.allSettled(
        PRECACHE_URLS.map((url) => cache.add(new Request(url, { cache: "reload" })))
      )
    ).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Never cache authenticated API payloads or uploaded photos
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/static/uploads/")) {
    event.respondWith(
      fetch(req).catch(() =>
        new Response(
          JSON.stringify({ detail: "网络连接已断开，请稍后重试", code: "OFFLINE" }),
          { status: 503, headers: { "Content-Type": "application/json; charset=utf-8" } }
        )
      )
    );
    return;
  }

  // HTML navigations: network first, fallback to offline page
  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const clone = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put("/", clone)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match(OFFLINE_URL).then((cached) => cached || caches.match("/")))
    );
    return;
  }

  // Static assets: cache first with background refresh
  event.respondWith(
    caches.match(req).then((cached) => {
      const networkFetch = fetch(req)
        .then((res) => {
          if (res && res.ok && (url.pathname.startsWith("/static/") || url.pathname === "/manifest.json")) {
            const clone = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, clone)).catch(() => {});
          }
          return res;
        })
        .catch(() => cached);
      return cached || networkFetch;
    })
  );
});
