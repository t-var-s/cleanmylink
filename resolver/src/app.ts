// createApp(deps) builds the Hono app: configuration, method, token, CORS, and
// the three routes of the contract: the manifest, resolve, and the saved
// history. Only Web standard APIs and Hono, so the same app runs under workerd
// and under Node in tests.

import { Hono, type Context } from "hono";
import { ResultCache } from "./cache";
import { resolveLink, type Fetch } from "./chain";
import { features, readConfig, type Config, type ConfigResult, type ResolverEnv, type Role } from "./config";
import { ResolverError } from "./errors";
import { normalizeEntries, type HistoryStore } from "./history";

export interface Deps {
  // Outbound fetch; tests pass a fake upstream.
  fetch?: Fetch;
  // Milliseconds since the epoch, for the cache and the log line.
  now?: () => number;
  // Where the one line per request goes.
  log?: (line: string) => void;
  // Whether a request about to fetch may go on, counted under `key`. Takes
  // `env` because a platform's limiter arrives with each request, while
  // createApp() runs once. Without it nothing is limited.
  limit?: (env: ResolverEnv, key: string) => Promise<boolean>;
  // Where the personal token's history is kept. Takes `env` like the limiter,
  // and may answer undefined when this deployment has no store. Without it
  // the feature is absent: no `history` in the manifest and 403 no-history.
  history?: (env: ResolverEnv) => HistoryStore | undefined;
}

type Variables = { host: string; hops: number; cached: boolean; history: boolean; role: Role | null };
type AppEnv = { Bindings: ResolverEnv; Variables: Variables };

export const MAX_URL_BYTES = 8192;
export const MAX_HISTORY_BODY_BYTES = 1024 * 1024;
const JSON_TYPE = "application/json; charset=utf-8";
const ALLOWED_METHODS = ["GET", "HEAD", "OPTIONS"];

interface CachedAnswer {
  json: string;
  hops: number;
}

export function createApp(deps: Deps = {}) {
  const outbound: Fetch = deps.fetch ?? ((input, init) => fetch(input, init));
  const now = deps.now ?? (() => Date.now());
  const log = deps.log ?? ((line: string) => console.log(line));
  const cache = new ResultCache<CachedAnswer>(now);
  const app = new Hono<AppEnv>();

  // Headers on every response, error handler included, then the log line.
  app.use("*", async (c, next) => {
    const started = now();
    c.set("host", "-");
    c.set("hops", 0);
    c.set("cached", false);
    c.set("history", false);
    c.set("role", null);
    await next();
    applyHeaders(c.res.headers, c.req.header("origin"), originsOf(readConfig(c.env)));
    const elapsed = Math.max(0, Math.round(now() - started));
    // What the answer was, then whose request it was, so the owner can tell
    // the group's use from their own.
    const marks = `${c.get("cached") ? " cache" : ""}${c.get("history") ? " history" : ""}${c.get("role") === "shared" ? " shared" : ""}`;
    log(`${c.req.method} ${c.res.status} ${c.get("host")} ${c.get("hops")} hops ${elapsed} ms${marks}`);
  });

  app.all("*", async (c) => {
    try {
      return await handle(c);
    } catch (error) {
      return errorResponse(error);
    }
  });

  app.onError((error) => errorResponse(error));

  async function handle(c: Context<AppEnv>): Promise<Response> {
    const result = readConfig(c.env);
    if (!result.ok) throw new ResolverError("misconfigured", result.problem);
    const { config } = result;

    const method = c.req.method;
    const params = new URL(c.req.url).searchParams;
    // A request with a `history` parameter, whatever its value, is for the
    // saved history. It is the only one that may be a POST, and must be one.
    const forHistory = params.has("history");
    c.set("history", forHistory);

    if (method === "OPTIONS") {
      return new Response(null, { status: 204, headers: { "Access-Control-Allow-Methods": "GET, POST" } });
    }
    if (forHistory && method !== "POST") {
      const response = errorJson(new ResolverError("method", "history takes POST"));
      response.headers.set("Allow", "POST, OPTIONS");
      return response;
    }
    if (!forHistory && !ALLOWED_METHODS.includes(method)) {
      const response = errorJson(new ResolverError("method", "only GET, HEAD, and OPTIONS are allowed"));
      response.headers.set("Allow", ALLOWED_METHODS.join(", "));
      return response;
    }

    const raw = forHistory ? null : params.get("url");
    if (raw !== null) c.set("host", hostnameOf(raw));

    const role = await roleOf(params.get("token") ?? "", config);
    if (role === null) throw new ResolverError("bad-token", "token missing or wrong");
    c.set("role", role);

    if (forHistory) return syncHistory(c, role, deps.history?.(c.env));

    if (raw === null) return json(manifest(config, role, deps.history?.(c.env) !== undefined));
    if (raw === "") throw new ResolverError("bad-url", "url is empty");
    if (new TextEncoder().encode(raw).byteLength > MAX_URL_BYTES) {
      throw new ResolverError("too-large", `url exceeds ${MAX_URL_BYTES} bytes`);
    }
    const request = parseHttpUrl(raw);
    if (request === null) throw new ResolverError("bad-url", "url must be an absolute http or https URL");

    const limits = { ttlS: config.cacheTtlS, maxEntries: config.cacheMaxEntries };
    const key = c.req.url;
    const hit = cache.get(key, limits);
    if (hit !== undefined) {
      c.set("hops", hit.hops);
      c.set("cached", true);
      return jsonText(hit.json);
    }

    // Counted here, right before the fetch, so OPTIONS, a wrong token, the
    // manifest, a bad url, and a cached answer never use up the limit. The key
    // is the token's role, never the token, so the group on the shared token
    // has an allowance of its own and cannot use up the owner's.
    await countAgainstLimit(c, role);

    const listed = config.hosts.includes(request.hostname.toLowerCase());
    try {
      const body = await resolveLink(raw, request, listed, {
        fetch: outbound,
        maxHops: config.maxHops,
        hopTimeoutMs: config.hopTimeoutMs,
        totalTimeoutMs: config.totalTimeoutMs,
        maxBodyBytes: config.maxBodyBytes,
        userAgent: config.userAgent,
      });
      const text = JSON.stringify(body);
      c.set("hops", body.hops.length);
      cache.set(key, { json: text, hops: body.hops.length }, limits);
      return jsonText(text);
    } catch (error) {
      if (error instanceof ResolverError) c.set("hops", error.hops);
      throw error;
    }
  }

  // Asks the limiter, when there is one, and refuses with 429 when it does.
  async function countAgainstLimit(c: Context<AppEnv>, key: string): Promise<void> {
    if (deps.limit === undefined) return;
    let allowed = true;
    try {
      allowed = await deps.limit(c.env, key);
    } catch {
      // A failing limiter lets the request through: the limit guards against
      // accidents and must not become a way for the resolver to fail. Only
      // this line is written, so nothing about the request leaks into it.
      console.error("limiter error");
    }
    if (!allowed) throw new ResolverError("rate-limited", "too many requests for this token");
  }

  // POST <endpoint>&history=1: merges the body's entries into the saved list
  // and answers the whole list. Only for the personal token, and only where
  // there is a store.
  async function syncHistory(c: Context<AppEnv>, role: Role, store: HistoryStore | undefined): Promise<Response> {
    if (role !== "personal") throw new ResolverError("no-history", "this token may not use history");
    if (store === undefined) throw new ResolverError("no-history", "this resolver keeps no history");

    // A key of its own, so syncing cannot use up the allowance for resolving.
    await countAgainstLimit(c, "personal-history");

    const text = await readBody(c.req.raw, MAX_HISTORY_BODY_BYTES);
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      throw new ResolverError("bad-body", "body is not JSON");
    }
    const incoming = typeof body === "object" && body !== null ? (body as { entries?: unknown }).entries : undefined;
    if (!Array.isArray(incoming)) throw new ResolverError("bad-body", "body has no entries array");

    const at = now();
    const entries = await store.sync(normalizeEntries(incoming, at), at);
    return json({ version: 1, entries });
  }

  return app;
}

