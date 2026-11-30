// YouTube titles come from YouTube's oEmbed endpoint, since the page puts them
// far past the body cap.

import { describe, expect, it } from "vitest";
import { resolveLink, type ChainOptions } from "../src/chain";
import { DEFAULT_USER_AGENT } from "../src/config";
import { ResolverError } from "../src/errors";
import { oembedMeta, oembedUrl, youtubeTarget } from "../src/youtube";
import { BASE_ENV, appWith, fakeUpstream, resolveUrl, tick, type UpstreamEntry } from "./helpers";

const ID = "k5q-VgV91Lg";
const WATCH = `https://www.youtube.com/watch?v=${ID}`;
const OEMBED = `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(WATCH)}`;
const JSON_TYPE = { "content-type": "application/json" };
const ANSWER = {
  title: "I've made a mistake...",
  author_name: "A channel",
  type: "video",
  provider_name: "YouTube",
  provider_url: "https://www.youtube.com/",
};
const META = { title: "I've made a mistake...", siteName: "YouTube", canonical: WATCH };

const youtuBe: UpstreamEntry = {
  url: `https://youtu.be/${ID}`,
  status: 303,
  headers: { location: `${WATCH}&feature=youtu.be` },
};
const oembed = (body: unknown = ANSWER, status = 200, extra: Partial<UpstreamEntry> = {}): UpstreamEntry => ({
  url: OEMBED,
  status,
  headers: JSON_TYPE,
  body: typeof body === "string" ? body : JSON.stringify(body),
  ...extra,
});

function options(fetch: ChainOptions["fetch"]): ChainOptions {
  return {
    fetch,
    maxHops: 5,
    hopTimeoutMs: 50,
    totalTimeoutMs: 1000,
    maxBodyBytes: 65536,
    userAgent: DEFAULT_USER_AGENT,
  };
}

async function run(entries: UpstreamEntry[], raw: string, listed = false) {
  const upstream = fakeUpstream(entries);
  try {
    const body = await resolveLink(raw, new URL(raw), listed, options(upstream.fetch)).catch((error: unknown) => error);
    return { body, calls: upstream.calls.map((call) => call.url), upstream };
  } finally {
    await tick();
    expect(upstream.unsettled()).toEqual([]);
  }
}

describe("youtubeTarget", () => {
  it.each([
    [`https://www.youtube.com/watch?v=${ID}`, WATCH],
    [`https://youtube.com/watch?v=${ID}&t=42`, WATCH],
    [`https://m.youtube.com/watch?v=${ID}`, WATCH],
    [`https://music.youtube.com/watch?v=${ID}&list=RDAMVM${ID}`, WATCH],
    [`https://www.youtube.com/watch?list=PL123abc&v=${ID}`, WATCH],
    [`https://www.youtube.com/shorts/${ID}`, WATCH],
    [`https://www.youtube.com/shorts/${ID}/`, WATCH],
    [`https://www.youtube.com/live/${ID}?feature=share`, WATCH],
    [`https://www.youtube.com/embed/${ID}`, WATCH],
    [`https://www.youtube-nocookie.com/embed/${ID}`, WATCH],
    [`http://www.youtube.com/v/${ID}`, WATCH],
    ["https://www.youtube.com/playlist?list=PLFgquLnL59alCl_2TQvOiD5Vgm1hCaGSI", "https://www.youtube.com/playlist?list=PLFgquLnL59alCl_2TQvOiD5Vgm1hCaGSI"],
  ])("reads %s as %s", (url, target) => {
    expect(youtubeTarget(new URL(url))?.href).toBe(target);
  });

  it.each([
    `https://youtu.be/${ID}`,
    "https://www.youtube.com/@YouTube",
    "https://www.youtube.com/channel/UC-9-kyTW8ZkZNDHQJ6FgpwQ",
    "https://www.youtube.com/",
    "https://www.youtube.com/watch",
    "https://www.youtube.com/watch?v=short",
    "https://www.youtube.com/watch?v=k5q-VgV91Lg%22",
    `https://www.youtube.com/shorts/${ID}/extra`,
    "https://www.youtube.com/playlist",
    "https://www.youtube.com/playlist?list=a%20b",
    `https://www.notyoutube.com/watch?v=${ID}`,
    `https://youtube.com.example.net/watch?v=${ID}`,
  ])("leaves %s to the page fetch", (url) => {
    expect(youtubeTarget(new URL(url))).toBeNull();
  });
});

