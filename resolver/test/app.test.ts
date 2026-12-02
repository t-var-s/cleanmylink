// The contract skeleton through app.request: configuration, method, token,
// headers on every status, the manifest, url validation, and the rate limit.

import { describe, expect, it, vi } from "vitest";
import { MAX_URL_BYTES, tokensMatch, type Deps } from "../src/app";
import { DEFAULT_HOSTS, type ResolverEnv } from "../src/config";
import { BASE_ENV, ORIGIN, TOKEN, appWith, resolveUrl } from "./helpers";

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
    expect(response.headers.get("access-control-allow-methods")).toBe("GET");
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
