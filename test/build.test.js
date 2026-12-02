import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import {
  contentSecurityPolicy,
  developmentContentSecurityPolicy,
  pages,
  renderHeadTags
} from "../site.config.mjs";
import { appHeadPlugin } from "../vite.config.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const distDir = path.resolve(__dirname, "..", "dist");
const packageJson = JSON.parse(fs.readFileSync(path.join(rootDir, "package.json"), "utf8"));

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function existsInDist(...segments) {
  return fs.existsSync(path.join(distDir, ...segments));
}

function readDistFile(...segments) {
  return fs.readFileSync(path.join(distDir, ...segments), "utf8");
}

function readRootFile(...segments) {
  return fs.readFileSync(path.join(rootDir, ...segments), "utf8");
}

test("build output publishes the generated site without source-only directories", () => {
  assert.ok(existsInDist("index.html"));
  assert.ok(existsInDist("settings.html"));
  assert.ok(existsInDist("manifest.webmanifest"));
  assert.ok(existsInDist("sw.js"));
  assert.ok(existsInDist("assets"));

  assert.equal(existsInDist("references"), false);
  assert.equal(existsInDist("test"), false);
  assert.equal(existsInDist("scripts"), false);
  assert.equal(existsInDist("src"), false);
  assert.equal(existsInDist("resolver"), false);
  assert.equal(existsInDist("contract"), false);
});

