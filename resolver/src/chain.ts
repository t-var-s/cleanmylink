// The hop loop: follows redirects, meta refreshes, and per-host extractors from
// the requested URL to the final page, then builds the resolve answer. A
// YouTube video or playlist ends the chain with a question to YouTube's oEmbed
// endpoint instead of a page fetch; see youtube.ts.

import { checkHop } from "./addresses";
import { ResolverError } from "./errors";
import { extractorFor } from "./extractors";
import { extractMeta, findRefresh, readPage, type Meta, type Page } from "./html";
import { oembedMeta, oembedUrl, youtubeTarget } from "./youtube";

export type Fetch = (input: string, init: RequestInit) => Promise<Response>;

export interface ChainOptions {
  fetch: Fetch;
  maxHops: number;
  hopTimeoutMs: number;
  totalTimeoutMs: number;
  maxBodyBytes: number;
  userAgent: string;
}

export interface ResolveBody {
  version: 1;
  url: string;
  expanded: boolean;
  hops: string[];
  meta?: Meta;
}

// How the chain ended: on a readable HTML page, on meta from an API such as
// YouTube's oEmbed, on a 2xx that is not HTML or could not be read, or on a
// status that is neither 2xx nor a 3xx with a Location, or a failed API call.
export type ChainEnd =
  | { kind: "page"; page: Page }
  | { kind: "meta"; meta: Meta }
  | { kind: "opaque" }
  | { kind: "status"; status: number; message: string };

export interface ChainResult {
  hops: string[];
  final: URL;
  end: ChainEnd;
}

const ACCEPT = "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8";

// `raw` is the `url` parameter as the client sent it, `request` its parsed
// form. `listed` decides whether the answer reports the final URL.
export async function resolveLink(
  raw: string,
  request: URL,
  listed: boolean,
  options: ChainOptions,
): Promise<ResolveBody> {
  const chain = await followChain(raw, request, options);
  const reached = chain.final.href !== request.href;
  const expanded = listed && reached;

  if (chain.end.kind === "status") {
    // An expansion that reached a different URL stands even when the final
    // page fails; it costs the meta, not the expansion.
    if (expanded) return { version: 1, url: chain.final.href, expanded, hops: chain.hops };
    const error = new ResolverError("upstream", chain.end.message);
    error.hops = chain.hops.length;
    throw error;
  }

  const body: ResolveBody = {
    version: 1,
    url: expanded ? chain.final.href : raw,
    expanded,
    hops: chain.hops,
  };
  if (chain.end.kind === "page") body.meta = extractMeta(chain.end.page, chain.final);
  if (chain.end.kind === "meta") body.meta = chain.end.meta;
  return body;
}

export async function followChain(raw: string, request: URL, options: ChainOptions): Promise<ChainResult> {
  const hops = [raw];
  try {
    return await hopLoop(hops, request, options);
  } catch (error) {
    if (error instanceof ResolverError) error.hops = hops.length;
    throw error;
  }
}

async function hopLoop(hops: string[], request: URL, options: ChainOptions): Promise<ChainResult> {
  const chainSignal = AbortSignal.timeout(options.totalTimeoutMs);
  let current = request;

  for (let hop = 1; ; hop++) {
    if (hop > options.maxHops) {
      throw new ResolverError("upstream", `redirect chain exceeded ${options.maxHops} hops`);
    }
    refuseUnsafe(current, hop);

    const hopSignal = AbortSignal.timeout(options.hopTimeoutMs);
    const signal = AbortSignal.any([hopSignal, chainSignal]);
    const timedOut = () => timeoutError(hop, hopSignal, chainSignal, options);

    const youtube = youtubeTarget(current);
    if (youtube !== null) return end(hops, current, await askYouTube(youtube, signal, timedOut, options));

    let response: Response;
    try {
      response = await options.fetch(current.href, {
        method: "GET",
        redirect: "manual",
        signal,
        headers: {
          "User-Agent": options.userAgent,
          Accept: ACCEPT,
          "Accept-Language": "en",
        },
      });
    } catch (error) {
      if (signal.aborted) throw timedOut();
      throw new ResolverError("upstream", `hop ${hop} fetch failed: ${describe(error)}`);
    }

    const { status } = response;
    let next: URL | null = null;

    if (status >= 300 && status < 400) {
      discard(response);
      const location = response.headers.get("location");
      if (location === null) {
        return end(hops, current, { kind: "status", status, message: `target answered ${status} without a Location` });
      }
      next = redirectTarget(location, current);
    } else if (status >= 200 && status < 300) {
      const contentType = response.headers.get("content-type");
      if (!isHtml(contentType)) {
        discard(response);
        return end(hops, current, { kind: "opaque" });
      }
      let bytes: Uint8Array;
      try {
        bytes = await readCapped(response.body, options.maxBodyBytes, signal);
      } catch {
        if (signal.aborted) throw timedOut();
        return end(hops, current, { kind: "opaque" });
      }
      const page = readPage(bytes, contentType);
      const extracted = extractorFor(current.hostname)?.(page, current) ?? null;
      const refreshed = extracted ?? findRefresh(page, current);
      if (refreshed === null || refreshed.href === current.href) {
        return end(hops, current, { kind: "page", page });
      }
      next = refreshed;
    } else {
      discard(response);
      return end(hops, current, { kind: "status", status, message: `target answered ${status}` });
    }

    hops.push(next.href);
    current = next;
  }
}

