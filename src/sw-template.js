const APP_VERSION = "__APP_VERSION__";
const CACHE_PREFIX = "cleanmylink-";
const CACHE_NAME = `${CACHE_PREFIX}${APP_VERSION}`;
const APP_SHELL = __APP_SHELL__;
const APP_SHELL_URLS = new Set(APP_SHELL.map((path) => new URL(path, self.location.origin).href));

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL))
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("message", (event) => {
  if (event.data?.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  // Resolver requests use no-store even when the resolver shares this origin.
  if (request.method !== "GET" || request.cache === "no-store") {
    return;
  }

  const url = new URL(request.url);
  // Netlify rewrites the settings link to its extensionless URL.
  const cacheKey = request.mode === "navigate" && url.pathname === "/settings" && url.search === ""
    ? new URL("/settings.html", url).href
    : url.href;
  if (!APP_SHELL_URLS.has(cacheKey)) {
    return;
  }

  event.respondWith(
    caches.match(cacheKey, { cacheName: CACHE_NAME }).then((cached) => cached ?? fetch(request))
  );
});
