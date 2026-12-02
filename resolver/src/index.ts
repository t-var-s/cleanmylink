// Workers entry. The only file that may use Workers-only APIs; the core under
// src/ uses Web standard APIs and Hono.

import { DurableObject } from "cloudflare:workers";
import { createApp } from "./app";
import type { ResolverEnv } from "./config";
import { HISTORY_TTL_MS, mergeHistory, type HistoryEntry, type HistoryStore as Store } from "./history";
import type { Meta } from "./html";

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

// The personal token's saved history: a SQLite-backed Durable Object, one per
// deployment. Its rules live in history.ts; this class only keeps the rows
// and removes them when they expire, whether or not a client calls again.
export class HistoryStore extends DurableObject<ResolverEnv> implements Store {
  constructor(ctx: DurableObjectState, env: ResolverEnv) {
    super(ctx, env);
    // Created here and never dropped: storage.deleteAll() would take the
    // table with it, and this constructor does not run again while the
    // instance lives. Rows are deleted with SQL.
    ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS entries (url TEXT PRIMARY KEY, timestamp INTEGER NOT NULL, meta TEXT) WITHOUT ROWID",
    );
  }

  // Merges the incoming entries and answers the whole list. The SQL API is
  // synchronous and nothing is awaited between the read and the last write,
  // so two devices pushing at once cannot lose an update. Only what changed
  // is written: a push of what is already saved writes no row.
  async sync(incoming: HistoryEntry[], now: number): Promise<HistoryEntry[]> {
    const sql = this.ctx.storage.sql;
    const { entries, upserts, deletes } = mergeHistory(this.read(), incoming, now);
    for (const url of deletes) sql.exec("DELETE FROM entries WHERE url = ?", url);
    for (const entry of upserts) {
      sql.exec(
        "INSERT INTO entries (url, timestamp, meta) VALUES (?, ?, ?) " +
          "ON CONFLICT (url) DO UPDATE SET timestamp = excluded.timestamp, meta = excluded.meta",
        entry.url,
        entry.timestamp,
        entry.meta === undefined ? null : JSON.stringify(entry.meta),
      );
    }
    await this.arm();
    return entries;
  }

  // Deletes what has expired and arms again while rows remain.
  async alarm(): Promise<void> {
    this.ctx.storage.sql.exec("DELETE FROM entries WHERE timestamp <= ?", Date.now() - HISTORY_TTL_MS);
    await this.arm();
  }

  private read(): HistoryEntry[] {
    const rows = this.ctx.storage.sql.exec("SELECT url, timestamp, meta FROM entries").toArray();
    return rows.map((row) => {
      const entry: HistoryEntry = { url: String(row.url), timestamp: Number(row.timestamp) };
      if (typeof row.meta === "string") entry.meta = JSON.parse(row.meta) as Meta;
      return entry;
    });
  }

  // Arms the alarm for the oldest entry's expiry when none is armed or the
  // armed one is later. An alarm that fires early finds nothing to delete and
  // arms again; with no rows left none is armed.
  private async arm(): Promise<void> {
    const oldest = this.ctx.storage.sql.exec("SELECT MIN(timestamp) AS oldest FROM entries").one().oldest;
    if (typeof oldest !== "number") return;
    const expiry = oldest + HISTORY_TTL_MS;
    const armed = await this.ctx.storage.getAlarm();
    if (armed === null || armed > expiry) await this.ctx.storage.setAlarm(expiry);
  }
}

// The RESOLVER_HISTORY Durable Object binding from wrangler.jsonc, read as
// unknown and checked like the limiter, so a configuration without the block
// still runs, with no history: the manifest then leaves the feature out.
// There is one object, named for the deployment and not for the token, so
// replacing the personal token keeps the saved links.
function history(env: ResolverEnv): Store | undefined {
  const namespace = env.RESOLVER_HISTORY;
  if (!isNamespace(namespace)) return undefined;
  return {
    sync: (incoming, now) => namespace.get(namespace.idFromName("history")).sync(incoming, now),
  };
}

function isNamespace(value: unknown): value is DurableObjectNamespace<HistoryStore> {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { idFromName?: unknown }).idFromName === "function" &&
    typeof (value as { get?: unknown }).get === "function"
  );
}

export default createApp({ limit, history });
