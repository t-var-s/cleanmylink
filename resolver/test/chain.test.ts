// The hop loop on its own: Location handling, the hop limit, timeouts, body
// cancellation, and the answer rules for listed and unlisted hosts.

import { describe, expect, it } from "vitest";
import { readCapped, resolveLink, type ChainOptions, type Fetch } from "../src/chain";
import { DEFAULT_USER_AGENT } from "../src/config";
import { ResolverError } from "../src/errors";
import { fakeUpstream, tick, type UpstreamEntry } from "./helpers";

const HTML = { "content-type": "text/html; charset=utf-8" };
const page = (url: string, title = "Page") => ({
  url,
  status: 200,
  headers: HTML,
  body: `<!doctype html><html><head><title>${title}</title></head><body></body></html>`,
});
const redirect = (url: string, location: string, status = 301): UpstreamEntry => ({
  url,
  status,
  headers: { location },
  body: "moved",
});

function options(fetch: Fetch, overrides: Partial<ChainOptions> = {}): ChainOptions {
  return {
    fetch,
    maxHops: 5,
    hopTimeoutMs: 200,
    totalTimeoutMs: 1000,
    maxBodyBytes: 65536,
    userAgent: DEFAULT_USER_AGENT,
    ...overrides,
  };
}

async function run(entries: UpstreamEntry[], raw: string, listed: boolean, overrides: Partial<ChainOptions> = {}) {
  const upstream = fakeUpstream(entries);
  try {
    return { body: await resolveLink(raw, new URL(raw), listed, options(upstream.fetch, overrides)), upstream };
  } finally {
    await tick();
    expect(upstream.unsettled()).toEqual([]);
  }
}

async function failure(entries: UpstreamEntry[], raw: string, listed: boolean, overrides: Partial<ChainOptions> = {}) {
  const error = await run(entries, raw, listed, overrides).then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(ResolverError);
  const resolverError = error as ResolverError;
  return { status: resolverError.status, ...resolverError.body(), hops: resolverError.hops };
}

