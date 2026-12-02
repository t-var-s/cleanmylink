import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { metaFieldCaps } from "../src/resolver.js";
import {
  entriesEqual,
  historyLimit,
  historyTtlMs,
  isSyncable,
  maxEntryUrlBytes,
  mergeEntries,
  normalizeEntries
} from "../src/sync.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const historyDir = path.resolve(__dirname, "..", "contract", "history");
const now = 1796170000000;
const minute = 60_000;

const fixtures = fs
  .readdirSync(historyDir)
  .filter((file) => file.endsWith(".json"))
  .sort()
  .map((file) => ({
    file,
    ...JSON.parse(fs.readFileSync(path.join(historyDir, file), "utf8"))
  }));

const mergeFixtures = fixtures.filter(
  (fixture) => fixture.request.history && fixture.response.status === 200
);

function entry(pathname, age, title) {
  const url = `https://example.com/${pathname}`;
  return title ? { url, timestamp: now - age, meta: { title } } : { url, timestamp: now - age };
}

test("every history fixture parses and carries the shared shape", () => {
  assert.equal(fixtures.length, 12);
  assert.equal(mergeFixtures.length, 8);

  for (const fixture of fixtures) {
    assert.equal(fixture.file, `${fixture.name}.json`);
    assert.equal(typeof fixture.note, "string");
    assert.equal(typeof fixture.now, "number");
    assert.ok(["personal", "shared"].includes(fixture.token), fixture.name);
    assert.ok(Array.isArray(fixture.stored), fixture.name);
    assert.equal(typeof fixture.request.method, "string");
    assert.equal(typeof fixture.request.history, "boolean");
    assert.equal(typeof fixture.response.status, "number");
    assert.equal(typeof fixture.response.body, "object");
  }

  assert.deepEqual(
    fixtures.filter((fixture) => fixture.response.status !== 200).map((fixture) => fixture.response.body.error).sort(),
    ["bad-body", "method", "no-history"]
  );
  assert.ok(
    fixtures.find((fixture) => fixture.name === "history-manifest").response.body.features.includes("history")
  );
});

test("mergeEntries gives the response of every 200 history fixture", () => {
  for (const fixture of mergeFixtures) {
    const stored = structuredClone(fixture.stored);
    const incoming = structuredClone(fixture.request.body.entries);

    assert.deepEqual(
      mergeEntries(stored, incoming, fixture.now),
      fixture.response.body.entries,
      fixture.name
    );
    assert.deepEqual(stored, fixture.stored, `${fixture.name} leaves the stored list alone`);
    assert.deepEqual(incoming, fixture.request.body.entries, `${fixture.name} leaves the request alone`);

    // The answer merged into the list a device already holds changes nothing
    // more: a second sync is quiet.
    const merged = mergeEntries(stored, incoming, fixture.now);
    assert.deepEqual(mergeEntries(merged, fixture.response.body.entries, fixture.now), merged, fixture.name);
  }
});

test("mergeEntries keeps the app's history rules by default and takes others", () => {
  assert.equal(historyTtlMs, 72 * 60 * 60 * 1000);
  assert.equal(historyLimit, 100);

  const local = [entry("a", minute), entry("b", 2 * minute), entry("c", 3 * minute)];
  assert.deepEqual(
    mergeEntries(local, [entry("d", 0)], now, { ttlMs: 3 * minute, limit: 2 }).map((item) => item.url),
    ["https://example.com/d", "https://example.com/a"]
  );
  assert.deepEqual(
    mergeEntries(local, [], now, { ttlMs: 3 * minute }).map((item) => item.url),
    ["https://example.com/a", "https://example.com/b"]
  );
});

test("mergeEntries never loses a title and lets a late one in", () => {
  const titled = entry("a", 10 * minute, "Saved");

  assert.deepEqual(mergeEntries([titled], [entry("a", minute)], now), [entry("a", minute, "Saved")]);
  assert.deepEqual(mergeEntries([titled], [entry("a", minute, "New")], now), [entry("a", minute, "New")]);
  assert.deepEqual(mergeEntries([titled], [entry("a", 20 * minute, "Older")], now), [titled]);
  assert.deepEqual(mergeEntries([titled], [entry("a", 10 * minute, "Same time")], now), [titled]);
  assert.deepEqual(
    mergeEntries([entry("a", minute)], [entry("a", 20 * minute, "Late")], now),
    [entry("a", minute, "Late")]
  );
});

test("mergeEntries keeps a local entry the answer does not have", () => {
  const local = [entry("only-here", minute, "Mine"), entry("both", 2 * minute)];
  const answer = [entry("both", 2 * minute), entry("only-there", 3 * minute)];

  assert.deepEqual(mergeEntries(local, answer, now), [
    entry("only-here", minute, "Mine"),
    entry("both", 2 * minute),
    entry("only-there", 3 * minute)
  ]);
});