// The request's body as text, whatever its Content-Type: the app sends JSON
// as text/plain so the request needs no preflight. The read stops at the cap.
async function readBody(request: Request, cap: number): Promise<string> {
  const tooLarge = () => new ResolverError("too-large", `body exceeds ${cap} bytes`);
  if (Number(request.headers.get("content-length")) > cap) throw tooLarge();
  if (request.body === null) return "";

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > cap) {
      await reader.cancel();
      throw tooLarge();
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

function errorResponse(error: unknown): Response {
  if (error instanceof ResolverError) return errorJson(error);
  // Not expected: a bug, or something the platform threw. Only the error's
  // name is logged, so nothing about the request leaks into the log.
  console.error(`unexpected ${error instanceof Error ? error.name : "error"}`);
  return errorJson(new ResolverError("upstream", "unexpected failure"));
}

function manifest(config: Config, role: Role, hasHistory: boolean) {
  return {
    service: "cleanmylink-resolver",
    version: 1,
    features: features(config, role, hasHistory),
    hosts: config.hosts,
  };
}

function originsOf(result: ConfigResult): string[] {
  return result.ok ? result.config.origins : result.origins;
}

export function applyHeaders(headers: Headers, origin: string | undefined, origins: string[]): void {
  if (origin !== undefined && origins.includes(origin)) {
    headers.set("Access-Control-Allow-Origin", origin);
  } else {
    headers.delete("Access-Control-Allow-Origin");
  }
  headers.set("Vary", "Origin");
  headers.set("Cache-Control", "no-store");
  headers.set("Content-Type", JSON_TYPE);
  headers.set("X-Content-Type-Options", "nosniff");
}

function json(body: unknown, status = 200): Response {
  return jsonText(JSON.stringify(body), status);
}

function jsonText(text: string, status = 200): Response {
  return new Response(text, { status, headers: { "Content-Type": JSON_TYPE } });
}

function errorJson(error: ResolverError): Response {
  return json(error.body(), error.status);
}

function parseHttpUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

function hostnameOf(value: string): string {
  const url = parseHttpUrl(value);
  return url === null || url.hostname === "" ? "-" : url.hostname;
}

// Which of the configured tokens the given one is, or null. Both comparisons
// always run, so the time taken does not say which token a guess was closer
// to, nor whether a shared token is configured at all.
async function roleOf(given: string, config: Config): Promise<Role | null> {
  const [personal, shared] = await Promise.all([
    tokensMatch(given, config.token),
    tokensMatch(given, config.sharedToken ?? config.token),
  ]);
  if (personal) return "personal";
  return shared && config.sharedToken !== null ? "shared" : null;
}

// Both tokens are hashed with SHA-256 and the digests compared without an
// early exit, so the time taken says nothing about how much of the token
// matched. `crypto.subtle.timingSafeEqual` exists on Workers only.
export async function tokensMatch(given: string, expected: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(given)),
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
  ]);
  const left = new Uint8Array(a);
  const right = new Uint8Array(b);
  let difference = 0;
  for (let i = 0; i < left.length; i++) difference |= left[i]! ^ right[i]!;
  return difference === 0;
}
