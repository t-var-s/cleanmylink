import test from "node:test";
import assert from "node:assert/strict";

import { GROUP_MIN, buildHistoryView, domainOf } from "../src/history-view.js";

// Every argument is passed deeply frozen, so a write throws instead of going
// unnoticed.
function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) {
      deepFreeze(child);
    }
  }
  return value;
}

const now = 1_800_000_000_000;

function entry(url, minutesAgo, title) {
  return {
    url,
    timestamp: now - minutesAgo * 60_000,
    ...(title === undefined ? {} : { meta: { title } })
  };
}

function view(entries, options) {
  return buildHistoryView(deepFreeze(entries), options && deepFreeze(options));
}

// A compact picture of the rows: a URL for an item, and the domain with the
// URLs inside for a group.
function shape(rows) {
  return rows.map((row) => row.kind === "entry"
    ? row.entry.url
    : [row.domain, row.open, row.entries.map((member) => member.url)]);
}

test("domainOf drops www., keeps other subdomains apart, and lower-cases the host with no port", () => {
  assert.equal(domainOf("https://en.wikipedia.org/wiki/URL"), "en.wikipedia.org");
  assert.equal(domainOf("https://pt.wikipedia.org/wiki/URL"), "pt.wikipedia.org");
  assert.equal(domainOf("https://WWW.Example.com:8080/x"), "example.com");
  assert.equal(domainOf("https://www2.example.com/x"), "www2.example.com");
  assert.equal(domainOf("not a url"), "not a url");
});

test("two titled entries of a domain stay single and three form a group", () => {
  assert.equal(GROUP_MIN, 3);

  const two = [
    entry("https://a.example/1", 1, "One"),
    entry("https://a.example/2", 2, "Two")
  ];
  assert.deepEqual(view(two), [
    { kind: "entry", entry: two[0], domain: "a.example" },
    { kind: "entry", entry: two[1], domain: "a.example" }
  ]);

  const three = [...two, entry("https://a.example/3", 3, "Three")];
  assert.deepEqual(view(three), [
    { kind: "group", domain: "a.example", entries: three, open: false }
  ]);
});

test("entries without a title stay single, and three of them on one domain form no group", () => {
  const entries = [
    entry("https://a.example/1", 1),
    entry("https://a.example/2", 2),
    entry("https://a.example/3", 3)
  ];
  const rows = view(entries);

  assert.deepEqual(rows, entries.map((untitled) => ({ kind: "entry", entry: untitled })));
  assert.ok(rows.every((row) => !("domain" in row)), "an untitled row has no domain");
});

test("a domain with two titled entries and one untitled forms no group", () => {
  const entries = [
    entry("https://a.example/1", 1, "One"),
    entry("https://a.example/2", 2),
    entry("https://a.example/3", 3, "Three")
  ];

  assert.deepEqual(view(entries), [
    { kind: "entry", entry: entries[0], domain: "a.example" },
    { kind: "entry", entry: entries[1] },
    { kind: "entry", entry: entries[2], domain: "a.example" }
  ]);
});

test("a group sits at its newest entry's position among singles and other groups", () => {
  const entries = [
    entry("https://single.example/1", 1, "Single"),
    entry("https://b.example/1", 2, "B1"),
    entry("https://a.example/1", 3, "A1"),
    entry("https://plain.example/1", 4),
    entry("https://a.example/2", 5, "A2"),
    entry("https://b.example/2", 6, "B2"),
    entry("https://a.example/3", 7, "A3"),
    entry("https://b.example/3", 8, "B3"),
    entry("https://single.example/2", 9, "Single again")
  ];

  assert.deepEqual(shape(view(entries)), [
    "https://single.example/1",
    ["b.example", false, ["https://b.example/1", "https://b.example/2", "https://b.example/3"]],
    ["a.example", false, ["https://a.example/1", "https://a.example/2", "https://a.example/3"]],
    "https://plain.example/1",
    "https://single.example/2"
  ]);
});

test("entries inside a group are newest first, with the entries as given", () => {
  const entries = [
    entry("https://a.example/new", 1, "New"),
    entry("https://other.example/x", 2, "Other"),
    entry("https://www.a.example/middle", 3, "Middle"),
    entry("https://a.example/old", 4, "Old")
  ];
  const [group, other] = view(entries);

  assert.equal(group.kind, "group");
  assert.equal(group.domain, "a.example");
  assert.deepEqual(group.entries, [entries[0], entries[2], entries[3]]);
  assert.equal(group.entries[1], entries[2], "the entry objects themselves, not copies");
  assert.deepEqual(other, { kind: "entry", entry: entries[1], domain: "other.example" });
});

test("reverse turns the rows and the entries inside each group around", () => {
  const entries = [
    entry("https://single.example/1", 1, "Single"),
    entry("https://a.example/1", 2, "A1"),
    entry("https://a.example/2", 3, "A2"),
    entry("https://plain.example/1", 4),
    entry("https://a.example/3", 5, "A3")
  ];

  assert.deepEqual(shape(view(entries, { reverse: true })), [
    "https://plain.example/1",
    ["a.example", false, ["https://a.example/3", "https://a.example/2", "https://a.example/1"]],
    "https://single.example/1"
  ]);
  assert.deepEqual(shape(view(entries, { reverse: false })), [
    "https://single.example/1",
    ["a.example", false, ["https://a.example/1", "https://a.example/2", "https://a.example/3"]],
    "https://plain.example/1"
  ]);
});

test("open follows openDomains", () => {
  const entries = [
    entry("https://a.example/1", 1, "A1"),
    entry("https://b.example/1", 2, "B1"),
    entry("https://a.example/2", 3, "A2"),
    entry("https://b.example/2", 4, "B2"),
    entry("https://a.example/3", 5, "A3"),
    entry("https://b.example/3", 6, "B3")
  ];
  const openDomains = new Set(["b.example", "gone.example"]);

  assert.deepEqual(
    view(entries, { openDomains }).map((row) => [row.domain, row.open]),
    [["a.example", false], ["b.example", true]]
  );
  assert.deepEqual([...openDomains], ["b.example", "gone.example"]);
});

test("an empty history has no rows", () => {
  assert.deepEqual(view([]), []);
  assert.deepEqual(view([], {}), []);
});