describe("redirects", () => {
  it("resolves a relative Location against the current URL", async () => {
    const { body } = await run(
      [redirect("https://bit.ly/a", "/b?x=1"), redirect("https://bit.ly/b?x=1", "../c"), page("https://bit.ly/c")],
      "https://bit.ly/a",
      true,
    );
    expect(body).toEqual({
      version: 1,
      url: "https://bit.ly/c",
      expanded: true,
      hops: ["https://bit.ly/a", "https://bit.ly/b?x=1", "https://bit.ly/c"],
      meta: { title: "Page" },
    });
  });

  it("follows every redirect status", async () => {
    for (const status of [301, 302, 303, 307, 308]) {
      const { body } = await run(
        [redirect("https://bit.ly/a", "https://www.example.com/", status), page("https://www.example.com/")],
        "https://bit.ly/a",
        true,
      );
      expect(body.url, String(status)).toBe("https://www.example.com/");
    }
  });

  it("answers 502 for a 3xx without Location before any expansion", async () => {
    const error = await failure([{ url: "https://bit.ly/a", status: 302, body: "" }], "https://bit.ly/a", true);
    expect(error).toMatchObject({ status: 502, error: "upstream", message: "target answered 302 without a Location", hops: 1 });
  });

  it("keeps the expansion when a 3xx without Location comes after it", async () => {
    const { body } = await run(
      [redirect("https://bit.ly/a", "https://www.example.com/x"), { url: "https://www.example.com/x", status: 302, body: "" }],
      "https://bit.ly/a",
      true,
    );
    expect(body).toEqual({
      version: 1,
      url: "https://www.example.com/x",
      expanded: true,
      hops: ["https://bit.ly/a", "https://www.example.com/x"],
    });
  });

  it("answers 502 for an unlisted host that ends on an error status", async () => {
    const error = await failure(
      [redirect("https://www.example.com/a", "https://www.example.com/b"), { url: "https://www.example.com/b", status: 404, body: "" }],
      "https://www.example.com/a",
      false,
    );
    expect(error).toMatchObject({ status: 502, message: "target answered 404", hops: 2 });
  });

  it("echoes the request for an unlisted host but follows it for meta", async () => {
    const { body } = await run(
      [redirect("http://www.example.com/a", "https://www.example.com/a"), page("https://www.example.com/a", "Final")],
      "http://www.example.com/a",
      false,
    );
    expect(body).toEqual({
      version: 1,
      url: "http://www.example.com/a",
      expanded: false,
      hops: ["http://www.example.com/a", "https://www.example.com/a"],
      meta: { title: "Final" },
    });
  });

  it("is not expanded when the chain comes back to the request", async () => {
    // A cookie bounce: the first visit redirects away, the second serves the page.
    let visits = 0;
    const bounce: Fetch = async (input) => {
      if (input === "https://bit.ly/a") {
        visits++;
        return visits === 1
          ? new Response(null, { status: 302, headers: { location: "https://bit.ly/cookie" } })
          : new Response("<title>Back</title>", { status: 200, headers: HTML });
      }
      return new Response(null, { status: 302, headers: { location: "https://bit.ly/a" } });
    };
    const body = await resolveLink("https://bit.ly/a", new URL("https://bit.ly/a"), true, options(bounce));
    expect(body).toEqual({
      version: 1,
      url: "https://bit.ly/a",
      expanded: false,
      hops: ["https://bit.ly/a", "https://bit.ly/cookie", "https://bit.ly/a"],
      meta: { title: "Back" },
    });
  });

  it("refuses Location values that do not parse", async () => {
    const error = await failure([redirect("https://bit.ly/a", "http://[bad")], "https://bit.ly/a", true);
    expect(error).toMatchObject({ status: 502, message: "redirect to an unparseable Location" });
  });

  it("stops at the hop limit", async () => {
    const entries = [0, 1, 2].map((n) => redirect(`https://bit.ly/${n}`, `https://bit.ly/${n + 1}`));
    const error = await failure([...entries, page("https://bit.ly/3")], "https://bit.ly/0", true, { maxHops: 3 });
    expect(error).toMatchObject({ status: 502, message: "redirect chain exceeded 3 hops", hops: 4 });
    const { body } = await run([...entries, page("https://bit.ly/3")], "https://bit.ly/0", true, { maxHops: 4 });
    expect(body.url).toBe("https://bit.ly/3");
  });

  it("sends the request headers the contract names", async () => {
    const { upstream } = await run([page("https://www.example.com/")], "https://www.example.com/", false);
    const init = upstream.calls[0]!.init;
    expect(init.redirect).toBe("manual");
    expect(init.method).toBe("GET");
    expect(init.headers).toEqual({
      "User-Agent": DEFAULT_USER_AGENT,
      Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
      "Accept-Language": "en",
    });
  });

  it("answers 502 when the fetch itself fails", async () => {
    const error = await failure(
      [redirect("https://bit.ly/a", "https://unreachable.example/"), { url: "https://unreachable.example/", status: 0, fail: true }],
      "https://bit.ly/a",
      true,
    );
    expect(error).toMatchObject({ status: 502, error: "upstream", hops: 2 });
    expect(error.message).toMatch(/^hop 2 fetch failed/);
  });
});

