// Workers entry. The only file that may use Workers-only APIs; the core under
// src/ uses Web standard APIs and Hono.

import { createApp } from "./app";
import type { ResolverEnv } from "./config";

// The RESOLVER_LIMITER rate limit binding from wrangler.jsonc. It is read as
// unknown and checked, not through the generated bindings interface, so a
// configuration without the block still runs, with no limit. A failing call
// is left to the app, which lets the request through.
async function limit(env: ResolverEnv, key: string): Promise<boolean> {
  const binding = env.RESOLVER_LIMITER;
  if (!isRateLimit(binding)) return true;
  return (await binding.limit({ key })).success;
}

function isRateLimit(value: unknown): value is RateLimit {
  return typeof value === "object" && value !== null && typeof (value as { limit?: unknown }).limit === "function";
}

export default createApp({ limit });
