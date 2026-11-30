// The result cache, on its own and through the app with the clock from deps.

import { describe, expect, it } from "vitest";
import { ResultCache } from "../src/cache";
import { BASE_ENV, appWith, resolveUrl, type UpstreamEntry } from "./helpers";

const limits = { ttlS: 60, maxEntries: 3 };

describe("ResultCache", () => {
  it("returns a hit until the TTL runs out", () => {
    let now = 1000;
    const cache = new ResultCache<string>(() => now);
    cache.set("a", "A", limits);
    now += 59_999;
    expect(cache.get("a", limits)).toBe("A");
    now += 1;
    expect(cache.get("a", limits)).toBeUndefined();
    expect(cache.size).toBe(0);
  });

  it("evicts the oldest entry first", () => {
    const cache = new ResultCache<string>(() => 0);
    for (const key of ["a", "b", "c", "d"]) cache.set(key, key.toUpperCase(), limits);
    expect(cache.get("a", limits)).toBeUndefined();
    expect(["b", "c", "d"].map((key) => cache.get(key, limits))).toEqual(["B", "C", "D"]);
  });

  it("makes a re-set key the newest", () => {
    const cache = new ResultCache<string>(() => 0);
    for (const key of ["a", "b", "c"]) cache.set(key, key, limits);
    cache.set("a", "again", limits);
    cache.set("d", "d", limits);
    expect(cache.get("a", limits)).toBe("again");
    expect(cache.get("b", limits)).toBeUndefined();
  });

  it("does nothing with a TTL or size of 0", () => {
    const cache = new ResultCache<string>(() => 0);
    cache.set("a", "A", { ttlS: 0, maxEntries: 10 });
    cache.set("b", "B", { ttlS: 60, maxEntries: 0 });
    expect(cache.size).toBe(0);
  });
});

describe("caching through the app", () => {
  const entries: UpstreamEntry[] = [
    { url: "https://bit.ly/a", status: 301, headers: { location: "https://www.example.com/a" } },
    { url: "https://www.example.com/a", status: 200, headers: { "content-type": "text/html" }, body: "<title>A</title>" },
    { url: "https://bit.ly/down", status: 503 },
  ];

  it("answers a repeated request from the cache", async () => {
    let now = 0;
    const { app, upstream, lines } = appWith(entries, { now: () => now });
    const first = await app.request(resolveUrl("https://bit.ly/a"), {}, BASE_ENV);
    now += 1000;
    const second = await app.request(resolveUrl("https://bit.ly/a"), {}, BASE_ENV);
    expect(await second.json()).toEqual(await first.json());
    expect(upstream.calls).toHaveLength(2);
    expect(lines[1]).toBe("GET 200 bit.ly 2 hops 0 ms cache");
  });

  it("fetches again after the TTL", async () => {
    let now = 0;
    const { app, upstream } = appWith(entries, { now: () => now });
    const env = { ...BASE_ENV, RESOLVER_CACHE_TTL_S: "10" };
    await app.request(resolveUrl("https://bit.ly/a"), {}, env);
    now += 10_000;
    await app.request(resolveUrl("https://bit.ly/a"), {}, env);
    expect(upstream.calls).toHaveLength(4);
  });

  it("keys by the exact request URL", async () => {
    const { app, upstream } = appWith(entries);
    await app.request(resolveUrl("https://bit.ly/a"), {}, BASE_ENV);
    await app.request(`${resolveUrl("https://bit.ly/a")}&x=1`, {}, BASE_ENV);
    expect(upstream.calls).toHaveLength(4);
  });

  it("evicts the oldest answer at RESOLVER_CACHE_MAX_ENTRIES", async () => {
    const pages = ["one", "two"].map((name) => ({
      url: `https://www.example.com/${name}`,
      status: 200,
      headers: { "content-type": "text/html" },
      body: `<title>${name}</title>`,
    }));
    const { app, upstream } = appWith(pages);
    const env = { ...BASE_ENV, RESOLVER_CACHE_MAX_ENTRIES: "1" };
    await app.request(resolveUrl("https://www.example.com/one"), {}, env);
    await app.request(resolveUrl("https://www.example.com/two"), {}, env);
    await app.request(resolveUrl("https://www.example.com/two"), {}, env);
    expect(upstream.calls).toHaveLength(2);
    await app.request(resolveUrl("https://www.example.com/one"), {}, env);
    expect(upstream.calls).toHaveLength(3);
  });

  it("does not cache with RESOLVER_CACHE_TTL_S=0", async () => {
    const { app, upstream } = appWith(entries);
    const env = { ...BASE_ENV, RESOLVER_CACHE_TTL_S: "0" };
    await app.request(resolveUrl("https://bit.ly/a"), {}, env);
    await app.request(resolveUrl("https://bit.ly/a"), {}, env);
    expect(upstream.calls).toHaveLength(4);
  });

  it("does not cache an error answer", async () => {
    const { app, upstream } = appWith(entries);
    expect((await app.request(resolveUrl("https://bit.ly/down"), {}, BASE_ENV)).status).toBe(502);
    expect((await app.request(resolveUrl("https://bit.ly/down"), {}, BASE_ENV)).status).toBe(502);
    expect(upstream.calls).toHaveLength(2);
  });
});
