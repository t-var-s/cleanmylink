// The head tokenizer, `<meta http-equiv="refresh">`, and the meta fields.
//
// One linear pass over the buffered bytes, already capped by the chain. It
// understands tags, quoted attributes, comments, and raw-text elements such as
// `<script>` and `<style>`, whose contents it skips, and stops at `</head>`,
// `<body>`, or the end of the buffer. It is not an HTML parser and does not try
// to be one: it keeps the core free of Workers-only APIs such as HTMLRewriter
// and fits the free plan's 10 ms of CPU per request.

import { decodeHTML, decodeHTMLAttribute } from "entities";

export type Attributes = Record<string, string>;

export interface Head {
  // Raw text of the first complete <title>, entities not yet decoded.
  title: string | null;
  metas: Attributes[];
  links: Attributes[];
}

export interface Page extends Head {
  encoding: string;
  // The whole buffered page, decoded, for per-host extractors.
  text: string;
}

export interface Meta {
  title?: string;
  description?: string;
  siteName?: string;
  canonical?: string;
}

export const META_CAPS = {
  title: 300,
  description: 1000,
  siteName: 100,
  canonical: 2048,
} as const;

// Decodes the bytes with the charset from Content-Type, then from a
// `<meta charset>` in the bytes, then UTF-8, and tokenizes the head. A byte
// order mark wins over all three, as it does in browsers.
export function readPage(bytes: Uint8Array, contentType: string | null): Page {
  const bom = sniffBom(bytes);
  const declared = bom ?? encodingFor(charsetFromContentType(contentType));
  if (declared !== null) {
    const text = decode(bytes, declared);
    return { ...tokenizeHead(text), encoding: declared, text };
  }
  // The tag syntax is ASCII, so a first pass as UTF-8 finds a <meta charset>
  // whatever the real encoding is; only a page that declares another
  // encoding is decoded and tokenized a second time.
  const utf8 = decode(bytes, "utf-8");
  const asUtf8 = tokenizeHead(utf8);
  const fromMeta = encodingFor(charsetFromHead(asUtf8));
  if (fromMeta === null || fromMeta === "utf-8") {
    return { ...asUtf8, encoding: "utf-8", text: utf8 };
  }
  const text = decode(bytes, fromMeta);
  return { ...tokenizeHead(text), encoding: fromMeta, text };
}

function sniffBom(bytes: Uint8Array): string | null {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return "utf-8";
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return "utf-16be";
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return "utf-16le";
  return null;
}

function decode(bytes: Uint8Array, encoding: string): string {
  return new TextDecoder(encoding).decode(bytes);
}

// The canonical name of a supported encoding label, or null. A UTF-16 label
// in a page that has no byte order mark is read as UTF-8, as browsers do.
export function encodingFor(label: string | null): string | null {
  if (label === null) return null;
  let encoding: string;
  try {
    encoding = new TextDecoder(label.trim()).encoding;
  } catch {
    return null;
  }
  return encoding.startsWith("utf-16") ? "utf-8" : encoding;
}

export function charsetFromContentType(contentType: string | null): string | null {
  if (contentType === null) return null;
  const match = /;\s*charset\s*=\s*("?)([^";\s]+)\1/i.exec(contentType);
  return match ? match[2]! : null;
}