test("generated service worker includes a stamped cache version and built app shell", () => {
  const serviceWorker = readDistFile("sw.js");

  assert.match(
    serviceWorker,
    new RegExp(`const APP_VERSION = "${escapeRegExp(packageJson.version)}-[^"]+"`)
  );
  assert.doesNotMatch(serviceWorker, /__APP_VERSION__/);
  assert.doesNotMatch(serviceWorker, /__APP_SHELL__/);
  assert.match(serviceWorker, /\.\/index\.html/);
  assert.match(serviceWorker, /\.\/settings\.html/);
  assert.match(serviceWorker, /\.\/manifest\.webmanifest/);
  assert.match(serviceWorker, /\.\/assets\/index-[^"]+\.js/);
  assert.match(serviceWorker, /\.\/assets\/settings-[^"]+\.js/);
  assert.match(serviceWorker, /\.\/assets\/[^"]+\.css/);
  assert.match(serviceWorker, /\.\/assets\/favicon-48-v4\.png/);
  assert.match(serviceWorker, /\.\/assets\/icon-192-v4\.png/);
  assert.doesNotMatch(serviceWorker, /\.\/references\//);
});

test("built pages receive shared and page-specific head metadata", () => {
  for (const page of Object.values(pages)) {
    const html = readDistFile(path.basename(page.input));

    assert.doesNotMatch(html, /app-head/);
    assert.match(
      html,
      /<meta name="viewport" content="width=device-width, initial-scale=1, interactive-widget=resizes-content">/
    );
    assert.match(html, new RegExp(`<title>${escapeRegExp(page.title)}</title>`));
    assert.match(
      html,
      new RegExp(`<meta name="description" content="${escapeRegExp(page.description)}">`)
    );
    assert.match(
      html,
      new RegExp(`<meta property="og:title" content="${escapeRegExp(page.title)}">`)
    );
    assert.match(
      html,
      new RegExp(`<meta name="twitter:title" content="${escapeRegExp(page.title)}">`)
    );
    assert.match(
      html,
      new RegExp(`<meta http-equiv="Content-Security-Policy" content="${escapeRegExp(contentSecurityPolicy)}">`)
    );
    assert.match(html, /<link rel="manifest" href="\/manifest\.webmanifest">/);
    assert.match(html, /<link rel="stylesheet" crossorigin href="\/assets\/[^"]+\.css">/);
  }
});

test("built main page keeps a stable heading and a live status region", () => {
  const html = readDistFile("index.html");

  assert.match(html, /<h1 class="visually-hidden">Clean My Link<\/h1>/);
  assert.match(html, /<p id="status-message" class="status-message" role="status">/);
  assert.doesNotMatch(html, /<h1 id="status-message"/);
});

test("built settings page labels the resolver field and shows the endpoint placeholder", () => {
  const html = readDistFile("settings.html");

  assert.match(html, /<h2 id="settings-resolver-heading">Your link resolver<\/h2>/);
  assert.match(
    html,
    /<input id="settings-resolver-endpoint"[^>]* placeholder="https:\/\/yourendpointgoeshere\?token=xxxxxxx"[^>]* aria-labelledby="settings-resolver-heading"/
  );
  assert.doesNotMatch(html, /settings-resolver-help/);
});

test("Netlify CSP header stays aligned with the shared app policy", () => {
  const netlifyToml = readRootFile("netlify.toml");
  const match = netlifyToml.match(/Content-Security-Policy = "([^"]+)"/);

  assert.ok(match, "Netlify CSP header is missing.");
  assert.equal(match[1], contentSecurityPolicy);
});

test("production CSP allows https connections and the built HTML carries no local origin", () => {
  assert.match(contentSecurityPolicy, /; connect-src 'self' https:; /);
  assert.doesNotMatch(contentSecurityPolicy, /localhost|127\.0\.0\.1/);

  for (const page of Object.values(pages)) {
    const html = readDistFile(path.basename(page.input));
    assert.match(html, /connect-src 'self' https:;/);
    assert.doesNotMatch(html, /localhost|127\.0\.0\.1/);
  }

  const netlifyToml = readRootFile("netlify.toml");
  assert.match(netlifyToml, /Content-Security-Policy = "[^"]*connect-src 'self' https:;[^"]*"/);
});

test("development CSP appends the local http origins to connect-src and only the dev server gets it", () => {
  assert.equal(
    developmentContentSecurityPolicy,
    contentSecurityPolicy.replace(
      "connect-src 'self' https:;",
      "connect-src 'self' https: http://localhost:* http://127.0.0.1:*;"
    )
  );
  assert.notEqual(developmentContentSecurityPolicy, contentSecurityPolicy);

  const page = pages["/index.html"];
  assert.match(renderHeadTags(page), new RegExp(`content="${escapeRegExp(contentSecurityPolicy)}"`));
  assert.match(
    renderHeadTags(page, { development: true }),
    new RegExp(`content="${escapeRegExp(developmentContentSecurityPolicy)}"`)
  );

  const { handler } = appHeadPlugin().transformIndexHtml;
  const source = "<html><head><!-- app-head --></head><body></body></html>";
  const built = handler(source, { path: "/index.html" });
  const served = handler(source, { path: "/index.html", server: {} });

  assert.match(built, new RegExp(`content="${escapeRegExp(contentSecurityPolicy)}"`));
  assert.doesNotMatch(built, /localhost/);
  assert.match(served, new RegExp(`content="${escapeRegExp(developmentContentSecurityPolicy)}"`));
});

// Runs dist/sw.js in a sandbox with a fake worker global, so the fetch
// handler can be called with requests of different origins.
function loadServiceWorker({ offline = false } = {}) {
  const origin = "https://cleanmylink.example";
  const listeners = new Map();
  const calls = { match: [], fetch: [], respondWith: [] };
  const cachedPaths = new Set();
  const self = {
    location: { origin },
    clients: { claim: async () => {} },
    skipWaiting() {},
    addEventListener(type, listener) {
      listeners.set(type, listener);
    }
  };
  const sandbox = {
    self,
    URL,
    caches: {
      async match(request) {
        const url = typeof request === "string" ? request : request.url;
        calls.match.push(url);
        return cachedPaths.has(url) ? { url } : undefined;
      },
      async open() {
        return {
          async addAll(paths) {
            for (const pathname of paths) {
              cachedPaths.add(new URL(pathname, origin).href);
            }
          }
        };
      },
      async keys() {
        return [];
      }
    },
    async fetch(request) {
      calls.fetch.push(request.url);
      if (offline) throw new Error("Offline");
      return { ok: true };
    }
  };

  vm.runInNewContext(readDistFile("sw.js"), sandbox);

  return {
    origin,
    calls,
    async install() {
      let installed;
      listeners.get("install")({ waitUntil: (promise) => { installed = promise; } });
      await installed;
    },
    async dispatchFetch({ url, method = "GET", mode, cache = "default" }) {
      let handled = null;
      listeners.get("fetch")({
        request: { url, method, mode, cache },
        respondWith(promise) {
          calls.respondWith.push(url);
          handled = promise;
        }
      });
      return handled ? handled : null;
    }
  };
}

test("generated service worker serves the Netlify settings navigation from the fresh precache offline", async () => {
  const worker = loadServiceWorker({ offline: true });
  await worker.install();
  const settings = `${worker.origin}/settings.html`;
  for (const pathname of ["/settings", "/settings.html"]) {
    const url = new URL(pathname, worker.origin).href;
    assert.deepEqual(await worker.dispatchFetch({ url, mode: "navigate" }), { url: settings });
  }
  assert.deepEqual(worker.calls.fetch, []);
});

test("generated service worker only handles GETs for the precached app shell", async () => {
  const worker = loadServiceWorker();
  const asset = `${worker.origin}/manifest.webmanifest`;

  for (const request of [
    { url: "https://resolver.example.net/" },
    { url: "http://localhost:8787/" },
    { url: "https://other.example/settings", mode: "navigate" },
    { url: `${worker.origin}/api/resolver` },
    { url: `${worker.origin}/assets/resolver` },
    { url: `${asset}?version=2` },
    { url: asset, cache: "no-store" },
    { url: asset, method: "POST" }
  ]) {
    assert.equal(await worker.dispatchFetch(request), null);
  }

  assert.deepEqual(worker.calls.respondWith, []);
  assert.deepEqual(worker.calls.match, []);
  assert.deepEqual(worker.calls.fetch, []);

  assert.deepEqual(await worker.dispatchFetch({ url: asset }), { ok: true });
  assert.deepEqual(worker.calls.respondWith, [asset]);
  assert.deepEqual(worker.calls.match, [asset]);
  assert.deepEqual(worker.calls.fetch, [asset]);
});
