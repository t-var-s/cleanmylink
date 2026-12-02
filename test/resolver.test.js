import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  ResolverError,
  cleanMetaText,
  createResolver,
  isHostListed,
  metaFieldCaps,
  normalizeManifest,
  normalizeMeta,
  normalizeResolveResponse,
  resolverContractVersion,
  resolverServiceName
} from "../src/resolver.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const contractDir = path.resolve(__dirname, "..", "contract");
const endpoint = "https://resolver.example.net/?token=dev";

const errorStatuses = {
  "bad-url": 400,
  "bad-token": 401,
  blocked: 403,
  method: 405,
  "too-large": 413,
  "rate-limited": 429,
  upstream: 502,
  timeout: 504
};

const fixtures = fs
  .readdirSync(contractDir)
  .filter((file) => file.endsWith(".json"))
  .sort()
  .map((file) => ({
    file,
    ...JSON.parse(fs.readFileSync(path.join(contractDir, file), "utf8"))
  }));

const manifestFixture = fixtures.find((fixture) => fixture.name === "manifest");
const resolveFixtures = fixtures.filter(
  (fixture) => fixture.name !== "manifest" && fixture.response.status === 200
);
const errorFixtures = fixtures.filter((fixture) => fixture.response.status !== 200);

function fixtureByName(name) {
  return fixtures.find((fixture) => fixture.name === name);
}

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" }
  });
}

// The fixtures as a resolver: the manifest for a request without url, each
// recorded response for its request url, and 401 for the wrong token.
function createFixtureFetch({ token = "dev" } = {}) {
  const calls = [];

  async function fetch(input, init = {}) {
    calls.push({ url: String(input), init });
    const url = new URL(String(input));

    if (url.searchParams.get("token") !== token) {
      return jsonResponse(401, { error: "bad-token", message: "token missing or wrong" });
    }

    const target = url.searchParams.get("url");
    if (target === null) {
      return jsonResponse(manifestFixture.response.status, manifestFixture.response.body);
    }

    const fixture = fixtures.find((candidate) => candidate.request.url === target);
    if (!fixture) {
      return jsonResponse(400, { error: "bad-url", message: "no fixture for this url" });
    }

    return jsonResponse(fixture.response.status, fixture.response.body);
  }

  return { fetch, calls };
}

function createSettings(overrides = {}) {
  return {
    endpoint,
    manifest: {
      fetchedAt: 1,
      hosts: manifestFixture.response.body.hosts,
      features: manifestFixture.response.body.features
    },
    ...overrides
  };
}

function abortingFetch() {
  return function fetch(input, init) {
    return new Promise((resolve, reject) => {
      const { signal } = init;
      if (!signal) {
        return;
      }

      signal.addEventListener("abort", () => {
        reject(signal.reason ?? new DOMException("aborted", "AbortError"));
      });
    });
  };
}

test("every contract fixture parses and carries the shared shape", () => {
  assert.ok(fixtures.length >= 18);

  for (const fixture of fixtures) {
    assert.equal(fixture.file, `${fixture.name}.json`);
    assert.equal(typeof fixture.request, "object");
    assert.ok("url" in fixture.request);
    assert.ok(Array.isArray(fixture.upstream));
    assert.equal(typeof fixture.response.status, "number");
    assert.equal(typeof fixture.response.body, "object");
  }

  assert.ok(manifestFixture);
  assert.equal(manifestFixture.request.url, null);
  assert.equal(resolveFixtures.length, 8);
  assert.equal(errorFixtures.length, 11);
  assert.deepEqual(
    new Set(errorFixtures.map((fixture) => fixture.response.status)),
    new Set(Object.values(errorStatuses))
  );
});

