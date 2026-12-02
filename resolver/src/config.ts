// Environment parsing and defaults. The environment arrives per request as the
// Worker's bindings, a plain object of strings; parsing is cheap but memoised on
// that object anyway, since Workers hands every request the same one.

export type ResolverEnv = Record<string, unknown>;

// What a token may do. The personal token is the owner's; the shared one, when
// set, is for a few people the owner trusts and can only resolve links.
export type Role = "personal" | "shared";

export interface Config {
  token: string;
  // The optional second token, or null when RESOLVER_SHARED_TOKEN is unset or
  // empty.
  sharedToken: string | null;
  hosts: string[];
  origins: string[];
  maxHops: number;
  hopTimeoutMs: number;
  totalTimeoutMs: number;
  maxBodyBytes: number;
  cacheTtlS: number;
  cacheMaxEntries: number;
  userAgent: string;
}

export type ConfigResult =
  | { ok: true; config: Config }
  | { ok: false; origins: string[]; problem: string };

export const DEFAULT_HOSTS =
  "t.co,bit.ly,vm.tiktok.com,vt.tiktok.com,xhslink.com,xhslink.cn,xhsurl.com,xhsurl.cn";

export const DEFAULT_ORIGINS =
  "https://cleanmylink.viewfromtheweb.com,http://localhost:5173,http://localhost:4173";

// A current desktop browser. Some shorteners answer a bare client with an
// interstitial page instead of a redirect; refresh this now and then.
export const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36";

const memo = new WeakMap<object, ConfigResult>();

export function readConfig(env: ResolverEnv | undefined): ConfigResult {
  const source = env ?? {};
  const cached = memo.get(source);
  if (cached) return cached;
  const result = parseConfig(source);
  memo.set(source, result);
  return result;
}

class ConfigProblem extends Error {}

function parseConfig(env: ResolverEnv): ConfigResult {
  // Origins are needed even to answer 500 misconfigured with CORS headers, so
  // they are read first and never fail: matching is exact, so a malformed
  // entry simply never matches.
  const origins = list(env.RESOLVER_ORIGINS, DEFAULT_ORIGINS);
  try {
    const token = text(env, "RESOLVER_TOKEN");
    if (token === undefined || token === "") {
      throw new ConfigProblem("RESOLVER_TOKEN is not set");
    }
    const sharedToken = text(env, "RESOLVER_SHARED_TOKEN") || null;
    if (sharedToken === token) {
      // One value for both would make the owner's address a shared one, or
      // the group's a personal one, depending on which check came first.
      throw new ConfigProblem("RESOLVER_SHARED_TOKEN must differ from RESOLVER_TOKEN");
    }
    const hosts = list(env.RESOLVER_HOSTS, DEFAULT_HOSTS).map((host) => {
      const lower = host.toLowerCase();
      if (!isPlainHostname(lower)) {
        throw new ConfigProblem(`RESOLVER_HOSTS holds ${JSON.stringify(host)}, which is not a hostname`);
      }
      return lower;
    });
    const config: Config = {
      token,
      sharedToken,
      hosts,
      origins,
      maxHops: integer(env, "RESOLVER_MAX_HOPS", 5, 1),
      hopTimeoutMs: integer(env, "RESOLVER_HOP_TIMEOUT_MS", 3000, 1),
      totalTimeoutMs: integer(env, "RESOLVER_TOTAL_TIMEOUT_MS", 8000, 1),
      maxBodyBytes: integer(env, "RESOLVER_MAX_BODY_BYTES", 65536, 1),
      cacheTtlS: integer(env, "RESOLVER_CACHE_TTL_S", 3600, 0),
      cacheMaxEntries: integer(env, "RESOLVER_CACHE_MAX_ENTRIES", 500, 0),
      userAgent: text(env, "RESOLVER_USER_AGENT") || DEFAULT_USER_AGENT,
    };
    return { ok: true, config };
  } catch (error) {
    if (error instanceof ConfigProblem) {
      return { ok: false, origins, problem: error.message };
    }
    throw error;
  }
}

function text(env: ResolverEnv, name: string): string | undefined {
  const value = env[name];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new ConfigProblem(`${name} is not a string`);
  return value;
}

function list(value: unknown, fallback: string): string[] {
  const raw = typeof value === "string" ? value : fallback;
  return raw
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item !== "");
}

function integer(env: ResolverEnv, name: string, fallback: number, min: number): number {
  const value = text(env, name);
  if (value === undefined) return fallback;
  const trimmed = value.trim();
  if (!/^\d{1,9}$/.test(trimmed)) {
    throw new ConfigProblem(`${name} is ${JSON.stringify(value)}, not a whole number`);
  }
  const parsed = Number(trimmed);
  if (parsed < min) throw new ConfigProblem(`${name} must be at least ${min}`);
  return parsed;
}

function isPlainHostname(host: string): boolean {
  if (!/^[a-z0-9.-]+$/.test(host)) return false;
  try {
    return new URL(`http://${host}/`).hostname === host;
  } catch {
    return false;
  }
}

// `history` is listed only for the personal token on a resolver that has a
// store, so a client never offers to sync where it would be refused.
export function features(config: Config, role: Role, hasHistory: boolean): string[] {
  const list = config.hosts.length > 0 ? ["redirects", "meta"] : ["meta"];
  if (role === "personal" && hasHistory) list.push("history");
  return list;
}
