// The history rules as pure functions: what an incoming entry must look like,
// and the contract's merge with what it asks a store to write.

import { describe, expect, it } from "vitest";
import { META_CAPS } from "../src/html";
import {
  HISTORY_LIMIT,
  HISTORY_TTL_MS,
  MAX_ENTRY_URL_BYTES,
  mergeHistory,
  normalizeEntries,
  normalizeMeta,
  type HistoryEntry,
} from "../src/history";

const NOW = 1796170000000;
const MINUTE = 60_000;

function entry(path: string, age: number, title?: string): HistoryEntry {
  const url = `https://example.com/${path}`;
  return title === undefined ? { url, timestamp: NOW - age } : { url, timestamp: NOW - age, meta: { title } };
}

describe("normalizeEntries", () => {
  it("keeps the app's rules: 72 hours and 100 entries", () => {
    expect(HISTORY_TTL_MS).toBe(72 * 60 * 60 * 1000);
    expect(HISTORY_LIMIT).toBe(100);
  });

  it("keeps url, timestamp, and a cleaned meta, and nothing else", () => {
    const raw = {
      url: "https://example.com/a?b=1#c",
      timestamp: NOW - MINUTE,
      meta: { title: " A\ttitle ", siteName: "Example", extra: "x" },
      device: "phone",
    };
    expect(normalizeEntries([raw], NOW)).toEqual([
      { url: raw.url, timestamp: raw.timestamp, meta: { title: "A title", siteName: "Example" } },
    ]);
  });

  it("keeps the url as given, since the client matches on it", () => {
    const url = "HTTPS://Example.COM:443/a/../b";
    expect(normalizeEntries([{ url, timestamp: NOW }], NOW)[0]!.url).toBe(url);
  });

  it.each([
    ["not an array", { url: "https://example.com/", timestamp: NOW }],
    ["null", null],
    ["a string", "https://example.com/"],
  ])("answers nothing for %s", (_, value) => {
    expect(normalizeEntries(value, NOW)).toEqual([]);
  });

  it.each([
    ["a string", "https://example.com/"],
    ["null", null],
    ["an array", ["https://example.com/", NOW]],
    ["no url", { timestamp: NOW }],
    ["a url that is not a string", { url: 42, timestamp: NOW }],
    ["a relative url", { url: "/path", timestamp: NOW }],
    ["an ftp url", { url: "ftp://example.com/", timestamp: NOW }],
    ["a javascript url", { url: "javascript:alert(1)", timestamp: NOW }],
    ["no timestamp", { url: "https://example.com/" }],
    ["a text timestamp", { url: "https://example.com/", timestamp: String(NOW) }],
    ["a timestamp that is not finite", { url: "https://example.com/", timestamp: Number.POSITIVE_INFINITY }],
    ["a timestamp that is not a number", { url: "https://example.com/", timestamp: Number.NaN }],
  ])("drops %s and keeps the others", (_, bad) => {
    const good = entry("good", MINUTE);
    expect(normalizeEntries([bad, good], NOW)).toEqual([good]);
  });

  it("accepts a url of 8192 bytes and drops a longer one, counted in bytes", () => {
    const prefix = "https://example.com/?q=";
    const exact = prefix + "a".repeat(MAX_ENTRY_URL_BYTES - prefix.length);
    const wide = prefix + "é".repeat((MAX_ENTRY_URL_BYTES - prefix.length) / 2 + 1);
    const kept = normalizeEntries(
      [
        { url: exact, timestamp: NOW },
        { url: `${exact}a`, timestamp: NOW },
        { url: wide, timestamp: NOW },
      ],
      NOW,
    );
    expect(kept.map((item) => item.url)).toEqual([exact]);
  });

  it("sets a timestamp in the future to the clock and keeps whole milliseconds", () => {
    const kept = normalizeEntries(
      [
        { url: "https://example.com/ahead", timestamp: NOW + 10 * MINUTE },
        { url: "https://example.com/fraction", timestamp: NOW - 1000.75 },
        { url: "https://example.com/epoch", timestamp: 0 },
      ],
      NOW,
    );
    expect(kept.map((item) => item.timestamp)).toEqual([NOW, NOW - 1001, 0]);
  });

  it("drops a meta that keeps no field, and the entry survives", () => {
    for (const meta of ["title", ["title"], null, 42, {}, { title: "" }, { title: 42 }, { canonical: "not a url" }]) {
      expect(normalizeEntries([{ url: "https://example.com/", timestamp: NOW, meta }], NOW)).toEqual([
        { url: "https://example.com/", timestamp: NOW },
      ]);
    }
  });
});

describe("normalizeMeta", () => {
  it("caps each field by code point and cleans it like a resolve answer", () => {
    const meta = normalizeMeta({
      title: "t".repeat(META_CAPS.title + 50),
      description: "line one\n\n  line\ttwo\u0000\u0007 \u009Fend ",
      siteName: "😀".repeat(META_CAPS.siteName + 1),
      canonical: " https://example.com/page ",
    })!;
    expect(meta.title).toHaveLength(META_CAPS.title);
    expect(meta.description).toBe("line one line two end");
    expect(Array.from(meta.siteName!)).toHaveLength(META_CAPS.siteName);
    expect(meta.canonical).toBe("https://example.com/page");
  });

  it("drops a canonical that is not http or https", () => {
    expect(normalizeMeta({ canonical: "ftp://example.com/" })).toBeUndefined();
    expect(normalizeMeta({ title: "T", canonical: "/relative" })).toEqual({ title: "T" });
  });
});

