// The contract skeleton through app.request: configuration, method, the two
// tokens, headers on every status, the manifest, url validation, the rate
// limit, and the history route.

import { describe, expect, it, vi } from "vitest";
import { MAX_HISTORY_BODY_BYTES, MAX_URL_BYTES, tokensMatch, type Deps } from "../src/app";
import { DEFAULT_HOSTS, type ResolverEnv } from "../src/config";
import {
  BASE_ENV,
  ORIGIN,
  SHARED_ENV,
  SHARED_TOKEN,
  TOKEN,
  appWith,
  historyRequest,
  historyUrl,
  memoryStore,
  resolveUrl,
} from "./helpers";

const PAGE = {
  url: "https://www.example.com/",
  status: 200,
  headers: { "content-type": "text/html; charset=utf-8" },
  body: "<!doctype html><html><head><title>Example</title></head><body></body></html>",
};

const FIXED = {
  "cache-control": "no-store",
  "content-type": "application/json; charset=utf-8",
  "x-content-type-options": "nosniff",
  vary: "Origin",
};

function expectFixedHeaders(response: Response) {
  for (const [name, value] of Object.entries(FIXED)) {
    expect(response.headers.get(name), name).toBe(value);
  }
}

// One request per status the resolver can answer, with what produces it.
const STATUS_CASES: Array<{
  status: number;
  url: string;
  init?: RequestInit;
  env?: Record<string, string>;
  deps?: Omit<Deps, "fetch">;
}> = [
  { status: 200, url: resolveUrl(null) },
  { status: 200, url: resolveUrl("https://www.example.com/") },
  { status: 204, url: resolveUrl(null), init: { method: "OPTIONS" } },
  { status: 400, url: resolveUrl("ftp://example.com/") },
  { status: 401, url: resolveUrl(null, "wrong") },
  { status: 403, url: resolveUrl("http://127.0.0.1/") },
  { status: 405, url: resolveUrl(null), init: { method: "DELETE" } },
  { status: 405, url: historyUrl() },
  { status: 200, url: historyUrl(), init: { method: "POST", body: '{"version":1,"entries":[]}' }, deps: { history: () => memoryStore().store } },
  { status: 400, url: historyUrl(), init: { method: "POST", body: "not json" }, deps: { history: () => memoryStore().store } },
  { status: 403, url: historyUrl(), init: { method: "POST", body: '{"version":1,"entries":[]}' } },
  { status: 413, url: resolveUrl(`https://www.example.com/?q=${"a".repeat(MAX_URL_BYTES)}`) },
  { status: 429, url: resolveUrl("https://www.example.com/"), deps: { limit: async () => false } },
  { status: 500, url: resolveUrl(null), env: {} },
  { status: 502, url: resolveUrl("https://nowhere.example/") },
];

describe("headers on every status", () => {
  for (const { status, url, init, env, deps } of STATUS_CASES) {
    it(`${status} for an allowed origin`, async () => {
      const { app } = appWith([PAGE], deps);
      const headers = { ...(init?.headers as Record<string, string>), Origin: ORIGIN };
      const response = await app.request(url, { ...init, headers }, env ?? BASE_ENV);
      expect(response.status).toBe(status);
      expect(response.headers.get("access-control-allow-origin")).toBe(ORIGIN);
      expectFixedHeaders(response);
    });

    it(`${status} for a foreign origin`, async () => {
      const { app } = appWith([PAGE], deps);
      const response = await app.request(url, { ...init, headers: { Origin: "https://evil.example" } }, env ?? BASE_ENV);
      expect(response.status).toBe(status);
      expect(response.headers.get("access-control-allow-origin")).toBeNull();
      expectFixedHeaders(response);
    });
  }

  it("matches origins exactly, port and scheme included", async () => {
    const { app } = appWith();
    for (const origin of ["http://localhost:5173", "http://localhost:4173"]) {
      const response = await app.request(resolveUrl(null), { headers: { Origin: origin } }, BASE_ENV);
      expect(response.headers.get("access-control-allow-origin")).toBe(origin);
    }
    for (const origin of ["http://localhost:5174", "https://localhost:5173", "http://cleanmylink.viewfromtheweb.com", `${ORIGIN}/`]) {
      const response = await app.request(resolveUrl(null), { headers: { Origin: origin } }, BASE_ENV);
      expect(response.headers.get("access-control-allow-origin"), origin).toBeNull();
    }
  });

  it("reads the allowed origins from RESOLVER_ORIGINS", async () => {
    const { app } = appWith();
    const env = { ...BASE_ENV, RESOLVER_ORIGINS: "https://a.example, https://b.example" };
    const allowed = await app.request(resolveUrl(null), { headers: { Origin: "https://b.example" } }, env);
    expect(allowed.headers.get("access-control-allow-origin")).toBe("https://b.example");
    const dropped = await app.request(resolveUrl(null), { headers: { Origin: ORIGIN } }, env);
    expect(dropped.headers.get("access-control-allow-origin")).toBeNull();
  });
});

