// The history a resolver keeps for its personal token, seen from the client:
// what an entry must look like and the contract's merge. Pure module, like
// transforms.js; the fixtures under contract/history/ are the reference, and
// resolver/src/history.ts is the same rules on the resolver's side.

import { normalizeMeta, parseHttpUrl } from "./resolver.js";

export const historyTtlMs = 72 * 60 * 60 * 1000;
export const historyLimit = 100;
export const maxEntryUrlBytes = 8 * 1024;

const encoder = new TextEncoder();

export async function resolverHistoryId(endpoint) {
  const url = parseHttpUrl(endpoint);
  if (!url || !globalThis.crypto?.subtle) {
    return undefined;
  }

  // The token is part of the address's identity. Keep only a digest in history.
  url.hash = "";
  const digest = await globalThis.crypto.subtle.digest("SHA-256", encoder.encode(url.href));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function isRecord(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function toEntry(url, timestamp, meta) {
  return meta ? { url, timestamp, meta: { ...meta } } : { url, timestamp };
}

export function entriesForResolver(entries, resolverId) {
  if (!resolverId) {
    return [];
  }

  return entries
    .filter((entry) => entry.resolverId === resolverId && isSyncable(entry))
    .map(({ url, timestamp, meta }) => toEntry(url, timestamp, meta));
}

function newestFirst(left, right) {
  return right.timestamp - left.timestamp ||
    (left.url < right.url ? -1 : left.url > right.url ? 1 : 0);
}

// The entries of a request or an answer, as far as they can be used. An
// entry that fails is dropped and the others stay: the url must parse as
// http or https within 8 KB and is kept as given, because it is the key
// entries are matched on; the timestamp must be a finite number, and one in
// the future is set to `now`; a bad meta costs only the meta.
export function normalizeEntries(value, now) {
  if (!Array.isArray(value)) {
    return [];
  }

  const entries = [];

  for (const item of value) {
    if (!isRecord(item)) {
      continue;
    }

    const { url, timestamp } = item;
    if (
      typeof url !== "string" ||
      encoder.encode(url).byteLength > maxEntryUrlBytes ||
      !parseHttpUrl(url)
    ) {
      continue;
    }

    if (typeof timestamp !== "number" || !Number.isFinite(timestamp)) {
      continue;
    }

    entries.push(toEntry(url, Math.min(Math.trunc(timestamp), now), normalizeMeta(item.meta)));
  }

  return entries;
}

// A link that may be sent to the resolver's history. The same two parts of a
// link stay on the device as for a resolve: one with a username or password
// is never sent, and neither is one with a fragment, which can hold a secret
// such as a decryption key. A resolve can send the link without its fragment;
// a history entry cannot, because the link is the entry.
export function isSyncable(entry) {
  const url = parseHttpUrl(entry?.url);
  return Boolean(url) && !url.username && !url.password && !url.hash;
}

// The contract's merge of `incoming` into `local`. For each incoming entry
// against the local one with the same url: with none it is added; a newer
// one brings its timestamp and its meta when it has one, else the local meta
// stays; one that is not newer changes nothing but a missing meta. Then
// entries older than `ttlMs` are dropped, the rest sorted newest first with
// ties by url, and the first `limit` kept. `local` is taken as already
// normalised; `incoming` is untrusted. Neither argument is changed.
export function mergeEntries(local, incoming, now, { ttlMs = historyTtlMs, limit = historyLimit } = {}) {
  const merged = new Map();

  for (const entry of Array.isArray(local) ? local : []) {
    merged.set(entry.url, toEntry(entry.url, entry.timestamp, entry.meta));
  }

  for (const entry of normalizeEntries(incoming, now)) {
    const saved = merged.get(entry.url);

    if (!saved) {
      merged.set(entry.url, entry);
    } else if (entry.timestamp > saved.timestamp) {
      merged.set(entry.url, toEntry(entry.url, entry.timestamp, entry.meta || saved.meta));
    } else if (!saved.meta && entry.meta) {
      merged.set(entry.url, toEntry(entry.url, saved.timestamp, entry.meta));
    }
  }

  return [...merged.values()]
    .filter((entry) => now - entry.timestamp < ttlMs)
    .sort(newestFirst)
    .slice(0, limit);
}

export function mergeResolverEntries(local, incoming, resolverId, now, { ttlMs, limit }) {
  const sameResolver = local.filter((entry) => entry.resolverId === resolverId);
  const merged = mergeEntries(sameResolver, incoming.filter(isSyncable), now, { ttlMs, limit });
  const byUrl = new Map(
    local.filter((entry) => entry.resolverId !== resolverId).map((entry) => [entry.url, entry])
  );

  // Only entries from the same resolver can share metadata. When two scopes
  // have the same URL, keep the newer entry intact (the existing one on a tie).
  for (const entry of merged) {
    const previous = byUrl.get(entry.url);
    if (!previous || entry.timestamp > previous.timestamp) {
      byUrl.set(entry.url, { ...entry, resolverId });
    }
  }

  return [...byUrl.values()]
    .filter((entry) => now - entry.timestamp < ttlMs)
    .sort(newestFirst)
    .slice(0, limit);
}

function metaEqual(left, right) {
  if (!left || !right) {
    return !left && !right;
  }

  const fields = new Set([...Object.keys(left), ...Object.keys(right)]);
  return [...fields].every((field) => left[field] === right[field]);
}

// Whether two lists hold the same entries in the same order.
export function entriesEqual(left, right) {
  return (
    left.length === right.length &&
    left.every((entry, index) =>
      entry.url === right[index].url &&
      entry.timestamp === right[index].timestamp &&
      entry.resolverId === right[index].resolverId &&
      metaEqual(entry.meta, right[index].meta))
  );
}
