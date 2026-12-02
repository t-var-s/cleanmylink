// Plays every fixture in the repository's contract/ through the app with a
// fake upstream built from the fixture's `upstream` array. The app's own
// test/resolver.test.js plays the same files through the client.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Deps } from "../src/app";
import { ORIGIN, TOKEN, appWith, resolveUrl, tick, type UpstreamEntry } from "./helpers";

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