function charsetFromHead(head: Head): string | null {
  for (const meta of head.metas) {
    if (meta.charset !== undefined && meta.charset.trim() !== "") return meta.charset;
    if (meta["http-equiv"]?.trim().toLowerCase() === "content-type" && meta.content !== undefined) {
      const charset = /charset\s*=\s*["']?([^"';\s]+)/i.exec(meta.content);
      if (charset !== null) return charset[1]!;
    }
  }
  return null;
}

// Elements whose contents are text, not markup, and are skipped whole.
const RAW_TEXT = new Set(["script", "style", "textarea", "xmp", "iframe", "noembed", "noframes", "plaintext"]);

const closers = new Map<string, RegExp>();
function closerFor(name: string): RegExp {
  let pattern = closers.get(name);
  if (!pattern) {
    pattern = new RegExp(`</${name}[\\s/>]`, "gi");
    closers.set(name, pattern);
  }
  return pattern;
}

export function tokenizeHead(source: string): Head {
  const head: Head = { title: null, metas: [], links: [] };
  const n = source.length;
  let i = 0;
  while (i < n) {
    const lt = source.indexOf("<", i);
    if (lt === -1 || lt + 1 >= n) break;
    const next = source.charCodeAt(lt + 1);

    if (next === 0x21 /* ! */) {
      if (source.startsWith("<!--", lt)) {
        const end = source.indexOf("-->", lt + 4);
        if (end === -1) break;
        i = end + 3;
      } else {
        const end = source.indexOf(">", lt + 2);
        if (end === -1) break;
        i = end + 1;
      }
      continue;
    }

    if (next === 0x3f /* ? */) {
      const end = source.indexOf(">", lt + 2);
      if (end === -1) break;
      i = end + 1;
      continue;
    }

    if (next === 0x2f /* / */) {
      const nameEnd = scanName(source, lt + 2);
      const name = source.slice(lt + 2, nameEnd).toLowerCase();
      if (name === "head") break;
      const end = source.indexOf(">", nameEnd);
      if (end === -1) break;
      i = end + 1;
      continue;
    }

    if (!isAsciiAlpha(next)) {
      i = lt + 1;
      continue;
    }

    const nameEnd = scanName(source, lt + 1);
    const name = source.slice(lt + 1, nameEnd).toLowerCase();
    if (name === "body") break;
    const keep = name === "meta" || name === "link";
    const tag = scanAttributes(source, nameEnd, keep);
    if (tag === null) break; // the buffer ends inside the tag
    i = tag.end;

    if (keep) {
      (name === "meta" ? head.metas : head.links).push(tag.attributes);
    } else if (name === "title" || RAW_TEXT.has(name)) {
      const closer = closerFor(name);
      closer.lastIndex = i;
      const close = closer.exec(source);
      if (close === null) break; // the buffer ends inside the element
      if (name === "title" && head.title === null) head.title = source.slice(i, close.index);
      const end = source.indexOf(">", close.index);
      if (end === -1) break;
      i = end + 1;
    }
  }
  return head;
}

function isAsciiAlpha(code: number): boolean {
  return (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a);
}

function isSpace(code: number): boolean {
  return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0c || code === 0x0d;
}

// End of a tag or attribute name: whitespace, `/`, `>`, or the end.
function scanName(source: string, start: number): number {
  let j = start;
  while (j < source.length) {
    const code = source.charCodeAt(j);
    if (isSpace(code) || code === 0x2f || code === 0x3e) break;
    j++;
  }
  return j;
}

function scanAttributes(
  source: string,
  start: number,
  keep: boolean,
): { attributes: Attributes; end: number } | null {
  const attributes: Attributes = {};
  const n = source.length;
  let j = start;
  for (;;) {
    while (j < n && (isSpace(source.charCodeAt(j)) || source.charCodeAt(j) === 0x2f)) j++;
    if (j >= n) return null;
    if (source.charCodeAt(j) === 0x3e /* > */) return { attributes, end: j + 1 };

    // An attribute name may start with `=`; it then belongs to the name.
    const nameStart = j;
    j++;
    while (j < n) {
      const code = source.charCodeAt(j);
      if (isSpace(code) || code === 0x2f || code === 0x3e || code === 0x3d) break;
      j++;
    }
    const nameEnd = j;
    while (j < n && isSpace(source.charCodeAt(j))) j++;

    let value = "";
    if (j < n && source.charCodeAt(j) === 0x3d /* = */) {
      j++;
      while (j < n && isSpace(source.charCodeAt(j))) j++;
      if (j >= n) return null;
      const quote = source.charCodeAt(j);
      if (quote === 0x22 || quote === 0x27) {
        const close = source.indexOf(quote === 0x22 ? '"' : "'", j + 1);
        if (close === -1) return null;
        value = source.slice(j + 1, close);
        j = close + 1;
      } else {
        const valueStart = j;
        while (j < n && !isSpace(source.charCodeAt(j)) && source.charCodeAt(j) !== 0x3e) j++;
        value = source.slice(valueStart, j);
      }
    }

    if (keep) {
      const name = source.slice(nameStart, nameEnd).toLowerCase();
      if (!(name in attributes)) attributes[name] = decodeHTMLAttribute(value);
    }
  }
}

// The URL of the first `<meta http-equiv="refresh">` that names one, resolved
// against the page's URL; null when there is none, when it does not parse,
// or when it is not http(s).
export function findRefresh(head: Head, base: URL): URL | null {
  for (const meta of head.metas) {
    if (meta["http-equiv"]?.trim().toLowerCase() !== "refresh") continue;
    if (meta.content === undefined) continue;
    const target = refreshTarget(meta.content);
    if (target === null) continue;
    try {
      const url = new URL(target, base);
      return url.protocol === "http:" || url.protocol === "https:" ? url : null;
    } catch {
      return null;
    }
  }
  return null;
}

// The URL part of a refresh value such as `0;URL=https://…`, `0; url='…'`,
// `5, https://…`, or `0;https://…`, after the HTML specification's parsing.
export function refreshTarget(content: string): string | null {
  let rest = content.replace(/^[\s]+/, "");
  const delay = /^[\d.]*/.exec(rest)![0];
  if (delay === "") return null;
  rest = rest.slice(delay.length).replace(/^\s+/, "");
  if (rest.startsWith(";") || rest.startsWith(",")) rest = rest.slice(1).replace(/^\s+/, "");
  else if (rest !== "") return null;
  const prefix = /^url\s*=\s*/i.exec(rest);
  if (prefix) rest = rest.slice(prefix[0].length);
  const quote = rest[0];
  if (quote === '"' || quote === "'") {
    const close = rest.indexOf(quote, 1);
    rest = close === -1 ? rest.slice(1) : rest.slice(1, close);
  }
  rest = rest.trim();
  return rest === "" ? null : rest;
}

// C0 and C1 control characters, after the whitespace among them has been
// collapsed to spaces. Same cleaning as the client's.
const CONTROL = /[\u0000-\u001F\u007F-\u009F]/g;

export function cleanText(value: string, cap: number): string | null {
  const cleaned = value.replace(/\s+/g, " ").replace(CONTROL, "").trim();
  if (cleaned === "") return null;
  if (cleaned.length <= cap) return cleaned;
  const characters = Array.from(cleaned);
  if (characters.length <= cap) return cleaned;
  return characters.slice(0, cap).join("").trim() || null;
}

const META_KEYS = new Set([
  "og:title",
  "twitter:title",
  "og:description",
  "twitter:description",
  "description",
  "og:site_name",
  "og:url",
]);

export function extractMeta(head: Head, base: URL): Meta {
  // The first non-empty content per key, from `property` or `name`.
  const found = new Map<string, string>();
  for (const meta of head.metas) {
    if (meta.content === undefined) continue;
    for (const attribute of [meta.property, meta.name]) {
      const key = attribute?.trim().toLowerCase();
      if (key === undefined || !META_KEYS.has(key) || found.has(key)) continue;
      if (cleanText(meta.content, Number.MAX_SAFE_INTEGER) !== null) found.set(key, meta.content);
    }
  }

  const first = (cap: number, ...values: Array<string | null | undefined>): string | undefined => {
    for (const value of values) {
      if (value === null || value === undefined) continue;
      const cleaned = cleanText(value, cap);
      if (cleaned !== null) return cleaned;
    }
    return undefined;
  };

  const meta: Meta = {};
  const title = first(
    META_CAPS.title,
    found.get("og:title"),
    found.get("twitter:title"),
    head.title === null ? null : decodeHTML(head.title),
  );
  if (title !== undefined) meta.title = title;
  const description = first(
    META_CAPS.description,
    found.get("og:description"),
    found.get("twitter:description"),
    found.get("description"),
  );
  if (description !== undefined) meta.description = description;
  const siteName = first(META_CAPS.siteName, found.get("og:site_name"));
  if (siteName !== undefined) meta.siteName = siteName;

  const canonicalLinks = head.links
    .filter((link) => link.rel?.toLowerCase().split(/\s+/).includes("canonical"))
    .map((link) => link.href);
  for (const candidate of [...canonicalLinks, found.get("og:url")]) {
    const canonical = canonicalUrl(candidate, base);
    if (canonical !== null) {
      meta.canonical = canonical;
      break;
    }
  }
  return meta;
}

function canonicalUrl(value: string | undefined, base: URL): string | null {
  if (value === undefined) return null;
  const cleaned = cleanText(value, Number.MAX_SAFE_INTEGER);
  if (cleaned === null) return null;
  try {
    const url = new URL(cleaned, base);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.href.length <= META_CAPS.canonical ? url.href : null;
  } catch {
    return null;
  }
}