describe("configuration", () => {
  it("answers 500 misconfigured without a token, before the token check", async () => {
    const { app } = appWith();
    for (const env of [{}, { RESOLVER_TOKEN: "" }, undefined]) {
      const response = await app.request(resolveUrl(null), {}, env);
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({ error: "misconfigured", message: "RESOLVER_TOKEN is not set" });
    }
  });

  it.each([
    ["RESOLVER_MAX_HOPS", "five"],
    ["RESOLVER_HOP_TIMEOUT_MS", "3s"],
    ["RESOLVER_TOTAL_TIMEOUT_MS", ""],
    ["RESOLVER_MAX_BODY_BYTES", "-1"],
    ["RESOLVER_CACHE_TTL_S", "1.5"],
    ["RESOLVER_CACHE_MAX_ENTRIES", "lots"],
    ["RESOLVER_MAX_HOPS", "0"],
    ["RESOLVER_HOSTS", "bit.ly,example.com/path"],
    ["RESOLVER_HOSTS", "bit.ly:8080"],
  ])("answers 500 when %s is %j", async (name, value) => {
    const { app } = appWith();
    const response = await app.request(resolveUrl(null), {}, { ...BASE_ENV, [name]: value });
    expect(response.status).toBe(500);
    const body = (await response.json()) as { error: string; message: string };
    expect(body.error).toBe("misconfigured");
    expect(body.message).toContain(name);
  });

  it("answers 500 when the shared token equals the personal one", async () => {
    const { app } = appWith();
    const response = await app.request(resolveUrl(null), {}, { ...BASE_ENV, RESOLVER_SHARED_TOKEN: TOKEN });
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: "misconfigured",
      message: "RESOLVER_SHARED_TOKEN must differ from RESOLVER_TOKEN",
    });
  });

  it("accepts zero for the cache settings", async () => {
    const { app } = appWith();
    const env = { ...BASE_ENV, RESOLVER_CACHE_TTL_S: "0", RESOLVER_CACHE_MAX_ENTRIES: "0" };
    expect((await app.request(resolveUrl(null), {}, env)).status).toBe(200);
  });
});

describe("methods", () => {
  it.each(["POST", "PUT", "DELETE", "PATCH"])("refuses %s with 405, before the token check", async (method) => {
    const { app } = appWith();
    const response = await app.request(resolveUrl(null, "wrong"), { method }, BASE_ENV);
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("GET, HEAD, OPTIONS");
    expect(await response.json()).toEqual({ error: "method", message: "only GET, HEAD, and OPTIONS are allowed" });
  });

  it("answers OPTIONS with the CORS headers and no body, token or not", async () => {
    const { app } = appWith();
    const response = await app.request(
      "https://resolver.test/?url=https%3A%2F%2Fbit.ly%2Fx",
      { method: "OPTIONS", headers: { Origin: ORIGIN, "Access-Control-Request-Method": "GET" } },
      BASE_ENV,
    );
    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-methods")).toBe("GET, POST");
    expect(response.headers.get("access-control-allow-origin")).toBe(ORIGIN);
    expect(await response.text()).toBe("");
  });

  it("answers HEAD with the GET status and headers and no body", async () => {
    for (const url of [resolveUrl(null), resolveUrl(null, "wrong"), resolveUrl("https://www.example.com/")]) {
      const get = await appWith([PAGE]).app.request(url, { headers: { Origin: ORIGIN } }, BASE_ENV);
      const head = await appWith([PAGE]).app.request(url, { method: "HEAD", headers: { Origin: ORIGIN } }, BASE_ENV);
      expect(head.status).toBe(get.status);
      expect([...head.headers.entries()]).toEqual([...get.headers.entries()]);
      expect(await head.text()).toBe("");
      expect((await get.text()).length).toBeGreaterThan(0);
    }
  });
});

