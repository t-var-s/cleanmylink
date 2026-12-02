// One log line per request: method, status, hostname of `url`, hop count, and
// elapsed time. Never the query string, so never the token or the link.

import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import {
  BASE_ENV,
  SHARED_ENV,
  SHARED_TOKEN,
  TOKEN,
  appWith,
  fakeUpstream,
  historyRequest,
  historyUrl,
  memoryStore,
  resolveUrl,
  type UpstreamEntry,
} from "./helpers";

const LINK = "https://bit.ly/secret-path?private=yes";
const entries: UpstreamEntry[] = [
  { url: LINK, status: 301, headers: { location: "https://www.example.com/landing?who=me" } },
  { url: "https://www.example.com/landing?who=me", status: 200, headers: { "content-type": "text/html" }, body: "<title>t</title>" },
];

describe("log line", () => {
  it("holds the method, status, hostname, hops, and elapsed time", async () => {
    let now = 0;
    const upstream = fakeUpstream(entries);
    const lines: string[] = [];
    const app = createApp({
      fetch: async (input, init) => {
        now += 120;
        return upstream.fetch(input, init);
      },
      now: () => now,
      log: (line) => lines.push(line),
    });
    await app.request(resolveUrl(LINK), {}, BASE_ENV);
    expect(lines).toEqual(["GET 200 bit.ly 2 hops 240 ms"]);
  });

  it("never holds the token, the path, or the query", async () => {
    const { app, lines } = appWith(entries, { now: () => 0 });
    await app.request(resolveUrl(LINK), {}, BASE_ENV);
    await app.request(resolveUrl(LINK, "wrong-token"), {}, BASE_ENV);
    await app.request(resolveUrl("http://192.168.0.1/private-path"), { method: "HEAD" }, BASE_ENV);
    await app.request(resolveUrl("not a url"), {}, BASE_ENV);
    await app.request(resolveUrl(null), {}, BASE_ENV);
    expect(lines).toEqual([
      "GET 200 bit.ly 2 hops 0 ms",
      "GET 401 bit.ly 0 hops 0 ms",
      "HEAD 403 192.168.0.1 1 hops 0 ms",
      "GET 400 - 0 hops 0 ms",
      "GET 200 - 0 hops 0 ms",
    ]);
    for (const line of lines) {
      for (const secret of [TOKEN, "wrong-token", "secret-path", "private", "landing", "who=me", "?", "&"]) {
        expect(line).not.toContain(secret);
      }
    }
  });

  it("logs a refused request as 429 with no hops", async () => {
    const { app, lines } = appWith(entries, { now: () => 0, limit: async () => false });
    await app.request(resolveUrl(LINK), {}, BASE_ENV);
    expect(lines).toEqual(["GET 429 bit.ly 0 hops 0 ms"]);
  });

  it("writes only `limiter error` for a failing limiter, and the ordinary line", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const limit = () => {
        throw new Error(`limiter down for ${TOKEN} and ${LINK}`);
      };
      const { app, lines } = appWith(entries, { now: () => 0, limit });
      await app.request(resolveUrl(LINK), {}, BASE_ENV);
      expect(spy.mock.calls).toEqual([["limiter error"]]);
      expect(lines).toEqual(["GET 200 bit.ly 2 hops 0 ms"]);
    } finally {
      spy.mockRestore();
    }
  });

  it("ends the line with shared for the shared token, after cache", async () => {
    const { app, lines } = appWith(entries, { now: () => 0 });
    await app.request(resolveUrl(LINK, SHARED_TOKEN), {}, SHARED_ENV);
    await app.request(resolveUrl(LINK, SHARED_TOKEN), {}, SHARED_ENV);
    await app.request(resolveUrl(null, SHARED_TOKEN), {}, SHARED_ENV);
    await app.request(resolveUrl(LINK), {}, SHARED_ENV);
    await app.request(resolveUrl(LINK, "wrong-token"), {}, SHARED_ENV);
    expect(lines).toEqual([
      "GET 200 bit.ly 2 hops 0 ms shared",
      "GET 200 bit.ly 2 hops 0 ms cache shared",
      "GET 200 - 0 hops 0 ms shared",
      "GET 200 bit.ly 2 hops 0 ms",
      "GET 401 bit.ly 0 hops 0 ms",
    ]);
    for (const line of lines) expect(line).not.toContain(SHARED_TOKEN);
  });

  it("marks a history request, and never holds a saved link", async () => {
    let now = 0;
    const memory = memoryStore();
    const lines: string[] = [];
    const app = createApp({
      now: () => now,
      log: (line) => lines.push(line),
      history: () => ({
        sync: async (incoming, at) => {
          now += 41;
          return memory.store.sync(incoming, at);
        },
      }),
    });
    await app.request(...historyRequest([{ url: LINK, timestamp: 0 }]), SHARED_ENV);
    await app.request(...historyRequest([], SHARED_TOKEN), SHARED_ENV);
    await app.request(historyUrl(), {}, SHARED_ENV);
    await app.request(...historyRequest([], "wrong-token"), SHARED_ENV);
    expect(lines).toEqual([
      "POST 200 - 0 hops 41 ms history",
      "POST 403 - 0 hops 0 ms history shared",
      "GET 405 - 0 hops 0 ms history",
      "POST 401 - 0 hops 0 ms history",
    ]);
    for (const line of lines) {
      for (const secret of [TOKEN, SHARED_TOKEN, "wrong-token", "bit.ly", "secret-path", "?", "&"]) {
        expect(line).not.toContain(secret);
      }
    }
  });

  it("writes to console.log by default", async () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const upstream = fakeUpstream(entries);
      await createApp({ fetch: upstream.fetch }).request(resolveUrl(LINK), {}, BASE_ENV);
      expect(spy).toHaveBeenCalledTimes(1);
      const line = String(spy.mock.calls[0]![0]);
      expect(line).toMatch(/^GET 200 bit\.ly 2 hops \d+ ms$/);
      expect(line).not.toContain(TOKEN);
    } finally {
      spy.mockRestore();
    }
  });
});
