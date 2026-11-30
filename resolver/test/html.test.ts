// Charset handling, entity decoding, a truncated head, refresh forms, and the
// meta field sources and cleaning.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  charsetFromContentType,
  cleanText,
  extractMeta,
  findRefresh,
  readPage,
  refreshTarget,
  tokenizeHead,
} from "../src/html";

const fixture = (name: string) => new Uint8Array(readFileSync(join(import.meta.dirname, "fixtures", name)));
const utf8 = (text: string) => new TextEncoder().encode(text);
const base = new URL("https://www.example.com/articles/one");
const metaOf = (html: string, contentType: string | null = "text/html; charset=utf-8") =>
  extractMeta(readPage(utf8(html), contentType), base);

describe("charset", () => {
  it("prefers the Content-Type charset over <meta charset>", () => {
    const bytes = new Uint8Array([...utf8('<head><meta charset="utf-8"><title>Caf'), 0xe9, ...utf8("</title></head>")]);
    const page = readPage(bytes, "text/html; charset=ISO-8859-1");
    expect(page.encoding).toBe("windows-1252");
    expect(extractMeta(page, base).title).toBe("Café");
  });

  it("falls back to <meta charset>, then UTF-8", () => {
    const latin = new Uint8Array([...utf8('<head><meta charset="latin1"><title>Caf'), 0xe9, ...utf8("</title></head>")]);
    expect(extractMeta(readPage(latin, "text/html"), base).title).toBe("Café");
    const plain = utf8("<head><title>Café</title></head>");
    expect(readPage(plain, "text/html").encoding).toBe("utf-8");
    expect(extractMeta(readPage(plain, null), base).title).toBe("Café");
  });

  it("reads the charset from <meta http-equiv=content-type>", () => {
    const page = readPage(fixture("shift-jis.html"), "text/html");
    expect(page.encoding).toBe("shift_jis");
    expect(extractMeta(page, base)).toEqual({ title: "日本語のページ ― テスト", description: "これは説明です。" });
  });

  it("decodes GBK and windows-1252", () => {
    expect(extractMeta(readPage(fixture("gbk.html"), "text/html"), base)).toEqual({
      title: "中文网页标题",
      siteName: "示例网站",
    });
    expect(extractMeta(readPage(fixture("windows-1252.html"), "text/html"), base).title).toBe(
      "“Smart quotes” — and a € sign",
    );
  });

  it("ignores an unknown charset label", () => {
    const page = readPage(utf8("<head><title>Café</title></head>"), "text/html; charset=x-made-up");
    expect(page.encoding).toBe("utf-8");
    expect(extractMeta(page, base).title).toBe("Café");
  });

  it("reads a UTF-16 label without a byte order mark as UTF-8", () => {
    const page = readPage(utf8('<head><meta charset="utf-16"><title>Café</title></head>'), "text/html");
    expect(page.encoding).toBe("utf-8");
    expect(extractMeta(page, base).title).toBe("Café");
  });

  it("lets a byte order mark win", () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...utf8("<head><title>Café</title></head>")]);
    expect(extractMeta(readPage(bytes, "text/html; charset=windows-1252"), base).title).toBe("Café");
  });

  it("parses Content-Type charset parameters", () => {
    expect(charsetFromContentType("text/html; charset=UTF-8")).toBe("UTF-8");
    expect(charsetFromContentType('text/html;charset="shift_jis"')).toBe("shift_jis");
    expect(charsetFromContentType("text/html")).toBeNull();
    expect(charsetFromContentType(null)).toBeNull();
  });
});

describe("tokenizer", () => {
  it("skips scripts, styles, and comments, and stops at </head>", () => {
    const meta = extractMeta(readPage(fixture("script-heavy.html"), "text/html"), base);
    expect(meta).toEqual({
      title: "The real title spans lines",
      description: "Fish & chips — \"quoted\" 'single' 🐟",
      siteName: "Unquoted",
      canonical: "https://www.example.com/canonical/page?id=1#top",
    });
  });

  it("stops at <body> when </head> is missing", () => {
    const head = tokenizeHead('<html><title>Head</title><body><meta property="og:title" content="Body">');
    expect(head.metas).toEqual([]);
    expect(head.title).toBe("Head");
  });

  it("keeps what came before a head cut short", () => {
    const cut = '<head><title>Seen</title><meta property="og:description" content="Cut';
    expect(metaOf(cut)).toEqual({ title: "Seen" });
    expect(metaOf("<head><title>Cut inside the ti")).toEqual({});
    expect(metaOf("<head><!-- a comment that never ends <title>x</title>")).toEqual({});
    expect(metaOf("<head><script>never ends <title>x</title>")).toEqual({});
  });

  it("takes the first <title> and decodes its entities", () => {
    expect(metaOf("<title>First &amp; best</title><title>Second</title>").title).toBe("First & best");
    expect(metaOf("<TITLE>Upper</TITLE >").title).toBe("Upper");
  });

  it("reads attributes in every quoting style, first one wins", () => {
    const head = tokenizeHead(`<meta name=description content='single "quoted"' content="ignored"><meta/name="x"/content=y />`);
    expect(head.metas).toEqual([{ name: "description", content: 'single "quoted"' }, { name: "x", content: "y" }]);
  });

  it("does not end a tag at a > inside quotes", () => {
    const head = tokenizeHead('<meta content="a > b" name="description"><title>t</title>');
    expect(head.metas).toEqual([{ content: "a > b", name: "description" }]);
    expect(head.title).toBe("t");
  });

  it("reads the t.co interstitial shape", () => {
    const page = readPage(fixture("tco-interstitial.html"), "text/html; charset=utf-8");
    expect(findRefresh(page, new URL("https://t.co/AbC123"))?.href).toBe("https://example.org/posts/9?utm_campaign=tw");
  });
});

