// The saved history of the personal token: the entry type, what an incoming
// entry must look like, and the merge. Portable and pure; where the entries
// are kept is a store's business, behind the HistoryStore interface.
//
// The rules are the app's own for the history it keeps on a device: entries
// expire after 72 hours, the list holds 100, the same link saved again keeps
// the newest, and a title is never lost.

import { META_CAPS, cleanText, type Meta } from "./html";

export interface HistoryEntry {
  url: string;
  // When the link was cleaned, in milliseconds since the epoch.
  timestamp: number;
  meta?: Meta;
}

// What keeps the entries. `sync` merges the incoming entries into the saved
// ones and resolves to the whole saved list, newest first; with no incoming
// entries it is a plain read.
export interface HistoryStore {
  sync(incoming: HistoryEntry[], now: number): Promise<HistoryEntry[]>;
}

export const HISTORY_TTL_MS = 72 * 60 * 60 * 1000;
export const HISTORY_LIMIT = 100;
export const MAX_ENTRY_URL_BYTES = 8192;

export interface MergeResult {
  // The saved list after the merge: fresh entries only, newest first, ties by
  // url, at most HISTORY_LIMIT.
  entries: HistoryEntry[];
  // What a store has to write to get from `stored` to `entries`: the entries
  // that are new or changed, and the urls that left the list.
  upserts: HistoryEntry[];
  deletes: string[];
}

const encoder = new TextEncoder();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

// The client's normalizeMeta: each field a string, cleaned and capped, and a
// canonical that parses as http or https. A field that fails is dropped; a
// meta that keeps no field is undefined.
export function normalizeMeta(value: unknown): Meta | undefined {
  if (!isRecord(value)) return undefined;
  const meta: Meta = {};
  for (const field of Object.keys(META_CAPS) as Array<keyof typeof META_CAPS>) {
    const raw = value[field];
    if (typeof raw !== "string") continue;
    const cleaned = cleanText(raw, META_CAPS[field]);
    if (cleaned === null) continue;
    if (field === "canonical" && !isHttpUrl(cleaned)) continue;
    meta[field] = cleaned;
  }
  return Object.keys(meta).length > 0 ? meta : undefined;
}

// The entries of a request, as far as they can be used. An entry that fails
// is dropped and the others stay, as the app does with stored history: the
// url must parse as http or https within 8 KB and is kept as given, since it
// is the key the client matches on; the timestamp must be a finite number,
// and one in the future is set to `now`; a bad meta costs only the meta.
export function normalizeEntries(value: unknown, now: number): HistoryEntry[] {
  if (!Array.isArray(value)) return [];
  const entries: HistoryEntry[] = [];
  for (const item of value) {
    if (!isRecord(item)) continue;
    const { url, timestamp } = item;
    if (typeof url !== "string" || encoder.encode(url).byteLength > MAX_ENTRY_URL_BYTES || !isHttpUrl(url)) continue;
    if (typeof timestamp !== "number" || !Number.isFinite(timestamp)) continue;
    const entry: HistoryEntry = { url, timestamp: Math.min(Math.trunc(timestamp), now) };
    const meta = normalizeMeta(item.meta);
    if (meta !== undefined) entry.meta = meta;
    entries.push(entry);
  }
  return entries;
}

function sameMeta(left: Meta | undefined, right: Meta | undefined): boolean {
  if (left === undefined || right === undefined) return left === right;
  return (Object.keys(META_CAPS) as Array<keyof Meta>).every((field) => left[field] === right[field]);
}

function sameEntry(left: HistoryEntry, right: HistoryEntry): boolean {
  return left.timestamp === right.timestamp && sameMeta(left.meta, right.meta);
}

function withMeta(url: string, timestamp: number, meta: Meta | undefined): HistoryEntry {
  return meta === undefined ? { url, timestamp } : { url, timestamp, meta };
}

// The contract's merge. For each incoming entry against the saved one with
// the same url: with none saved it is saved; a newer one brings its timestamp
// and its meta when it has one, else the saved meta stays; one that is not
// newer changes nothing but a missing meta, which is how a title that arrives
// late reaches an entry already saved. Then expired entries go, the rest are
// sorted, and the first HISTORY_LIMIT are kept.
export function mergeHistory(stored: HistoryEntry[], incoming: HistoryEntry[], now: number): MergeResult {
  const before = new Map(stored.map((entry) => [entry.url, entry]));
  const merged = new Map(before);

  for (const entry of incoming) {
    const saved = merged.get(entry.url);
    if (saved === undefined) {
      merged.set(entry.url, entry);
    } else if (entry.timestamp > saved.timestamp) {
      merged.set(entry.url, withMeta(entry.url, entry.timestamp, entry.meta ?? saved.meta));
    } else if (saved.meta === undefined && entry.meta !== undefined) {
      merged.set(entry.url, withMeta(entry.url, saved.timestamp, entry.meta));
    }
  }

  const entries = [...merged.values()]
    .filter((entry) => now - entry.timestamp < HISTORY_TTL_MS)
    .sort((left, right) => right.timestamp - left.timestamp || (left.url < right.url ? -1 : left.url > right.url ? 1 : 0))
    .slice(0, HISTORY_LIMIT);

  const kept = new Set(entries.map((entry) => entry.url));
  const upserts = entries.filter((entry) => {
    const saved = before.get(entry.url);
    return saved === undefined || !sameEntry(saved, entry);
  });
  const deletes = stored.map((entry) => entry.url).filter((url) => !kept.has(url));
  return { entries, upserts, deletes };
}
