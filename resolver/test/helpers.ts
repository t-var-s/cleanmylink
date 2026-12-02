// Test helpers: an in-process fake upstream keyed by URL, an in-memory
// history store, and request builders.

import { createApp, type Deps } from "../src/app";
import type { Fetch } from "../src/chain";
import { mergeHistory, type HistoryEntry, type HistoryStore, type MergeResult } from "../src/history";

export const TOKEN = "test-token";
export const SHARED_TOKEN = "test-shared-token";
export const ORIGIN = "https://cleanmylink.viewfromtheweb.com";
export const ENDPOINT = `https://resolver.test/?token=${TOKEN}`;

export interface UpstreamEntry {
  url: string;
  status: number;
  headers?: Record<string, string>;
  body?: string | Uint8Array;
  // Hold the answer this long, or until the request's signal aborts.
  delayMs?: number;
  // Fail the fetch as a network error would.
  fail?: boolean;
}

export interface UpstreamCall {
  url: string;
  init: RequestInit;
  // Whether the body was read to its end or cancelled; checked after a test
  // so no body is left holding a connection.
  settled: () => boolean;
}

export interface FakeUpstream {
  fetch: Fetch;
  calls: UpstreamCall[];
  unsettled: () => string[];
}

export function fakeUpstream(entries: UpstreamEntry[]): FakeUpstream {
  const byUrl = new Map(entries.map((entry) => [entry.url, entry]));
  const calls: UpstreamCall[] = [];

  const fetch: Fetch = async (input, init) => {
    const entry = byUrl.get(input);
    let settled = true;
    calls.push({ url: input, init, settled: () => settled });
    if (entry === undefined || entry.fail) throw new TypeError("fetch failed");

    if (entry.delayMs !== undefined) await hold(entry.delayMs, init.signal ?? undefined);

    const bytes = typeof entry.body === "string" ? encodeBody(entry.body, entry.headers ?? {}) : (entry.body ?? new Uint8Array(0));
    settled = false;
    let offset = 0;
    // Served in 4 KB chunks so a capped read stops part way.
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (offset >= bytes.byteLength) {
          settled = true;
          controller.close();
          return;
        }
        controller.enqueue(bytes.slice(offset, offset + 4096));
        offset += 4096;
      },
      cancel() {
        settled = true;
      },
    });
    const nullBody = entry.status === 204 || entry.status === 304;
    if (nullBody) settled = true;
    return new Response(nullBody ? null : stream, { status: entry.status, headers: entry.headers ?? {} });
  };

  return {
    fetch,
    calls,
    unsettled: () => calls.filter((call) => !call.settled()).map((call) => call.url),
  };
}

function hold(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });
}

// Bodies are served in the charset the page declares, from Content-Type or
// a <meta charset>, so a Latin-1 fixture arrives as Latin-1 bytes.
export function encodeBody(body: string, headers: Record<string, string>): Uint8Array {
  const contentType = Object.entries(headers).find(([name]) => name.toLowerCase() === "content-type")?.[1] ?? "";
  const declared =
    /charset\s*=\s*"?([^";\s]+)/i.exec(contentType)?.[1] ??
    /<meta\s+charset\s*=\s*["']?([^"'\s>]+)/i.exec(body)?.[1] ??
    "utf-8";
  const charset = declared.toLowerCase();
  if (charset === "utf-8" || charset === "utf8") return new TextEncoder().encode(body);
  if (["iso-8859-1", "latin1", "windows-1252"].includes(charset)) {
    const out = new Uint8Array(body.length);
    for (let i = 0; i < body.length; i++) {
      const code = body.charCodeAt(i);
      if (code > 0xff) throw new Error(`cannot encode U+${code.toString(16)} as ${charset}`);
      out[i] = code;
    }
    return out;
  }
  throw new Error(`the fake upstream cannot encode ${charset}`);
}

export const BASE_ENV = { RESOLVER_TOKEN: TOKEN };
export const SHARED_ENV = { ...BASE_ENV, RESOLVER_SHARED_TOKEN: SHARED_TOKEN };

export function resolveUrl(url: string | null, token = TOKEN): string {
  const base = `https://resolver.test/?token=${encodeURIComponent(token)}`;
  return url === null ? base : `${base}&url=${encodeURIComponent(url)}`;
}

// The address of a history request, to be sent with POST.
export function historyUrl(token = TOKEN): string {
  return `${resolveUrl(null, token)}&history=1`;
}

export function historyRequest(entries: unknown, token = TOKEN): [string, RequestInit] {
  return [historyUrl(token), { method: "POST", body: JSON.stringify({ version: 1, entries }) }];
}

export interface MemoryStore {
  store: HistoryStore;
  // The saved list, as the store holds it now.
  entries: () => HistoryEntry[];
  // One record per sync: what came in, the clock, and what the merge asked
  // the store to write.
  syncs: Array<{ incoming: HistoryEntry[]; now: number; result: MergeResult }>;
}

// A history store in memory, built on mergeHistory() like the Durable Object
// in src/index.ts, which the tests cannot run.
export function memoryStore(initial: HistoryEntry[] = []): MemoryStore {
  let saved = structuredClone(initial);
  const syncs: MemoryStore["syncs"] = [];
  return {
    store: {
      async sync(incoming, now) {
        const result = mergeHistory(saved, incoming, now);
        syncs.push({ incoming, now, result });
        saved = structuredClone(result.entries);
        return result.entries;
      },
    },
    entries: () => structuredClone(saved),
    syncs,
  };
}

export function appWith(entries: UpstreamEntry[] = [], deps: Omit<Deps, "fetch"> = {}) {
  const upstream = fakeUpstream(entries);
  const lines: string[] = [];
  const app = createApp({ fetch: upstream.fetch, log: (line) => lines.push(line), ...deps });
  return { app, upstream, lines };
}

// Lets cancel() callbacks run before a test checks that bodies settled.
export function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}