describe("token", () => {
  it("refuses a missing or wrong token, the manifest included", async () => {
    const { app } = appWith();
    for (const url of [
      "https://resolver.test/",
      "https://resolver.test/?token=",
      resolveUrl(null, `${TOKEN}x`),
      resolveUrl(null, TOKEN.slice(0, -1)),
      resolveUrl("https://www.example.com/", "wrong"),
    ]) {
      const response = await app.request(url, {}, BASE_ENV);
      expect(response.status, url).toBe(401);
      expect(await response.json()).toEqual({ error: "bad-token", message: "token missing or wrong" });
    }
  });

  it("accepts the shared token beside the personal one, and no third", async () => {
    const { app, upstream } = appWith([PAGE]);
    for (const token of [TOKEN, SHARED_TOKEN]) {
      const manifest = await app.request(resolveUrl(null, token), {}, SHARED_ENV);
      expect(manifest.status, token).toBe(200);
      expect(await manifest.json()).toMatchObject({ service: "cleanmylink-resolver", features: ["redirects", "meta"] });
      const resolved = await app.request(resolveUrl(`https://www.example.com/?for=${token}`), {}, SHARED_ENV);
      expect(resolved.status, token).toBe(502);
      const page = await app.request(resolveUrl("https://www.example.com/", token), {}, SHARED_ENV);
      expect(await page.json(), token).toMatchObject({ url: "https://www.example.com/", meta: { title: "Example" } });
    }
    for (const token of ["wrong", `${SHARED_TOKEN}x`, `${TOKEN}${SHARED_TOKEN}`, ""]) {
      expect((await app.request(resolveUrl(null, token), {}, SHARED_ENV)).status, token).toBe(401);
    }
    // Each token has its own cached answers: the cache is keyed by the request URL.
    expect(upstream.calls.filter((call) => call.url === "https://www.example.com/")).toHaveLength(2);
  });

  it("knows no shared token when RESOLVER_SHARED_TOKEN is unset or empty", async () => {
    const { app } = appWith();
    for (const env of [BASE_ENV, { ...BASE_ENV, RESOLVER_SHARED_TOKEN: "" }]) {
      expect((await app.request(resolveUrl(null, SHARED_TOKEN), {}, env)).status).toBe(401);
      expect((await app.request(resolveUrl(null, ""), {}, env)).status).toBe(401);
      expect((await app.request(resolveUrl(null), {}, env)).status).toBe(200);
    }
  });

  it("compares in constant time over digests", async () => {
    expect(await tokensMatch("abc", "abc")).toBe(true);
    expect(await tokensMatch("abc", "abd")).toBe(false);
    expect(await tokensMatch("", "abc")).toBe(false);
    expect(await tokensMatch("abc".repeat(100), "abc")).toBe(false);
  });
});

describe("manifest", () => {
  it("lists the default hosts and both features", async () => {
    const { app } = appWith();
    const response = await app.request(resolveUrl(null), {}, BASE_ENV);
    expect(await response.json()).toEqual({
      service: "cleanmylink-resolver",
      version: 1,
      features: ["redirects", "meta"],
      hosts: DEFAULT_HOSTS.split(","),
    });
  });

  it("drops redirects when no host is listed", async () => {
    const { app } = appWith();
    const response = await app.request(resolveUrl(null), {}, { ...BASE_ENV, RESOLVER_HOSTS: "" });
    expect(await response.json()).toMatchObject({ features: ["meta"], hosts: [] });
  });

  it("lower-cases and trims configured hosts", async () => {
    const { app } = appWith();
    const response = await app.request(resolveUrl(null), {}, { ...BASE_ENV, RESOLVER_HOSTS: " Bit.LY , t.co," });
    expect(await response.json()).toMatchObject({ hosts: ["bit.ly", "t.co"] });
  });
});