describe("mergeHistory", () => {
  it("saves an entry that is not saved yet", () => {
    const a = entry("a", MINUTE, "A");
    expect(mergeHistory([], [a], NOW)).toEqual({ entries: [a], upserts: [a], deletes: [] });
  });

  it("takes a newer entry's timestamp, and its meta when it has one", () => {
    const saved = entry("a", 10 * MINUTE, "Old");
    const untitled = mergeHistory([saved], [entry("a", MINUTE)], NOW);
    expect(untitled.entries).toEqual([entry("a", MINUTE, "Old")]);
    expect(untitled.upserts).toEqual([entry("a", MINUTE, "Old")]);

    const titled = mergeHistory([saved], [entry("a", MINUTE, "New")], NOW);
    expect(titled.entries).toEqual([entry("a", MINUTE, "New")]);

    const bare = mergeHistory([entry("a", 10 * MINUTE)], [entry("a", MINUTE)], NOW);
    expect(bare.entries).toEqual([entry("a", MINUTE)]);
  });

  it("keeps the saved timestamp and meta against an entry that is not newer, and takes a missing meta", () => {
    const saved = entry("a", MINUTE, "Saved");
    for (const age of [MINUTE, 10 * MINUTE]) {
      const kept = mergeHistory([saved], [entry("a", age, "Other")], NOW);
      expect(kept).toEqual({ entries: [saved], upserts: [], deletes: [] });
    }

    const late = mergeHistory([entry("a", MINUTE)], [entry("a", 10 * MINUTE, "Late")], NOW);
    expect(late.entries).toEqual([entry("a", MINUTE, "Late")]);
    expect(late.upserts).toEqual([entry("a", MINUTE, "Late")]);

    const nothing = mergeHistory([entry("a", MINUTE)], [entry("a", 10 * MINUTE)], NOW);
    expect(nothing).toEqual({ entries: [entry("a", MINUTE)], upserts: [], deletes: [] });
  });

  it("merges two incoming entries for one url in order", () => {
    const merged = mergeHistory([], [entry("a", 10 * MINUTE, "First"), entry("a", MINUTE)], NOW);
    expect(merged.entries).toEqual([entry("a", MINUTE, "First")]);
    expect(merged.upserts).toEqual([entry("a", MINUTE, "First")]);
  });

  it("drops entries of 72 hours and older on both sides and deletes the saved ones", () => {
    const fresh = entry("fresh", HISTORY_TTL_MS - 1);
    const saved = entry("saved", HISTORY_TTL_MS);
    const sent = entry("sent", HISTORY_TTL_MS + MINUTE);
    const merged = mergeHistory([saved], [sent, fresh], NOW);
    expect(merged).toEqual({ entries: [fresh], upserts: [fresh], deletes: [saved.url] });
  });

  it("does not revive an expired saved entry with a late title", () => {
    const saved = entry("saved", HISTORY_TTL_MS + MINUTE);
    const merged = mergeHistory([saved], [entry("saved", HISTORY_TTL_MS + 2 * MINUTE, "Late")], NOW);
    expect(merged).toEqual({ entries: [], upserts: [], deletes: [saved.url] });
  });

  it("sorts newest first and breaks ties by url", () => {
    const merged = mergeHistory([entry("c", MINUTE), entry("a", MINUTE)], [entry("b", MINUTE), entry("z", 0)], NOW);
    expect(merged.entries.map((item) => item.url)).toEqual([
      "https://example.com/z",
      "https://example.com/a",
      "https://example.com/b",
      "https://example.com/c",
    ]);
  });

  it("keeps the newest 100 and deletes what a new entry pushed out", () => {
    const saved = Array.from({ length: HISTORY_LIMIT }, (_, index) => entry(`saved/${index}`, (index + 1) * MINUTE));
    const fresh = entry("fresh", 0);
    const merged = mergeHistory(saved, [fresh], NOW);
    expect(merged.entries).toHaveLength(HISTORY_LIMIT);
    expect(merged.entries[0]).toEqual(fresh);
    expect(merged.upserts).toEqual([fresh]);
    expect(merged.deletes).toEqual([saved.at(-1)!.url]);

    // An entry older than all 100 is never saved, and nothing is written.
    const stale = mergeHistory(saved, [entry("stale", 200 * MINUTE)], NOW);
    expect(stale).toEqual({ entries: saved, upserts: [], deletes: [] });
  });

  it("writes nothing for a push of what is saved, in any order", () => {
    const saved = [entry("a", MINUTE, "A"), entry("b", 2 * MINUTE)];
    expect(mergeHistory(saved, [...saved].reverse(), NOW)).toEqual({ entries: saved, upserts: [], deletes: [] });
    expect(mergeHistory(saved, [], NOW)).toEqual({ entries: saved, upserts: [], deletes: [] });
  });

  it("writes an entry whose meta changed in one field only", () => {
    const saved: HistoryEntry = { url: "https://example.com/a", timestamp: NOW - 10 * MINUTE, meta: { title: "A" } };
    const newer: HistoryEntry = { ...saved, timestamp: NOW, meta: { title: "A", description: "More" } };
    expect(mergeHistory([saved], [newer], NOW).upserts).toEqual([newer]);
  });

  it("leaves its arguments alone", () => {
    const saved = [entry("a", MINUTE, "A")];
    const incoming = [entry("a", 0), entry("b", 0)];
    const before = JSON.stringify([saved, incoming]);
    mergeHistory(saved, incoming, NOW);
    expect(JSON.stringify([saved, incoming])).toBe(before);
  });
});