// The oEmbed answer for a YouTube video or playlist, in place of the page. A
// failed call ends the chain like an error status: an expansion that reached
// the video stands without meta, anything else answers 502. A timeout counts
// against the hop it replaces.
async function askYouTube(
  target: URL,
  signal: AbortSignal,
  timedOut: () => ResolverError,
  options: ChainOptions,
): Promise<ChainEnd> {
  const failed = (message: string): ChainEnd => ({ kind: "status", status: 502, message: `YouTube oEmbed ${message}` });

  let response: Response;
  try {
    response = await options.fetch(oembedUrl(target), {
      method: "GET",
      redirect: "manual",
      signal,
      headers: {
        "User-Agent": options.userAgent,
        Accept: "application/json",
        "Accept-Language": "en",
      },
    });
  } catch (error) {
    if (signal.aborted) throw timedOut();
    return failed(`fetch failed: ${describe(error)}`);
  }

  if (response.status !== 200) {
    discard(response);
    return failed(`answered ${response.status}`);
  }

  let answer: unknown;
  try {
    const bytes = await readCapped(response.body, options.maxBodyBytes, signal);
    answer = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    if (signal.aborted) throw timedOut();
    return failed("answered something that is not JSON");
  }

  const meta = oembedMeta(answer, target);
  return meta === null ? failed("answered without a title") : { kind: "meta", meta };
}

function end(hops: string[], final: URL, how: ChainEnd): ChainResult {
  return { hops, final, end: how };
}

function refuseUnsafe(url: URL, hop: number): void {
  switch (checkHop(url)) {
    case null:
      return;
    case "scheme":
      throw new ResolverError("upstream", "redirect to an unsupported scheme");
    case "port":
      throw new ResolverError("blocked", `hop ${hop} uses port ${url.port}`);
    case "hostname":
      throw new ResolverError("blocked", `hop ${hop} is a reserved hostname`);
    case "address":
      throw new ResolverError("blocked", `hop ${hop} resolved to a reserved address`);
  }
}

function redirectTarget(location: string, current: URL): URL {
  let url: URL;
  try {
    url = new URL(location, current);
  } catch {
    throw new ResolverError("upstream", "redirect to an unparseable Location");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ResolverError("upstream", "redirect to an unsupported scheme");
  }
  return url;
}

function timeoutError(hop: number, hopSignal: AbortSignal, chainSignal: AbortSignal, options: ChainOptions) {
  if (chainSignal.aborted && !hopSignal.aborted) {
    return new ResolverError("timeout", `chain exceeded ${options.totalTimeoutMs} ms`);
  }
  return new ResolverError("timeout", `hop ${hop} exceeded ${options.hopTimeoutMs} ms`);
}

// A missing Content-Type is read as HTML; the tokenizer finds nothing in
// anything else.
function isHtml(contentType: string | null): boolean {
  if (contentType === null) return true;
  const essence = contentType.split(";")[0]!.trim().toLowerCase();
  return essence === "" || essence === "text/html" || essence === "application/xhtml+xml";
}

// Every body that is not read is cancelled, so it does not hold one of the six
// connections a Worker may have open at once.
function discard(response: Response): void {
  response.body?.cancel().catch(() => {});
}

// Reads at most `cap` bytes and cancels the rest. Rejects when the signal
// aborts, whether or not the underlying fetch honours it for the body.
export async function readCapped(
  body: ReadableStream<Uint8Array> | null,
  cap: number,
  signal: AbortSignal,
): Promise<Uint8Array> {
  if (body === null) return new Uint8Array(0);
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let onAbort: () => void = () => {};
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  });
  aborted.catch(() => {});
  try {
    while (size < cap) {
      const { done, value } = await Promise.race([reader.read(), aborted]);
      if (done) return concat(chunks, size);
      const room = cap - size;
      const chunk = value.byteLength > room ? value.subarray(0, room) : value;
      chunks.push(chunk);
      size += chunk.byteLength;
    }
    reader.cancel().catch(() => {});
    return concat(chunks, size);
  } catch (error) {
    reader.cancel().catch(() => {});
    throw error;
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

function concat(chunks: Uint8Array[], size: number): Uint8Array {
  if (chunks.length === 1) return chunks[0]!;
  const out = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function describe(error: unknown): string {
  if (error instanceof Error) {
    const cause = (error as { cause?: unknown }).cause;
    return cause instanceof Error ? `${error.message} (${cause.message})` : error.message;
  }
  return String(error);
}
