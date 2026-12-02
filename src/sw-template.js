const APP_VERSION = "__APP_VERSION__";
const CACHE_NAME = `cleanmylink-${APP_VERSION}`;
const APP_SHELL = __APP_SHELL__;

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
          .filter((key) => key !== CACHE_NAME)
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
  if (event.request.method !== "GET") {
    return;
  }

  // A cross-origin request, such as a call to the link resolver, goes
  // straight to the network without waking the cache.
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) {
    return;
  }

  // Netlify rewrites the settings link to its extensionless URL.
  const cacheKey = event.request.mode === "navigate" && url.pathname === "/settings"
    ? new URL("/settings.html", url).href
    : event.request;

  event.respondWith(
    caches.match(cacheKey).then((cachedResponse) => {
      if (cachedResponse) {
        return cachedResponse;
      }

      return fetch(event.request).then((response) => {
        if (!response.ok) {
          return response;
        }

        const responseClone = response.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(event.request, responseClone));
        return response;
      });
    })
  );
});