describe("url validation", () => {
  it.each([
    ["", "url is empty"],
    ["not a url", "url must be an absolute http or https URL"],
    ["/relative/path", "url must be an absolute http or https URL"],
    ["javascript:alert(1)", "url must be an absolute http or https URL"],
    ["ftp://example.com/file", "url must be an absolute http or https URL"],
    ["data:text/html,hi", "url must be an absolute http or https URL"],
  ])("answers 400 for %j", async (url, message) => {
    const { app, upstream } = appWith();
    const response = await app.request(resolveUrl(url), {}, BASE_ENV);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "bad-url", message });
    expect(upstream.calls).toEqual([]);
  });

  it("answers 413 above 8192 bytes and accepts 8192", async () => {
    const prefix = "https://www.example.com/?q=";
    const exact = prefix + "a".repeat(MAX_URL_BYTES - prefix.length);
    const { app } = appWith([{ ...PAGE, url: exact }]);
    expect((await app.request(resolveUrl(exact), {}, BASE_ENV)).status).toBe(200);
    const over = await app.request(resolveUrl(`${exact}a`), {}, BASE_ENV);
    expect(over.status).toBe(413);
    expect(await over.json()).toEqual({ error: "too-large", message: "url exceeds 8192 bytes" });
  });

  it("counts bytes, not characters", async () => {
    const prefix = "https://www.example.com/?q=";
    const url = prefix + "é".repeat((MAX_URL_BYTES - prefix.length) / 2 + 1);
    const { app } = appWith();
    expect((await app.request(resolveUrl(url), {}, BASE_ENV)).status).toBe(413);
  });

  it("echoes the requested url for an unlisted host", async () => {
    const { app } = appWith([PAGE]);
    const response = await app.request(resolveUrl("https://www.example.com/"), {}, BASE_ENV);
    expect(await response.json()).toEqual({
      version: 1,
      url: "https://www.example.com/",
      expanded: false,
      hops: ["https://www.example.com/"],
      meta: { title: "Example" },
    });
  });
});