describe("meta refresh in the chain", () => {
  it("treats a refresh to the same URL as the final page", async () => {
    const { body } = await run(
      [{ ...page("https://www.example.com/live"), body: '<meta http-equiv="refresh" content="60;url=/live"><title>Live</title>' }],
      "https://www.example.com/live",
      false,
    );
    expect(body.hops).toEqual(["https://www.example.com/live"]);
    expect(body.meta).toEqual({ title: "Live" });
  });

  it("does not follow a refresh beyond the body cap", async () => {
    const padding = `<!--${"x".repeat(5000)}-->`;
    const { body } = await run(
      [{ ...page("https://t.co/a"), body: `<head>${padding}<meta http-equiv="refresh" content="0;url=https://example.org/"></head>` }],
      "https://t.co/a",
      true,
      { maxBodyBytes: 4096 },
    );
    expect(body).toMatchObject({ url: "https://t.co/a", expanded: false, hops: ["https://t.co/a"] });
  });

  it("follows a refresh to a non-HTML destination and reports no meta", async () => {
    const { body } = await run(
      [
        { ...page("https://t.co/a"), body: '<meta http-equiv="refresh" content="0;url=https://example.org/file.pdf">' },
        { url: "https://example.org/file.pdf", status: 200, headers: { "content-type": "application/pdf" }, body: "%PDF" },
      ],
      "https://t.co/a",
      true,
    );
    expect(body).toEqual({
      version: 1,
      url: "https://example.org/file.pdf",
      expanded: true,
      hops: ["https://t.co/a", "https://example.org/file.pdf"],
    });
  });
});

describe("timeouts", () => {
  it("answers 504 for a timeout on the second hop", async () => {
    const error = await failure(
      [redirect("https://bit.ly/a", "https://www.example.com/slow"), { ...page("https://www.example.com/slow"), delayMs: 5000 }],
      "https://bit.ly/a",
      true,
      { hopTimeoutMs: 20 },
    );
    expect(error).toMatchObject({ status: 504, error: "timeout", message: "hop 2 exceeded 20 ms", hops: 2 });
  });

  it("answers 504 when the chain budget runs out across hops", async () => {
    const entries = [0, 1, 2, 3].map((n) => ({ ...redirect(`https://bit.ly/${n}`, `https://bit.ly/${n + 1}`), delayMs: 15 }));
    const error = await failure([...entries, page("https://bit.ly/4")], "https://bit.ly/0", true, {
      hopTimeoutMs: 1000,
      totalTimeoutMs: 40,
    });
    expect(error).toMatchObject({ status: 504, message: "chain exceeded 40 ms" });
  });

  it("answers 504 when a body read stalls past the hop timeout", async () => {
    let cancelled = false;
    const stalled: Fetch = async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("<head><title>Partial"));
          },
          cancel() {
            cancelled = true;
          },
        }),
        { status: 200, headers: HTML },
      );
    const error = await resolveLink("https://www.example.com/", new URL("https://www.example.com/"), false, {
      ...options(stalled),
      hopTimeoutMs: 20,
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ResolverError);
    expect((error as ResolverError).body()).toEqual({ error: "timeout", message: "hop 1 exceeded 20 ms" });
    await tick();
    expect(cancelled).toBe(true);
  });
});

describe("bodies", () => {
  it("cancels every body it does not read and stops reading at the cap", async () => {
    const big = `<head><title>Big</title></head>${"x".repeat(100_000)}`;
    const { body, upstream } = await run(
      [
        redirect("https://bit.ly/a", "https://www.example.com/big"),
        { ...page("https://www.example.com/big"), body: big },
      ],
      "https://bit.ly/a",
      true,
      { maxBodyBytes: 8192 },
    );
    expect(body.meta).toEqual({ title: "Big" });
    expect(upstream.calls).toHaveLength(2);
  });

  it("reads at most the cap", async () => {
    const stream = new Response("a".repeat(10_000)).body!;
    const bytes = await readCapped(stream, 4096, new AbortController().signal);
    expect(bytes.byteLength).toBe(4096);
  });

  it("reads a short body whole", async () => {
    const bytes = await readCapped(new Response("short").body!, 4096, new AbortController().signal);
    expect(new TextDecoder().decode(bytes)).toBe("short");
  });

  it("treats a page without Content-Type as HTML", async () => {
    const { body } = await run(
      [{ url: "https://www.example.com/", status: 200, body: "<title>Untyped</title>" }],
      "https://www.example.com/",
      false,
    );
    expect(body.meta).toEqual({ title: "Untyped" });
  });
});
