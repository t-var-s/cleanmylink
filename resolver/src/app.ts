// createApp(deps) builds the Hono app: configuration, method, token, CORS, and
// the two routes of the contract, the manifest and resolve. Only Web standard
// APIs and Hono, so the same app runs under workerd and under Node in tests.

import { Hono, type Context } from "hono";
import { ResultCache } from "./cache";
import { resolveLink, type Fetch } from "./chain";
import { features, readConfig, type Config, type ConfigResult, type ResolverEnv } from "./config";
import { ResolverError } from "./errors";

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
}

type Variables = { host: string; hops: number; cached: boolean };
type AppEnv = { Bindings: ResolverEnv; Variables: Variables };

export const MAX_URL_BYTES = 8192;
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
    await next();
    applyHeaders(c.res.headers, c.req.header("origin"), originsOf(readConfig(c.env)));
    const elapsed = Math.max(0, Math.round(now() - started));
    const cached = c.get("cached") ? " cache" : "";
    log(`${c.req.method} ${c.res.status} ${c.get("host")} ${c.get("hops")} hops ${elapsed} ms${cached}`);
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
    if (!ALLOWED_METHODS.includes(method)) {
      const response = errorJson(new ResolverError("method", "only GET, HEAD, and OPTIONS are allowed"));
      response.headers.set("Allow", ALLOWED_METHODS.join(", "));
      return response;
    }
    if (method === "OPTIONS") {
      return new Response(null, { status: 204, headers: { "Access-Control-Allow-Methods": "GET" } });
    }

    const params = new URL(c.req.url).searchParams;
    const raw = params.get("url");
    if (raw !== null) c.set("host", hostnameOf(raw));

    if (!(await tokensMatch(params.get("token") ?? "", config.token))) {
      throw new ResolverError("bad-token", "token missing or wrong");
    }

    if (raw === null) return json(manifest(config));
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
    // is the token's role, never the token; there is one role today.
    if (deps.limit !== undefined) {
      let allowed = true;
      try {
        allowed = await deps.limit(c.env, "personal");
      } catch {
        // A failing limiter lets the request through: the limit guards against
        // accidents and must not become a way for the resolver to fail. Only
        // this line is written, so nothing about the request leaks into it.
        console.error("limiter error");
      }
      if (!allowed) throw new ResolverError("rate-limited", "too many requests for this token");
    }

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

  return app;
}

function errorResponse(error: unknown): Response {
  if (error instanceof ResolverError) return errorJson(error);
  // Not expected: a bug, or something the platform threw. Only the error's
  // name is logged, so nothing about the request leaks into the log.
  console.error(`unexpected ${error instanceof Error ? error.name : "error"}`);
  return errorJson(new ResolverError("upstream", "unexpected failure"));
}

function manifest(config: Config) {
  return {
    service: "cleanmylink-resolver",
    version: 1,
    features: features(config),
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