test("contract fixture responses normalise without loss", () => {
  assert.deepEqual(normalizeManifest(manifestFixture.response.body), {
    hosts: manifestFixture.response.body.hosts,
    features: manifestFixture.response.body.features
  });

  for (const fixture of resolveFixtures) {
    const { body } = fixture.response;
    assert.equal(body.version, resolverContractVersion, fixture.name);
    assert.deepEqual(
      normalizeResolveResponse(body),
      {
        url: body.url,
        expanded: Boolean(body.expanded),
        meta: body.meta ?? null
      },
      fixture.name
    );
    assert.equal(
      normalizeMeta(body.meta) === null,
      body.meta === undefined,
      `${fixture.name} keeps every meta field`
    );
  }

  for (const fixture of errorFixtures) {
    const { status, body } = fixture.response;
    assert.equal(typeof body.message, "string", fixture.name);
    assert.equal(errorStatuses[body.error], status, fixture.name);
  }
});

test("fetchManifest accepts the fixture manifest and reports the hosts and features", async () => {
  const { fetch, calls } = createFixtureFetch();
  const resolver = createResolver({ fetch, now: () => 1760140800000 });

  assert.deepEqual(await resolver.fetchManifest(endpoint), {
    fetchedAt: 1760140800000,
    hosts: manifestFixture.response.body.hosts,
    features: ["redirects", "meta"]
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, endpoint);
  assert.equal(calls[0].init.method, "GET");
  assert.equal(calls[0].init.headers, undefined);
  assert.equal(calls[0].init.credentials, "omit");
  assert.equal(calls[0].init.cache, "no-store");
  assert.equal(calls[0].init.redirect, "error");
  assert.ok(calls[0].init.signal instanceof AbortSignal);
});

test("fetchManifest rejects the wrong service, the wrong version, non-JSON, and other statuses as invalid", async () => {
  const manifest = manifestFixture.response.body;
  const answers = [
    jsonResponse(200, { ...manifest, service: "other-service" }),
    jsonResponse(200, { ...manifest, version: 2 }),
    jsonResponse(200, { ...manifest, version: "1" }),
    new Response("<!doctype html><title>Not JSON</title>", { status: 200 }),
    jsonResponse(200, ["not", "an", "object"]),
    jsonResponse(404, { error: "not-found" }),
    jsonResponse(500, { error: "boom" })
  ];

  for (const answer of answers) {
    const resolver = createResolver({ fetch: async () => answer });
    await assert.rejects(
      resolver.fetchManifest(endpoint),
      (error) => error instanceof ResolverError && error.kind === "invalid"
    );
  }

  await assert.rejects(
    createResolver({ fetch: async () => jsonResponse(200, manifest) }).fetchManifest("ftp://resolver"),
    (error) => error instanceof ResolverError && error.kind === "invalid"
  );
});

test("fetchManifest maps 401 to unauthorized and a thrown fetch or a timeout to network", async () => {
  const { fetch } = createFixtureFetch({ token: "other" });
  await assert.rejects(
    createResolver({ fetch }).fetchManifest(endpoint),
    (error) => error instanceof ResolverError && error.kind === "unauthorized"
  );

  await assert.rejects(
    createResolver({
      fetch: async () => {
        throw new TypeError("Failed to fetch");
      }
    }).fetchManifest(endpoint),
    (error) => error instanceof ResolverError && error.kind === "network" && error.cause instanceof TypeError
  );

  await assert.rejects(
    createResolver({ fetch: abortingFetch() }).fetchManifest(endpoint, { timeoutMs: 5 }),
    (error) => error instanceof ResolverError && error.kind === "network"
  );

  const controller = new AbortController();
  const pending = createResolver({ fetch: abortingFetch() }).fetchManifest(endpoint, {
    signal: controller.signal,
    timeoutMs: 60000
  });
  controller.abort();
  await assert.rejects(
    pending,
    (error) => error instanceof ResolverError && error.kind === "network"
  );
});

test("fetchManifest defaults malformed hosts and features to empty arrays", async () => {
  const resolver = createResolver({
    fetch: async () =>
      jsonResponse(200, {
        service: resolverServiceName,
        version: 1,
        hosts: ["t.co", 42],
        features: "meta"
      }),
    now: () => 7
  });

  assert.deepEqual(await resolver.fetchManifest(endpoint), {
    fetchedAt: 7,
    hosts: [],
    features: []
  });
  assert.deepEqual(normalizeManifest({ service: resolverServiceName, version: 1 }), {
    hosts: [],
    features: []
  });
});

test("isListedHost matches the hostname exactly and case-insensitively", () => {
  const resolver = createResolver({ fetch: async () => null, settings: createSettings() });

  assert.equal(resolver.isListedHost("https://t.co/AbC123"), true);
  assert.equal(resolver.isListedHost(new URL("https://T.CO/AbC123")), true);
  assert.equal(resolver.isListedHost("https://bit.ly:443/3abc"), true);
  assert.equal(resolver.isListedHost("https://www.t.co/AbC123"), false);
  assert.equal(resolver.isListedHost("https://t.co.example.com/"), false);
  assert.equal(resolver.isListedHost("https://youtu.be/abc"), false);
  assert.equal(resolver.isListedHost("not a url"), false);

  assert.equal(isHostListed("https://xhslink.com/a/1", ["XHSLINK.COM"]), true);
  assert.equal(isHostListed("https://xhslink.com/a/1", "xhslink.com"), false);
  assert.equal(
    createResolver({ fetch: async () => null, settings: { endpoint, manifest: null } }).isListedHost("https://t.co/x"),
    false
  );
  assert.equal(createResolver({ fetch: async () => null }).isListedHost("https://t.co/x"), false);
});

test("isConfigured reads the live settings", () => {
  let settings = { endpoint: null, manifest: null };
  const resolver = createResolver({ fetch: async () => null, settings: () => settings });

  assert.equal(resolver.isConfigured(), false);
  settings = createSettings();
  assert.equal(resolver.isConfigured(), true);
  assert.equal(createResolver({ fetch: async () => null, settings: { endpoint: "nope" } }).isConfigured(), false);
});

test("resolve sends a simple GET with only the url parameter added and returns the normalised fields", async () => {
  const { fetch, calls } = createFixtureFetch();
  const resolver = createResolver({ fetch, settings: createSettings() });
  const fixture = fixtureByName("listed-plain-301");

  const result = await resolver.resolve(new URL(fixture.request.url));

  assert.deepEqual(result, {
    url: fixture.response.body.url,
    expanded: true,
    meta: fixture.response.body.meta
  });
  assert.equal(calls.length, 1);
  const requested = new URL(calls[0].url);
  assert.equal(requested.origin + requested.pathname, "https://resolver.example.net/");
  assert.deepEqual([...requested.searchParams.entries()], [
    ["token", "dev"],
    ["url", fixture.request.url]
  ]);
  assert.equal(calls[0].init.method, "GET");
  assert.equal(calls[0].init.headers, undefined);
  assert.equal(calls[0].init.credentials, "omit");
  assert.equal(calls[0].init.cache, "no-store");
  assert.equal(calls[0].init.redirect, "error");
  assert.ok(calls[0].init.signal instanceof AbortSignal);

  const unlisted = fixtureByName("unlisted-meta-only");
  assert.deepEqual(await resolver.resolve(unlisted.request.url), {
    url: unlisted.request.url,
    expanded: false,
    meta: unlisted.response.body.meta
  });

  const nonHtml = fixtureByName("non-html");
  assert.deepEqual(await resolver.resolve(nonHtml.request.url), {
    url: nonHtml.request.url,
    expanded: false,
    meta: null
  });
});

test("resolve keeps the fragment on the device and puts it back on the answer", async () => {
  const calls = [];
  let answerUrl = "";
  const resolver = createResolver({
    fetch: async (input) => {
      calls.push(new URL(String(input)).searchParams.get("url"));
      return jsonResponse(200, { version: 1, url: answerUrl, expanded: true });
    },
    settings: createSettings()
  });

  answerUrl = "https://www.example.com/article";
  const restored = await resolver.resolve("https://bit.ly/3abc#key=secret");
  assert.equal(calls.at(-1), "https://bit.ly/3abc");
  assert.equal(restored.url, "https://www.example.com/article#key=secret");

  answerUrl = "https://www.example.com/article#own";
  const own = await resolver.resolve(new URL("https://bit.ly/3abc#key=secret"));
  assert.equal(calls.at(-1), "https://bit.ly/3abc");
  assert.equal(own.url, "https://www.example.com/article#own");

  answerUrl = "https://bit.ly/3abc";
  const bare = await resolver.resolve("https://bit.ly/3abc#");
  assert.equal(calls.at(-1), "https://bit.ly/3abc");
  assert.equal(bare.url, "https://bit.ly/3abc");
});

test("resolve never sends a link that carries a username or password", async () => {
  let fetched = 0;
  const resolver = createResolver({
    fetch: async () => {
      fetched += 1;
      return jsonResponse(200, { version: 1, url: "https://example.com/", expanded: false });
    },
    settings: createSettings()
  });

  assert.equal(await resolver.resolve("https://user:pass@example.com/a"), null);
  assert.equal(await resolver.resolve("https://user@example.com/a"), null);
  assert.equal(await resolver.resolve(new URL("https://:pass@example.com/a")), null);
  assert.equal(fetched, 0);
});

test("resolve drops a response whose url is missing or not http(s)", async () => {
  const bodies = [
    { version: 1, expanded: true },
    { version: 1, url: 42 },
    { version: 1, url: "javascript:alert(1)" },
    { version: 1, url: "ftp://example.com/" },
    { version: 1, url: "/relative" },
    ["https://example.com/"],
    null
  ];

  for (const body of bodies) {
    const resolver = createResolver({
      fetch: async () => jsonResponse(200, body),
      settings: createSettings()
    });
    assert.equal(await resolver.resolve("https://bit.ly/x"), null, JSON.stringify(body));
  }

  assert.equal(normalizeResolveResponse({ url: "https://example.com/", expanded: "yes" }).expanded, true);
  assert.equal(normalizeResolveResponse({ url: "https://example.com/" }).expanded, false);
});

test("resolve caps and cleans meta and drops bad fields or a bad meta whole", async () => {
  const longTitle = "t".repeat(metaFieldCaps.title + 50);
  const resolver = createResolver({
    fetch: async () =>
      jsonResponse(200, {
        version: 1,
        url: "https://www.example.com/a",
        expanded: false,
        meta: {
          title: `  ${longTitle}  `,
          description: "line one\n\n  line\ttwo\u0000\u0007 \u009Fend ",
          siteName: 42,
          canonical: "not a url",
          extra: "ignored"
        }
      }),
    settings: createSettings()
  });

  const result = await resolver.resolve("https://www.example.com/a");

  assert.equal(result.meta.title.length, metaFieldCaps.title);
  assert.equal(result.meta.description, "line one line two end");
  assert.equal("siteName" in result.meta, false);
  assert.equal("canonical" in result.meta, false);
  assert.equal("extra" in result.meta, false);

  assert.equal(normalizeMeta({ canonical: "ftp://example.com/" }), null);
  assert.deepEqual(normalizeMeta({ canonical: " https://example.com/page " }), {
    canonical: "https://example.com/page"
  });
  assert.equal(normalizeMeta(["title"]), null);
  assert.equal(normalizeMeta("title"), null);
  assert.equal(normalizeMeta({ title: "" }), null);
  assert.equal(normalizeMeta({ title: "\u0001\u0002" }), null);
  assert.equal(normalizeMeta(undefined), null);

  const emoji = "😀".repeat(metaFieldCaps.siteName + 1);
  assert.equal(Array.from(cleanMetaText(emoji, metaFieldCaps.siteName)).length, metaFieldCaps.siteName);
  assert.equal(cleanMetaText("a".repeat(5), 5), "aaaaa");
});

test("resolve returns null on every error status, a thrown fetch, a timeout, and when unconfigured", async () => {
  const { fetch } = createFixtureFetch();
  const resolver = createResolver({ fetch, settings: createSettings() });

  for (const fixture of errorFixtures) {
    assert.equal(await resolver.resolve(fixture.request.url), null, fixture.name);
  }

  assert.equal(
    await createResolver({ fetch: createFixtureFetch({ token: "other" }).fetch, settings: createSettings() })
      .resolve("https://bit.ly/3abc"),
    null
  );

  assert.equal(
    await createResolver({
      fetch: async () => {
        throw new TypeError("Failed to fetch");
      },
      settings: createSettings()
    }).resolve("https://bit.ly/3abc"),
    null
  );

  assert.equal(
    await createResolver({ fetch: abortingFetch(), settings: createSettings() })
      .resolve("https://bit.ly/3abc", { timeoutMs: 5 }),
    null
  );

  assert.equal(
    await createResolver({
      fetch: async () => new Response("not json", { status: 200 }),
      settings: createSettings()
    }).resolve("https://bit.ly/3abc"),
    null
  );

  let fetched = 0;
  const unconfigured = createResolver({
    fetch: async () => {
      fetched += 1;
      return jsonResponse(200, {});
    },
    settings: { endpoint: null, manifest: null }
  });
  assert.equal(await unconfigured.resolve("https://bit.ly/3abc"), null);
  assert.equal(await createResolver({ fetch, settings: createSettings() }).resolve("not a url"), null);
  assert.equal(fetched, 0);
});

// History. The fixtures under contract/history/ have their own shape; the
// client only sends entries and hands the answer's list on, so it plays the
// recorded responses and leaves the merge to test/sync.test.js.
const historyDir = path.join(contractDir, "history");
const historyFixtures = fs
  .readdirSync(historyDir)
  .filter((file) => file.endsWith(".json"))
  .sort()
  .map((file) => JSON.parse(fs.readFileSync(path.join(historyDir, file), "utf8")));
const historyManifest = historyFixtures.find((fixture) => fixture.name === "history-manifest").response.body;

function createHistorySettings(overrides = {}) {
  return createSettings({
    manifest: { fetchedAt: 1, hosts: historyManifest.hosts, features: historyManifest.features },
    ...overrides
  });
}

test("hasHistory reads the feature from the live manifest", () => {
  let settings = createSettings();
  const resolver = createResolver({ fetch: async () => null, settings: () => settings });

  assert.equal(resolver.hasHistory(), false);
  settings = createHistorySettings();
  assert.equal(resolver.hasHistory(), true);
  settings = createHistorySettings({ endpoint: null });
  assert.equal(resolver.hasHistory(), false);
  settings = { endpoint, manifest: null };
  assert.equal(resolver.hasHistory(), false);
  settings = { endpoint, manifest: { features: "history" } };
  assert.equal(resolver.hasHistory(), false);
  assert.equal(createResolver({ fetch: async () => null }).hasHistory(), false);
  assert.deepEqual(normalizeManifest(historyManifest).features, ["redirects", "meta", "history"]);
});

test("syncHistory posts the entries as a simple request with only the history parameter added", async () => {
  const calls = [];
  const saved = [{ url: "https://example.com/saved", timestamp: 5 }];
  const resolver = createResolver({
    fetch: async (input, init) => {
      calls.push({ url: String(input), init });
      return jsonResponse(200, { version: 1, entries: saved });
    },
    settings: createHistorySettings()
  });
  const entries = [
    { url: "https://example.com/a", timestamp: 7, meta: { title: "A" } },
    { url: "https://example.com/b", timestamp: 6 }
  ];

  assert.deepEqual(await resolver.syncHistory(entries), saved);
  assert.equal(calls.length, 1);
  const requested = new URL(calls[0].url);
  assert.equal(requested.origin + requested.pathname, "https://resolver.example.net/");
  assert.deepEqual([...requested.searchParams.entries()], [
    ["token", "dev"],
    ["history", "1"]
  ]);
  assert.equal(calls[0].init.method, "POST");
  // A string body and no headers: the browser labels it text/plain, so the
  // request needs no preflight.
  assert.equal(typeof calls[0].init.body, "string");
  assert.deepEqual(JSON.parse(calls[0].init.body), { version: 1, entries });
  assert.equal(calls[0].init.headers, undefined);
  assert.equal(calls[0].init.credentials, "omit");
  assert.equal(calls[0].init.cache, "no-store");
  assert.equal(calls[0].init.redirect, "error");
  assert.equal(calls[0].init.keepalive, false);
  assert.ok(calls[0].init.signal instanceof AbortSignal);

  await resolver.syncHistory([], { keepalive: true });
  assert.equal(calls[1].init.keepalive, true);
  assert.deepEqual(JSON.parse(calls[1].init.body), { version: 1, entries: [] });
});

test("syncHistory hands on the recorded list of every 200 history fixture and null for the others", async () => {
  for (const fixture of historyFixtures.filter((candidate) => candidate.request.history)) {
    const resolver = createResolver({
      fetch: async () => jsonResponse(fixture.response.status, fixture.response.body),
      settings: createHistorySettings()
    });
    const answer = await resolver.syncHistory(fixture.request.body?.entries ?? []);

    assert.deepEqual(
      answer,
      fixture.response.status === 200 ? fixture.response.body.entries : null,
      fixture.name
    );
  }
});

test("syncHistory returns null on every other outcome and never throws", async () => {
  const answers = [
    jsonResponse(401, { error: "bad-token", message: "token missing or wrong" }),
    jsonResponse(429, { error: "rate-limited", message: "too many requests for this token" }),
    jsonResponse(502, { error: "upstream", message: "unexpected failure" }),
    new Response("not json", { status: 200 }),
    jsonResponse(200, { version: 1 }),
    jsonResponse(200, { version: 1, entries: { url: "https://example.com/" } }),
    jsonResponse(200, [{ url: "https://example.com/", timestamp: 1 }]),
    jsonResponse(200, null)
  ];

  for (const answer of answers) {
    const resolver = createResolver({ fetch: async () => answer, settings: createHistorySettings() });
    assert.equal(await resolver.syncHistory([]), null);
  }

  assert.equal(
    await createResolver({
      fetch: async () => {
        throw new TypeError("Failed to fetch");
      },
      settings: createHistorySettings()
    }).syncHistory([]),
    null
  );
  assert.equal(
    await createResolver({ fetch: abortingFetch(), settings: createHistorySettings() })
      .syncHistory([], { timeoutMs: 5 }),
    null
  );

  const controller = new AbortController();
  const pending = createResolver({ fetch: abortingFetch(), settings: createHistorySettings() })
    .syncHistory([], { signal: controller.signal, timeoutMs: 60000 });
  controller.abort();
  assert.equal(await pending, null);
});

test("syncHistory makes no request without the feature, without an endpoint, or without a list", async () => {
  let fetched = 0;
  const fetch = async () => {
    fetched += 1;
    return jsonResponse(200, { version: 1, entries: [] });
  };

  assert.equal(await createResolver({ fetch, settings: createSettings() }).syncHistory([]), null);
  assert.equal(
    await createResolver({ fetch, settings: createHistorySettings({ endpoint: null }) }).syncHistory([]),
    null
  );
  assert.equal(await createResolver({ fetch, settings: createHistorySettings() }).syncHistory(null), null);
  assert.equal(await createResolver({ fetch }).syncHistory([]), null);
  assert.equal(fetched, 0);
});