describe("rate limit", () => {
  const LINK = "https://www.example.com/";

  // A limiter that answers `allow` and records what it was asked.
  function recording(allow = true) {
    const calls: Array<{ env: ResolverEnv; key: string }> = [];
    const limit = async (env: ResolverEnv, key: string) => {
      calls.push({ env, key });
      return allow;
    };
    return { calls, limit };
  }

  it("answers 429 rate-limited when the limiter refuses, without fetching", async () => {
    const { app, upstream } = appWith([PAGE], { limit: async () => false });
    const response = await app.request(resolveUrl(LINK), {}, BASE_ENV);
    expect(response.status).toBe(429);
    expect(await response.json()).toEqual({ error: "rate-limited", message: "too many requests for this token" });
    expect(upstream.calls).toEqual([]);
  });

  it("asks with the request's env and the key personal, never the token", async () => {
    const { calls, limit } = recording();
    const { app } = appWith([PAGE], { limit });
    const env = { ...BASE_ENV };
    expect((await app.request(resolveUrl(LINK), {}, env)).status).toBe(200);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.env).toBe(env);
    expect(calls[0]!.key).toBe("personal");
    expect(calls[0]!.key).not.toContain(TOKEN);
  });

  it("asks with the key shared for the shared token", async () => {
    const { calls, limit } = recording();
    const { app } = appWith([PAGE], { limit });
    expect((await app.request(resolveUrl(LINK, SHARED_TOKEN), {}, SHARED_ENV)).status).toBe(200);
    expect((await app.request(resolveUrl(`${LINK}?again`), {}, SHARED_ENV)).status).toBe(502);
    expect(calls.map((call) => call.key)).toEqual(["shared", "personal"]);
    for (const { key } of calls) {
      expect(key).not.toContain(TOKEN);
      expect(key).not.toContain(SHARED_TOKEN);
    }
  });

  it("refuses one role without refusing the other", async () => {
    const limit = async (_: ResolverEnv, key: string) => key !== "shared";
    const { app } = appWith([PAGE], { limit });
    expect((await app.request(resolveUrl(LINK, SHARED_TOKEN), {}, SHARED_ENV)).status).toBe(429);
    expect((await app.request(resolveUrl(LINK), {}, SHARED_ENV)).status).toBe(200);
  });

  it("is not asked for OPTIONS, the manifest, a wrong token, a bad url, a url over 8 KB, or a cached answer", async () => {
    const { calls, limit } = recording();
    const { app, upstream } = appWith([PAGE], { limit });
    const cases: Array<{ name: string; url: string; init?: RequestInit; status: number }> = [
      { name: "OPTIONS", url: resolveUrl(LINK), init: { method: "OPTIONS" }, status: 204 },
      { name: "manifest", url: resolveUrl(null), status: 200 },
      { name: "wrong token", url: resolveUrl(LINK, "wrong"), status: 401 },
      { name: "bad url", url: resolveUrl("not a url"), status: 400 },
      { name: "url over 8 KB", url: resolveUrl(`${LINK}?q=${"a".repeat(MAX_URL_BYTES)}`), status: 413 },
    ];
    for (const { name, url, init, status } of cases) {
      expect((await app.request(url, init, BASE_ENV)).status, name).toBe(status);
    }
    expect(calls).toEqual([]);

    expect((await app.request(resolveUrl(LINK), {}, BASE_ENV)).status).toBe(200);
    expect(calls).toHaveLength(1);
    expect((await app.request(resolveUrl(LINK), {}, BASE_ENV)).status).toBe(200);
    expect(upstream.calls).toHaveLength(1);
    expect(calls).toHaveLength(1);
  });

  it("is asked for HEAD, which fetches like GET", async () => {
    const { calls, limit } = recording(false);
    const { app, upstream } = appWith([PAGE], { limit });
    const response = await app.request(resolveUrl(LINK), { method: "HEAD" }, BASE_ENV);
    expect(response.status).toBe(429);
    expect(calls).toHaveLength(1);
    expect(upstream.calls).toEqual([]);
  });

  it.each([
    [
      "throws",
      () => {
        throw new Error("limiter down");
      },
    ],
    [
      "rejects",
      async () => {
        throw new Error("limiter down");
      },
    ],
  ])("lets the request through when the limiter %s", async (_, limit) => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const { app, upstream } = appWith([PAGE], { limit });
      expect((await app.request(resolveUrl(LINK), {}, BASE_ENV)).status).toBe(200);
      expect(upstream.calls).toHaveLength(1);
    } finally {
      spy.mockRestore();
    }
  });

  it("limits nothing without a limiter", async () => {
    const links = Array.from({ length: 70 }, (_, n) => `${LINK}?n=${n + 1}`);
    const { app } = appWith(links.map((url) => ({ ...PAGE, url })));
    for (const link of links) {
      expect((await app.request(resolveUrl(link), {}, BASE_ENV)).status, link).toBe(200);
    }
  });
});