test("mergeEntries returns copies, so a later change to an entry stays where it was made", () => {
  const local = [entry("a", minute, "A")];
  const merged = mergeEntries(local, [], now);

  assert.deepEqual(merged, local);
  assert.notEqual(merged[0], local[0]);
  assert.notEqual(merged[0].meta, local[0].meta);
});

test("mergeEntries treats the incoming side as untrusted", () => {
  const good = entry("good", minute);

  for (const incoming of [null, undefined, "entries", { url: good.url, timestamp: now }, 42]) {
    assert.deepEqual(mergeEntries([good], incoming, now), [good]);
  }

  assert.deepEqual(
    mergeEntries([], [
      good,
      null,
      "https://example.com/string",
      ["https://example.com/array", now],
      { timestamp: now },
      { url: 42, timestamp: now },
      { url: "/relative", timestamp: now },
      { url: "ftp://example.com/", timestamp: now },
      { url: "javascript:alert(1)", timestamp: now },
      { url: "https://example.com/no-timestamp" },
      { url: "https://example.com/text", timestamp: String(now) },
      { url: "https://example.com/infinite", timestamp: Number.POSITIVE_INFINITY },
      { url: "https://example.com/nan", timestamp: Number.NaN }
    ], now),
    [good]
  );
});

test("normalizeEntries keeps the url as given, caps it at 8 KB in bytes, and sets a future timestamp to the clock", () => {
  const odd = "HTTPS://Example.COM:443/a/../b";
  const prefix = "https://example.com/?q=";
  const exact = prefix + "a".repeat(maxEntryUrlBytes - prefix.length);
  const wide = prefix + "é".repeat((maxEntryUrlBytes - prefix.length) / 2 + 1);

  assert.deepEqual(
    normalizeEntries([
      { url: odd, timestamp: now + 10 * minute, device: "phone" },
      { url: exact, timestamp: now - 1000.75 },
      { url: `${exact}a`, timestamp: now },
      { url: wide, timestamp: now }
    ], now),
    [
      { url: odd, timestamp: now },
      { url: exact, timestamp: now - 1001 }
    ]
  );
});

test("normalizeEntries cleans meta with the resolver caps and drops a meta that keeps nothing", () => {
  const [titled, bare] = normalizeEntries([
    {
      url: "https://example.com/a",
      timestamp: now,
      meta: {
        title: `  ${"t".repeat(metaFieldCaps.title + 50)}  `,
        description: "line one\n\n  line\ttwo\u0000 end ",
        siteName: 42,
        canonical: "not a url",
        extra: "ignored"
      }
    },
    { url: "https://example.com/b", timestamp: now, meta: { title: "" } }
  ], now);

  assert.equal(titled.meta.title.length, metaFieldCaps.title);
  assert.equal(titled.meta.description, "line one line two end");
  assert.deepEqual(Object.keys(titled.meta), ["title", "description"]);
  assert.deepEqual(bare, { url: "https://example.com/b", timestamp: now });
});

test("isSyncable keeps a link with a username, a password, or a fragment on the device", () => {
  assert.equal(isSyncable({ url: "https://example.com/a?b=1" }), true);
  assert.equal(isSyncable({ url: "http://example.com/" }), true);
  assert.equal(isSyncable({ url: "https://example.com/docs#install" }), false);
  assert.equal(isSyncable({ url: "https://example.com/file#key=secret" }), false);
  assert.equal(isSyncable({ url: "https://user:pass@example.com/a" }), false);
  assert.equal(isSyncable({ url: "https://user@example.com/a" }), false);
  assert.equal(isSyncable({ url: "https://:pass@example.com/a" }), false);
  assert.equal(isSyncable({ url: "ftp://example.com/" }), false);
  assert.equal(isSyncable({ url: "not a url" }), false);
  assert.equal(isSyncable({}), false);
  assert.equal(isSyncable(null), false);
});

test("entriesEqual compares url, timestamp, and every meta field in order", () => {
  const a = entry("a", minute, "A");
  const b = entry("b", 2 * minute);

  assert.equal(entriesEqual([a, b], [structuredClone(a), structuredClone(b)]), true);
  assert.equal(entriesEqual([], []), true);
  assert.equal(entriesEqual([a, b], [b, a]), false);
  assert.equal(entriesEqual([a, b], [a]), false);
  assert.equal(entriesEqual([a], [{ ...a, timestamp: a.timestamp + 1 }]), false);
  assert.equal(entriesEqual([a], [{ ...a, meta: { title: "Other" } }]), false);
  assert.equal(entriesEqual([a], [{ ...a, meta: { ...a.meta, siteName: "Example" } }]), false);
  assert.equal(entriesEqual([a], [{ url: a.url, timestamp: a.timestamp }]), false);
  assert.equal(entriesEqual([b], [{ ...b, meta: undefined }]), true);
});