describe("oEmbed", () => {
  it("asks for the canonical address, percent-encoded", () => {
    expect(oembedUrl(new URL(WATCH))).toBe(OEMBED);
  });

  it("cleans the title and falls back to YouTube for the site name", () => {
    expect(oembedMeta({ title: "  Two\n\nlines\u0007 " }, new URL(WATCH))).toEqual({
      title: "Two lines",
      siteName: "YouTube",
      canonical: WATCH,
    });
  });

  it.each([null, "text", [], {}, { title: 3 }, { title: "  " }])("finds no meta in %j", (answer) => {
    expect(oembedMeta(answer, new URL(WATCH))).toBeNull();
  });
});

describe("YouTube in the chain", () => {
  it("follows youtu.be to the video and asks oEmbed instead of fetching the page", async () => {
    const { body, calls, upstream } = await run([youtuBe, oembed()], `https://youtu.be/${ID}`);
    expect(body).toEqual({
      version: 1,
      url: `https://youtu.be/${ID}`,
      expanded: false,
      hops: [`https://youtu.be/${ID}`, `${WATCH}&feature=youtu.be`],
      meta: META,
    });
    expect(calls).toEqual([`https://youtu.be/${ID}`, OEMBED]);
    const headers = new Headers(upstream.calls[1]!.init.headers);
    expect(headers.get("accept")).toBe("application/json");
    expect(headers.get("user-agent")).toBe(DEFAULT_USER_AGENT);
  });

  it("answers a Short with the video's meta", async () => {
    const { body, calls } = await run([oembed()], `https://www.youtube.com/shorts/${ID}`);
    expect(body).toMatchObject({ expanded: false, hops: [`https://www.youtube.com/shorts/${ID}`], meta: META });
    expect(calls).toEqual([OEMBED]);
  });

  it("keeps a listed expansion to a video and adds its meta", async () => {
    const short: UpstreamEntry = { url: "https://bit.ly/abc", status: 301, headers: { location: `https://youtu.be/${ID}` } };
    const { body } = await run([short, youtuBe, oembed()], "https://bit.ly/abc", true);
    expect(body).toMatchObject({ url: `${WATCH}&feature=youtu.be`, expanded: true, meta: META });
  });

  it("keeps a listed expansion without meta when oEmbed refuses", async () => {
    const short: UpstreamEntry = { url: "https://bit.ly/abc", status: 301, headers: { location: WATCH } };
    const { body } = await run([short, oembed("Unauthorized", 401)], "https://bit.ly/abc", true);
    expect(body).toEqual({ version: 1, url: WATCH, expanded: true, hops: ["https://bit.ly/abc", WATCH] });
  });

  it.each([
    ["a refusal", oembed("Unauthorized", 401), "YouTube oEmbed answered 401"],
    ["a page that is not JSON", oembed("<html>"), "YouTube oEmbed answered something that is not JSON"],
    ["an answer without a title", oembed({ type: "video" }), "YouTube oEmbed answered without a title"],
    ["a failed fetch", oembed(ANSWER, 200, { fail: true }), "YouTube oEmbed fetch failed: fetch failed"],
  ])("answers 502 for %s on an unlisted link", async (_, entry, message) => {
    const { body } = await run([youtuBe, entry], `https://youtu.be/${ID}`);
    expect(body).toBeInstanceOf(ResolverError);
    expect((body as ResolverError).status).toBe(502);
    expect((body as ResolverError).body()).toMatchObject({ error: "upstream", message });
    expect((body as ResolverError).hops).toBe(2);
  });

  it("answers 504 when oEmbed takes longer than the hop timeout", async () => {
    const { body } = await run([youtuBe, oembed(ANSWER, 200, { delayMs: 500 })], `https://youtu.be/${ID}`);
    expect(body).toBeInstanceOf(ResolverError);
    expect((body as ResolverError).body()).toMatchObject({ error: "timeout", message: "hop 2 exceeded 50 ms" });
  });

  it("fetches a channel page like any other page", async () => {
    const channel: UpstreamEntry = {
      url: "https://www.youtube.com/@YouTube",
      status: 200,
      headers: { "content-type": "text/html" },
      body: "<title>YouTube - YouTube</title>",
    };
    const { body, calls } = await run([channel], "https://www.youtube.com/@YouTube");
    expect(body).toMatchObject({ meta: { title: "YouTube - YouTube" } });
    expect(calls).toEqual(["https://www.youtube.com/@YouTube"]);
  });
});

describe("YouTube through the app", () => {
  it("answers a youtu.be link with its title and logs two hops", async () => {
    const { app, lines } = appWith([youtuBe, oembed()], { now: () => 0 });
    const response = await app.request(resolveUrl(`https://youtu.be/${ID}`), {}, BASE_ENV);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ url: `https://youtu.be/${ID}`, expanded: false, meta: META });
    expect(lines).toEqual(["GET 200 youtu.be 2 hops 0 ms"]);
  });
});