describe("meta refresh", () => {
  it.each([
    ["0;URL=https://example.org/a", "https://example.org/a"],
    ["0; url=https://example.org/a", "https://example.org/a"],
    ["0;url='https://example.org/a'", "https://example.org/a"],
    ['0; URL="https://example.org/a"', "https://example.org/a"],
    ["5, https://example.org/a", "https://example.org/a"],
    ["0;https://example.org/a", "https://example.org/a"],
    ["  0.5 ; URL = https://example.org/a  ", "https://example.org/a"],
    ["0", null],
    ["300", null],
    ["url=https://example.org/a", null],
    ["0 https://example.org/a", null],
    ["", null],
  ])("reads %j as %j", (content, expected) => {
    expect(refreshTarget(content)).toBe(expected);
  });

  it("resolves a relative target against the page", () => {
    const page = readPage(utf8('<meta http-equiv="Refresh" content="0;URL=/next">'), "text/html");
    expect(findRefresh(page, base)?.href).toBe("https://www.example.com/next");
  });

  it("ignores targets that are not http or https", () => {
    const page = readPage(utf8('<meta http-equiv="refresh" content="0;url=javascript:alert(1)">'), "text/html");
    expect(findRefresh(page, base)).toBeNull();
  });

  it("ignores a refresh without a URL", () => {
    expect(findRefresh(readPage(utf8('<meta http-equiv="refresh" content="30">'), "text/html"), base)).toBeNull();
  });
});

describe("meta fields", () => {
  it("takes each field from its sources in order", () => {
    expect(
      metaOf(`<title>T</title><meta name="twitter:title" content="TW"><meta property="og:title" content="OG">
        <meta name="description" content="D"><meta name="twitter:description" content="TWD">`),
    ).toEqual({ title: "OG", description: "TWD" });
    expect(metaOf(`<title>T</title><meta name="twitter:title" content="TW"><meta name="description" content="D">`)).toEqual({
      title: "TW",
      description: "D",
    });
  });

  it("falls through empty sources", () => {
    expect(metaOf(`<meta property="og:title" content="   "><title>Fallback</title>`).title).toBe("Fallback");
  });

  it("accepts og: keys in name and twitter: keys in property", () => {
    expect(metaOf(`<meta name="og:title" content="A"><meta property="twitter:description" content="B">`)).toEqual({
      title: "A",
      description: "B",
    });
  });

  it("caps each field by code point", () => {
    const long = "🐟".repeat(400);
    const meta = metaOf(`<title>${long}</title><meta name="description" content="${"d".repeat(1200)}">
      <meta property="og:site_name" content="${"s".repeat(150)}">`);
    expect(Array.from(meta.title!).length).toBe(300);
    expect(meta.description!.length).toBe(1000);
    expect(meta.siteName!.length).toBe(100);
  });

  it("strips control characters and collapses whitespace", () => {
    expect(metaOf("<title>\u0007 Bell\u0000 \n\t and\u0085 more  </title>").title).toBe("Bell and more");
  });

  it("resolves canonical, requires http(s), and drops a URL over the cap", () => {
    expect(metaOf('<link rel="canonical" href="/x">').canonical).toBe("https://www.example.com/x");
    expect(metaOf('<link rel="canonical" href="javascript:alert(1)"><meta property="og:url" content="/og">').canonical).toBe(
      "https://www.example.com/og",
    );
    expect(metaOf(`<link rel="canonical" href="/${"a".repeat(2100)}">`).canonical).toBeUndefined();
    expect(metaOf('<link rel="canonical" href="http://[bad">').canonical).toBeUndefined();
  });

  it("gives an empty object for a page without any", () => {
    expect(metaOf("<html><head></head><body>Hello</body></html>")).toEqual({});
  });

  it("cleans like the client", () => {
    expect(cleanText("  a \u0001 b  ", 10)).toBe("a  b");
    expect(cleanText("abcdef", 3)).toBe("abc");
    expect(cleanText("ab cdef", 3)).toBe("ab");
    expect(cleanText(" \n ", 3)).toBeNull();
  });
});