describe("history", () => {
  const NOW = 1796170000000;
  const ENTRY = { url: "https://www.example.com/a", timestamp: NOW - 60_000, meta: { title: "A" } };

  function historyApp(deps: Omit<Deps, "fetch"> = {}, initial = [ENTRY]) {
    const memory = memoryStore(initial);
    return { memory, ...appWith([PAGE], { now: () => NOW, history: () => memory.store, ...deps }) };
  }

  it("lists history in the manifest for the personal token only, and only with a store", async () => {
    const { app } = historyApp();
    const personal = await app.request(resolveUrl(null), {}, SHARED_ENV);
    expect(await personal.json()).toMatchObject({ features: ["redirects", "meta", "history"] });
    const shared = await app.request(resolveUrl(null, SHARED_TOKEN), {}, SHARED_ENV);
    expect(await shared.json()).toMatchObject({ features: ["redirects", "meta"] });
    const noHosts = await app.request(resolveUrl(null), {}, { ...BASE_ENV, RESOLVER_HOSTS: "" });
    expect(await noHosts.json()).toMatchObject({ features: ["meta", "history"] });

    for (const deps of [{}, { history: () => undefined }]) {
      const without = await appWith([], deps).app.request(resolveUrl(null), {}, BASE_ENV);
      expect(await without.json()).toMatchObject({ features: ["redirects", "meta"] });
    }
  });

  it("hands the store the request's env", async () => {
    const memory = memoryStore();
    const seen: ResolverEnv[] = [];
    const { app } = appWith([], {
      history: (env) => {
        seen.push(env);
        return memory.store;
      },
    });
    const env = { ...BASE_ENV };
    await app.request(...historyRequest([]), env);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toBe(env);
  });

  it("merges the entries and answers the whole list, with the app's clock", async () => {
    const { app, memory, upstream } = historyApp();
    const fresh = { url: "https://www.example.com/b", timestamp: NOW - 1000 };
    const response = await app.request(...historyRequest([fresh]), BASE_ENV);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ version: 1, entries: [fresh, ENTRY] });
    expect(memory.syncs).toEqual([{ incoming: [fresh], now: NOW, result: expect.anything() }]);
    expect(upstream.calls).toEqual([]);
  });

  it("reads the body as JSON whatever its Content-Type", async () => {
    const { app } = historyApp();
    for (const type of ["text/plain;charset=UTF-8", "application/json", "application/x-www-form-urlencoded"]) {
      const response = await app.request(
        historyUrl(),
        { method: "POST", headers: { "Content-Type": type }, body: '{"version":1,"entries":[]}' },
        BASE_ENV,
      );
      expect(response.status, type).toBe(200);
      expect(await response.json()).toEqual({ version: 1, entries: [ENTRY] });
    }
  });

  it("takes the parameter's presence, ignores a url beside it, and never fetches", async () => {
    const { app, upstream, lines } = historyApp();
    for (const query of ["history", "history=", "history=0", "history=1&url=https%3A%2F%2Fwww.example.com%2F"]) {
      const response = await app.request(
        `${resolveUrl(null)}&${query}`,
        { method: "POST", body: '{"entries":[]}' },
        BASE_ENV,
      );
      expect(response.status, query).toBe(200);
      expect(await response.json()).toEqual({ version: 1, entries: [ENTRY] });
    }
    expect(upstream.calls).toEqual([]);
    expect(lines.every((line) => line === "POST 200 - 0 hops 0 ms history")).toBe(true);
  });

  it.each([
    ["not JSON", "not json", "body is not JSON"],
    ["an empty body", "", "body is not JSON"],
    ["no entries", '{"version":1}', "body has no entries array"],
    ["entries that are not an array", '{"entries":{"url":"https://a.example/"}}', "body has no entries array"],
    ["an array", "[]", "body has no entries array"],
    ["null", "null", "body has no entries array"],
  ])("answers 400 bad-body for %s", async (_, body, message) => {
    const { app, memory } = historyApp();
    const response = await app.request(historyUrl(), { method: "POST", body }, BASE_ENV);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "bad-body", message });
    expect(memory.syncs).toEqual([]);
  });

  it("answers 413 for a body over 1 MB, declared or not, and accepts 1 MB", async () => {
    const { app, memory } = historyApp();
    const padded = (bytes: number) => {
      const shell = '{"entries":[],"pad":""}';
      return shell.replace('""', `"${"a".repeat(bytes - shell.length)}"`);
    };
    const exact = await app.request(historyUrl(), { method: "POST", body: padded(MAX_HISTORY_BODY_BYTES) }, BASE_ENV);
    expect(exact.status).toBe(200);

    const over = padded(MAX_HISTORY_BODY_BYTES + 1);
    const declared = await app.request(historyUrl(), { method: "POST", body: over }, BASE_ENV);
    expect(declared.status).toBe(413);
    expect(await declared.json()).toEqual({ error: "too-large", message: "body exceeds 1048576 bytes" });

    // A streamed body carries no Content-Length, so the read itself stops.
    const bytes = new TextEncoder().encode(over);
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent >= bytes.byteLength) return controller.close();
        controller.enqueue(bytes.slice(sent, sent + 65536));
        sent += 65536;
      },
    });
    const streamed = await app.request(
      historyUrl(),
      { method: "POST", body: stream, duplex: "half" } as RequestInit,
      BASE_ENV,
    );
    expect(streamed.status).toBe(413);
    expect(memory.syncs).toHaveLength(1);
  });

  it("answers 403 no-history for the shared token and without a store, before reading the body", async () => {
    const { app, memory } = historyApp();
    const shared = await app.request(...historyRequest([ENTRY], SHARED_TOKEN), SHARED_ENV);
    expect(shared.status).toBe(403);
    expect(await shared.json()).toEqual({ error: "no-history", message: "this token may not use history" });
    const sharedBadBody = await app.request(historyUrl(SHARED_TOKEN), { method: "POST", body: "not json" }, SHARED_ENV);
    expect(sharedBadBody.status).toBe(403);
    expect(memory.syncs).toEqual([]);

    for (const deps of [{}, { history: () => undefined }]) {
      const response = await appWith([], deps).app.request(historyUrl(), { method: "POST", body: "not json" }, BASE_ENV);
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ error: "no-history", message: "this resolver keeps no history" });
    }
  });

  it("refuses a missing or wrong token before anything else but the method", async () => {
    const { app, memory } = historyApp();
    const wrong = await app.request(...historyRequest([ENTRY], "wrong"), BASE_ENV);
    expect(wrong.status).toBe(401);
    expect(memory.syncs).toEqual([]);
  });

  it.each(["GET", "HEAD", "PUT", "DELETE", "PATCH"])("refuses %s with 405, before the token check", async (method) => {
    const { app, memory } = historyApp();
    const response = await app.request(historyUrl("wrong"), { method }, BASE_ENV);
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("POST, OPTIONS");
    if (method !== "HEAD") expect(await response.json()).toEqual({ error: "method", message: "history takes POST" });
    expect(memory.syncs).toEqual([]);
  });

  it("counts under personal-history, apart from resolving, and is refused with 429", async () => {
    const keys: string[] = [];
    const refused = new Set<string>();
    const limit = async (_: ResolverEnv, key: string) => {
      keys.push(key);
      return !refused.has(key);
    };
    const { app, memory } = historyApp({ limit });
    expect((await app.request(...historyRequest([]), BASE_ENV)).status).toBe(200);
    expect((await app.request(resolveUrl("https://www.example.com/"), {}, BASE_ENV)).status).toBe(200);
    expect(keys).toEqual(["personal-history", "personal"]);

    refused.add("personal-history");
    const response = await app.request(...historyRequest([]), BASE_ENV);
    expect(response.status).toBe(429);
    expect(await response.json()).toEqual({ error: "rate-limited", message: "too many requests for this token" });
    expect(memory.syncs).toHaveLength(1);
    expect((await app.request(resolveUrl("https://www.example.com/?other"), {}, BASE_ENV)).status).toBe(502);
    expect(keys.slice(-1)).toEqual(["personal"]);
  });

  it("does not ask the limiter for a wrong token, the shared token, or a wrong method", async () => {
    const keys: string[] = [];
    const { app } = historyApp({
      limit: async (_, key) => {
        keys.push(key);
        return true;
      },
    });
    await app.request(...historyRequest([], "wrong"), SHARED_ENV);
    await app.request(...historyRequest([], SHARED_TOKEN), SHARED_ENV);
    await app.request(historyUrl(), {}, SHARED_ENV);
    await app.request(historyUrl(), { method: "OPTIONS" }, SHARED_ENV);
    expect(keys).toEqual([]);
  });

  it("answers 502 when the store fails, and names only the error", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const { app } = appWith([], {
        history: () => ({
          sync: async () => {
            throw new Error(`store down for ${TOKEN}`);
          },
        }),
      });
      const response = await app.request(...historyRequest([ENTRY]), BASE_ENV);
      expect(response.status).toBe(502);
      expect(await response.json()).toEqual({ error: "upstream", message: "unexpected failure" });
      expect(spy.mock.calls).toEqual([["unexpected Error"]]);
    } finally {
      spy.mockRestore();
    }
  });
});
