// Plays every fixture in the repository's contract/ through the app with a
// fake upstream built from the fixture's `upstream` array, and every fixture
// in contract/history/ with an in-memory store holding the fixture's `stored`
// list. The app's own test/resolver.test.js and test/sync.test.js play the
// same files through the client.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Deps } from "../src/app";
import type { HistoryEntry } from "../src/history";
import {
  ORIGIN,
  SHARED_TOKEN,
  TOKEN,
  appWith,
  historyUrl,
  memoryStore,
  resolveUrl,
  tick,
  type UpstreamEntry,
} from "./helpers";

interface Fixture {
  name: string;
  request: { url: string | null; token?: string; method?: string };
  upstream: UpstreamEntry[];
  response: { status: number; body: Record<string, unknown> };
}

const contractDir = join(import.meta.dirname, "..", "..", "contract");
const fixtures: Fixture[] = readdirSync(contractDir)
  .filter((file) => file.endsWith(".json"))
  .sort()
  .map((file) => JSON.parse(readFileSync(join(contractDir, file), "utf8")) as Fixture);

// Fixtures the resolver should answer but does not yet. This list only
// shrinks; the resolver is complete when it is empty. A pending fixture that
// starts passing fails the run, so it cannot linger here.
const PENDING: string[] = [];

// Fixtures for optional features this resolver does not implement.
const NOT_IMPLEMENTED: Record<string, string> = {};

// Fixtures played with extra deps. Every other fixture gets no limiter.
const DEPS: Record<string, Omit<Deps, "fetch">> = {
  "error-rate-limited": { limit: async () => false },
};

// A hop timeout of a few milliseconds, so error-timeout takes no real time.
const HOP_TIMEOUT_MS = 25;
const ENV = { RESOLVER_TOKEN: TOKEN, RESOLVER_HOP_TIMEOUT_MS: String(HOP_TIMEOUT_MS) };

// The fixture's messages assume the suggested 3000 ms per hop.
function expectedBody(fixture: Fixture): Record<string, unknown> {
  const body = fixture.response.body;
  if (body.error === "timeout" && typeof body.message === "string") {
    return { ...body, message: body.message.replace("3000 ms", `${HOP_TIMEOUT_MS} ms`) };
  }
  return body;
}

describe("contract fixtures", () => {
  it("has fixtures to play", () => {
    expect(fixtures.length).toBeGreaterThan(10);
    for (const name of [...PENDING, ...Object.keys(NOT_IMPLEMENTED), ...Object.keys(DEPS)]) {
      expect(fixtures.map((fixture) => fixture.name)).toContain(name);
    }
  });

  for (const fixture of fixtures) {
    const reason = NOT_IMPLEMENTED[fixture.name];
    if (reason !== undefined) {
      process.stderr.write(`contract: skipping ${fixture.name}: ${reason}\n`);
      it.skip(`${fixture.name} (skipped: ${reason})`, () => {});
      continue;
    }

    const test = PENDING.includes(fixture.name) ? it.fails : it;
    test(fixture.name, async () => {
      const { app, upstream } = appWith(fixture.upstream, DEPS[fixture.name]);
      const method = fixture.request.method ?? "GET";
      const response = await app.request(
        resolveUrl(fixture.request.url, fixture.request.token ?? TOKEN),
        { method, headers: { Origin: ORIGIN } },
        ENV,
      );

      expect(response.status).toBe(fixture.response.status);
      expect(await response.json()).toEqual(expectedBody(fixture));
      expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
      expect(response.headers.get("access-control-allow-origin")).toBe(ORIGIN);
      expect(response.headers.get("cache-control")).toBe("no-store");

      for (const call of upstream.calls) {
        expect(fixture.upstream.map((entry) => entry.url)).toContain(call.url);
        expect(call.init.redirect).toBe("manual");
      }
      await tick();
      expect(upstream.unsettled()).toEqual([]);
    });
  }
});

interface HistoryFixture {
  name: string;
  now: number;
  token: "personal" | "shared";
  stored: HistoryEntry[];
  request: { method: string; history: boolean; body?: unknown };
  response: { status: number; body: Record<string, unknown> };
}

const historyDir = join(contractDir, "history");
const historyFixtures = readdirSync(historyDir)
  .filter((file) => file.endsWith(".json"))
  .sort()
  .map((file) => ({ file, ...(JSON.parse(readFileSync(join(historyDir, file), "utf8")) as HistoryFixture) }));

describe("history fixtures", () => {
  it("has fixtures to play, each named after its file", () => {
    expect(historyFixtures.length).toBeGreaterThanOrEqual(12);
    for (const fixture of historyFixtures) expect(fixture.file).toBe(`${fixture.name}.json`);
  });

  for (const fixture of historyFixtures) {
    it(fixture.name, async () => {
      const memory = memoryStore(fixture.stored);
      const { app, upstream } = appWith([], { now: () => fixture.now, history: () => memory.store });
      const token = fixture.token === "shared" ? SHARED_TOKEN : TOKEN;
      const { method, body } = fixture.request;
      const init: RequestInit = { method, headers: { Origin: ORIGIN } };
      // A string body is sent as it is; any other is sent as JSON.
      if (body !== undefined) init.body = typeof body === "string" ? body : JSON.stringify(body);

      const response = await app.request(
        fixture.request.history ? historyUrl(token) : resolveUrl(null, token),
        init,
        { ...ENV, RESOLVER_SHARED_TOKEN: SHARED_TOKEN },
      );

      expect(response.status).toBe(fixture.response.status);
      expect(await response.json()).toEqual(fixture.response.body);
      expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
      expect(response.headers.get("access-control-allow-origin")).toBe(ORIGIN);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(upstream.calls).toEqual([]);

      // What the store holds afterwards is what a 200 answered, and what it
      // held before for everything else.
      const expected = fixture.request.history && fixture.response.status === 200
        ? fixture.response.body.entries
        : fixture.stored;
      expect(memory.entries()).toEqual(expected);
    });
  }

  it("writes nothing for a push of what is already saved", async () => {
    const fixture = historyFixtures.find((candidate) => candidate.name === "history-identical")!;
    const memory = memoryStore(fixture.stored);
    const { app } = appWith([], { now: () => fixture.now, history: () => memory.store });
    await app.request(historyUrl(), { method: "POST", body: JSON.stringify(fixture.request.body) }, ENV);
    expect(memory.syncs).toHaveLength(1);
    expect(memory.syncs[0]!.result.upserts).toEqual([]);
    expect(memory.syncs[0]!.result.deletes).toEqual([]);
  });
});
