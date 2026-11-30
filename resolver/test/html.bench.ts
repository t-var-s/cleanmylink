// The head tokenizer on a 64 KB page, against the free plan's 10 ms of CPU per
// request. A figure to watch, not a failing test: `npm run bench`.

import { test } from "vitest";
import { extractMeta, readPage } from "../src/html";

const base = new URL("https://www.example.com/");
const CAP = 65536;

function fill(head: string, unit: string): Uint8Array {
  const bytes = new TextEncoder().encode(head + unit.repeat(Math.ceil(CAP / unit.length)));
  return bytes.subarray(0, CAP);
}

// A head that never ends inside the cap: every byte is tokenized.
const metaHeavy = fill(
  '<!doctype html><html><head><meta charset="utf-8"><title>Bench</title>',
  '<meta property="og:title" content="A title with &amp; entities &#x2014; and more"><link rel="preload" href="/a.js">',
);
const scriptHeavy = fill(
  "<!doctype html><html><head><title>Bench</title><script>",
  "var a = '<div>' + b < c && d > e; // </scrip t> not a close\n",
);
const commentHeavy = fill("<!doctype html><html><head><title>Bench</title><!--", "x".repeat(64));
const latin1 = fill('<head><meta charset="iso-8859-1"><title>Café</title>', '<meta name="x" content="y">');

test("head tokenizer on a 64 KB page", async ({ bench }) => {
  await bench.compare(
    bench("meta and link tags", () => {
      extractMeta(readPage(metaHeavy, "text/html; charset=utf-8"), base);
    }),
    bench("inline script", () => {
      extractMeta(readPage(scriptHeavy, "text/html; charset=utf-8"), base);
    }),
    bench("one long comment", () => {
      extractMeta(readPage(commentHeavy, "text/html; charset=utf-8"), base);
    }),
    bench("<meta charset> found, decoded twice", () => {
      extractMeta(readPage(latin1, "text/html"), base);
    }),
  );
});
