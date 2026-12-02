# Clean My Link resolver contract

Version 1. This document and the JSON fixtures beside it are the contract between Clean My Link and a link resolver. They change here first. This repository's own resolver, a Cloudflare Worker in [`../resolver/`](../resolver/README.md), tests against the fixtures in place; a resolver built elsewhere keeps a copy and tests against that. Anyone can build a resolver on the platform of their choice; nothing here requires a particular host or runtime.

## What a resolver does

Clean My Link cleans the link on the user's clipboard with no network request: it unwraps known redirect wrappers, strips tracking parameters and fragments, and applies a few site rules. Two things cannot be done in the browser:

1. Expanding short links with an opaque ID, such as `t.co`, `bit.ly`, `vm.tiktok.com`, or `xhslink.com`. The destination is only known to the shortener, and a cross-origin `fetch` with `redirect: "manual"` returns an opaque response with no `Location` header.
2. Reading a page's meta tags, such as its title, for the app's history list. CORS blocks reading another site's HTML.

A resolver is a small HTTP service that does both. It is optional: the app works without one. The user pastes the resolver's address into the app's settings, and from then on the app sends it links to resolve, after its own offline cleaning, so wrappers are already unwrapped and tracking parameters already stripped when the resolver sees them. There are no accounts and no state per user; the resolver sees a link, fetches it, and answers. Each user is expected to run their own, which is also the main protection against abuse, alongside a token in the address.

## Design decisions

- One opaque endpoint URL, token included, such as `https://resolver.example.net/?token=abc`. The client never builds paths from it. It adds a `url` query parameter and nothing else.
- The token travels in the query string, not a header. A GET with no custom headers is a CORS simple request, so there is no preflight round trip, and the user has only one string to paste.
- The resolver owns the list of hosts it expands and publishes it in a manifest. The client only waits for the resolver on links to those hosts, and writes the offline result at once for every other link, so the list bounds how often the user waits. A host is listed when the resolver knows how to expand it.
- Meta tags are returned for every link, listed or not.
- The resolver always follows redirects, because meta tags live on the final page after the `http` to `https` and trailing-slash hops. It only reports a changed `url` for listed hosts.
- The returned `url` is the final URL before any cleaning. The client cleans it with its own pipeline. The resolver does not strip parameters, so it never has to know which ones carry meaning.
- An expansion that reached a different URL stands even when the final page fails. A captcha or an error status on the destination costs the `meta`, not the expansion.
- Images are excluded: no `og:image`, no favicons. The client's CSP keeps `img-src 'self' data:`, and the user's IP never reaches the linked site.

## Manifest

`GET <endpoint>` with no `url` parameter. Also serves as the health check. A `url` parameter that is present but empty is `400 bad-url`, not the manifest. Responses are JSON with `Content-Type: application/json; charset=utf-8`.

```json
{
  "service": "cleanmylink-resolver",
  "version": 1,
  "features": ["redirects", "meta"],
  "hosts": ["t.co", "bit.ly", "vm.tiktok.com", "vt.tiktok.com", "xhslink.com", "xhslink.cn", "xhsurl.com", "xhsurl.cn"]
}
```

- `service` and `version` are fixed values the client checks before accepting an endpoint. The client refuses a manifest with a different major version.
- `features` lists what the deployment does: `redirects` when it lists any host, `meta` always. A deployment may ship `["meta"]` only.
- `hosts` are exact hostnames, lower case, without port. The client compares `url.hostname` to them exactly. `hosts` only ever holds exact hostnames: suffix or path entries, such as `www.tiktok.com/t/`, would come as a new field beside it, which a version 1 client ignores.
- The manifest requires a valid token like every other request. The client fetches it when the user saves the endpoint, which doubles as the token test, and refreshes it silently on app start.

## Resolve

`GET <endpoint>&url=<percent-encoded absolute URL>`.

```json
{
  "version": 1,
  "url": "https://www.tiktok.com/@user/video/7300000000000000000?_r=1&_t=8kQx",
  "expanded": true,
  "hops": [
    "https://vm.tiktok.com/ZMabc123/",
    "https://www.tiktok.com/@user/video/7300000000000000000?_r=1&_t=8kQx"
  ],
  "meta": {
    "title": "…",
    "description": "…",
    "siteName": "TikTok",
    "canonical": "https://www.tiktok.com/@user/video/7300000000000000000"
  }
}
```

- `url`: the final URL when the requested hostname is listed in `hosts` and the chain was followed; otherwise the requested URL, echoed back unchanged. Always absolute `http` or `https`.
- `expanded`: `true` only when `url` differs from the request because of expansion. Listing a host does not promise expansion; a listed host the resolver could not expand answers `expanded: false` with the request echoed. A chain that reached a different URL and then ended on an error status still counts as expanded.
- `hops`: the chain from the request to the final URL, inclusive, in order. Always present, starting with the requested URL. Informational; the client ignores it.
- `meta`: optional object. Every field is an optional string. Absent means not found. Non-HTML responses, error pages, and responses the resolver could not read give no `meta` key.
- The client ignores unknown fields, so fields can be added without a version bump. Removing or changing the meaning of a field is a version bump.

### Meta fields

| Field | Sources, in order | Cap |
|---|---|---|
| `title` | `og:title`, `twitter:title`, `<title>` | 300 characters |
| `description` | `og:description`, `twitter:description`, `meta[name=description]` | 1000 characters |
| `siteName` | `og:site_name` | 100 characters |
| `canonical` | `link[rel=canonical]`, `og:url` | 2048 characters, must parse as `http` or `https` |

Values are HTML-entity decoded, whitespace collapsed, trimmed, stripped of control characters, then capped. `canonical` is resolved against the final URL when relative. The client applies the same cleaning and caps again, since anything that reaches its history is untrusted.

## Errors

Status codes with a JSON body `{ "error": "<code>", "message": "<text for a log, not for the user>" }`.

| Status | Code | When |
|---|---|---|
| 400 | `bad-url` | `url` empty, not absolute, or not `http`/`https` |
| 401 | `bad-token` | token missing or wrong; also for the manifest |
| 403 | `blocked` | a hop's hostname is a reserved name, a literal reserved address, or resolved to a private, loopback, link-local, or otherwise reserved address |
| 405 | `method` | anything but `GET`, `HEAD`, and `OPTIONS` |
| 413 | `too-large` | the `url` parameter exceeds 8 KB |
| 429 | `rate-limited` | optional, per token |
| 500 | `misconfigured` | the resolver has no token configured, or a configuration value does not parse; answered before the token check, since there is nothing to check against |
| 502 | `upstream` | the target refused, reset, or returned something unusable; the chain exhausted its hops; or it ended on an error status without having expanded |
| 504 | `timeout` | the chain or a body read exceeded its limit |

The client treats every error, and every network failure, identically: the offline result stands, the user sees nothing. Error bodies are for the operator's logs.

Where the platform refuses private addresses below the resolver's code, a hop into a private address may fail as a fetch error and answer `502` rather than `403`. `403` is expected for what the resolver can check itself; see Outbound safety.

## Headers

- `Access-Control-Allow-Origin`: the requesting origin when it is in the resolver's allow list, with `Vary: Origin`. Without a match, no CORS header, and the browser blocks the read. The list holds the app's production origin, `https://cleanmylink.viewfromtheweb.com`, and for development the Vite dev and preview origins, `http://localhost:5173` and `http://localhost:4173`. Origins match exactly, scheme, host, and port included.
- The CORS headers go on every response, including every error status. Without them on a `401`, the browser reports a network error to the client instead of the status, and the client cannot show `The resolver rejected the token.` when the user saves a bad endpoint.
- CORS and the client's Content Security Policy are two separate gates. CORS is this allow list. The client's CSP is a policy its own page enforces on outgoing requests, and it allows `connect-src 'self' https:` so a resolver on any `https` host can be reached. Nothing the resolver does can relax the client's CSP.
- `Access-Control-Allow-Methods: GET` on `OPTIONS`, in case a browser preflights anyway.
- `Cache-Control: no-store` on every response.
- `Content-Type: application/json; charset=utf-8`.
- `X-Content-Type-Options: nosniff`.

## Reference behaviour

A resolver that answers the fixtures is correct. This is the behaviour the fixtures were written from:

1. Configuration: without a token configured, or with a value that does not parse, answer `500 misconfigured`.
2. Method check. `HEAD` answers like `GET` without a body. `OPTIONS` answers the CORS headers.
3. Token check, in constant time, before anything else, the manifest included.
4. Parse `url`. Over 8 KB: `413`. Empty, not absolute, or not `http(s)`: `400`.
5. Decide `listed = hosts.includes(url.hostname.toLowerCase())`.
6. Optionally answer from a cache keyed by the exact request URL.
7. Optionally refuse with `429 rate-limited`. Count per token, and only requests that are about to fetch, so the manifest and a cached answer are never refused.
8. Follow the chain, at most 5 hops:
   1. Check the hop's URL as described under Outbound safety; refuse with `403` on a match.
   2. `fetch` with `redirect: "manual"`, the per-hop timeout and the chain budget, a browser-like `User-Agent`, `Accept: text/html,application/xhtml+xml;q=0.9,*/*;q=0.8`, and `Accept-Language: en`.
   3. On `3xx` with `Location`: resolve the `Location` against the current URL, require `http(s)`, append, continue. A `3xx` without `Location` is handled as in 8.6.
   4. On `2xx` HTML: read at most 64 KB of body. If a per-host extractor exists for this hostname, run it; if it yields a URL, append, continue. Otherwise look for `<meta http-equiv="refresh">` with a URL inside the read bytes; if found, append, continue. Otherwise this is the final page.
   5. On `2xx` non-HTML: final, no meta.
   6. On any other status, the chain ends there. When the host is listed and the chain already reached a URL different from the request, answer `200` with that URL, `expanded: true`, and no `meta`. Otherwise `502`.
9. Parse meta from the final page's bytes: decode with the charset from `Content-Type`, then from a `<meta charset>` in the read bytes, then UTF-8; stop at `</head>` or the byte cap.
10. Build the answer: `url` is the final URL when `listed`, else the request; `expanded` accordingly; `hops`; `meta`.
11. Cache only `200` answers, if caching at all.

Suggested limits: 5 hops, 3 seconds per hop, 8 seconds for the chain, 64 KB per body read. A chain that exhausts its hops answers `502` rather than guessing, and a timeout answers `504`: in both cases the last URL might have led further. An error status carries no further `Location`, so it ends the chain whatever it says.

The client waits 3 seconds before it writes the offline result to the clipboard, and keeps the request open for 10 seconds to collect `meta` for its history. An answer that takes longer than 3 seconds is therefore never expanded on the user's clipboard, only titled in history. A resolver that wants the awaited path to succeed more often lowers its per-hop timeout rather than raising it; a result cache makes the second request for the same link instant.

## Outbound safety

The token stops the endpoint from becoming a free proxy. The redirect chain is the larger risk: a listed `bit.ly` link can redirect to `http://169.254.169.254/latest/meta-data/` or `http://10.0.0.1/admin`. The host list only protects the first hop, so every hop is checked.

Blocked address ranges:

- IPv4: `0.0.0.0/8`, `10.0.0.0/8`, `100.64.0.0/10`, `127.0.0.0/8`, `169.254.0.0/16`, `172.16.0.0/12`, `192.0.0.0/24`, `192.0.2.0/24`, `192.168.0.0/16`, `198.18.0.0/15`, `198.51.100.0/24`, `203.0.113.0/24`, `224.0.0.0/4`, `240.0.0.0/4`, `255.255.255.255/32`
- IPv6: `::/128`, `::1/128`, `::ffff:0:0/96` (check the mapped IPv4 against the list above), `64:ff9b::/96` (same), `fc00::/7`, `fe80::/10`, `ff00::/8`, `2001:db8::/32`
- Hostnames: `localhost`, anything ending in `.localhost`, `.local`, `.internal`, `.home.arpa`, and bare hostnames without a dot.

The checks come in two parts:

- Static: scheme, port, the hostname rules, and a literal IP address in the URL against the ranges. These need nothing but `URL` and run on every platform. The WHATWG URL parser normalises numeric host forms such as `http://2130706433/` and `http://0x7f.1/` to dotted IPv4 and brackets IPv6, so the check runs on `url.hostname` after parsing.
- Resolved: every address the hostname resolves to, against the ranges, before connecting. This needs DNS from code. Where the platform cannot resolve names separately, as in a Workers-style isolate, the platform's own outbound filter is the control, and the resolver's documentation says the resolved check is not active there.

Other rules:

- `http` and `https` only, at every hop. `Location` values with other schemes end the chain with `502`.
- Ports other than 80 and 443 are refused. Shorteners do not use them, and allowing them widens what the resolver can probe.
- DNS rebinding: resolve once and connect to the checked address, where the platform allows pinning. Where it does not, the residual risk is accepted for a self-hosted single-user service and stated in the resolver's documentation.

## Privacy

- The resolver sees every link the app sends it. Its logs must not record the full request URL, which carries the token and the link. Log the method, status, the hostname of `url`, the hop count, and the elapsed time; never the query string.
- Where the platform keeps request logs of its own, the resolver's documentation says so.
- Rate limiting is optional. If present, it is per token and generous; the token is already the gate.

## Per-host extractors

Some hosts serve an interstitial page instead of a redirect. A per-host extractor is a function from the page's buffered HTML to a URL or nothing, keyed by hostname. `lnkd.in` is the first candidate. A host that needs one is listed only once the resolver has it.

## Example redirects

Hosts a resolver might list, with what their destinations look like. The third column is why expansion matters: the destination needs cleaning afterwards, or carries a parameter the client must keep. The resolver does not do that cleaning; the client does.

| Short link | Expands to | Note |
|---|---|---|
| `https://vm.tiktok.com/ZMabc123/` | `https://www.tiktok.com/@user/video/7300…?_r=1&_t=8kQx&is_from_webapp=1&sender_device=pc` | `vt.tiktok.com` and `www.tiktok.com/t/ZT…` are the same scheme. The `/t/` form is host plus path, which the version 1 manifest cannot express; `vm.` and `vt.` cover most shares. Plain 301s. |
| `https://xhslink.com/a/abc123` | `https://www.xiaohongshu.com/explore/65f…?xsec_token=AB…&xsec_source=pc_share` | RedNote. `xsec_token` is required for the note to load, so the client keeps it. `xhslink.cn`, `xhsurl.com`, and `xhsurl.cn` are variants. Serves a 302. |
| `https://t.co/AbC123` | the tweet, article, or site the tweet linked | Serves a 301 to some user agents and an HTML page with a `<meta http-equiv="refresh">` to others. Send a browser-like `User-Agent` and handle both. |
| `https://bit.ly/3abc` | anything | Plain 301. Bitly custom domains such as `nyti.ms` are separate hosts to list. |
| `https://lnkd.in/eAbC123` | a LinkedIn interstitial page, then the destination | The warning page carries the destination in its HTML, not in a redirect. Needs a per-host extractor or stays `expanded: false`. |
| `https://amzn.to/3abc` | `https://www.amazon.com/dp/B0…?ref_=cm_sw_r_…&tag=…` | Amazon serves captchas to many datacenter IPs. When the captcha comes from `www.amazon.com` after the redirect, the expansion stands without `meta`; when `amzn.to` itself refuses, the answer is `expanded: false` or `502`. |
| `https://youtu.be/abc123?si=xyz` | not listed | The client already handles it offline. A resolver only lists hosts the client cannot handle. |

## Platform notes

Checked on 2026-10-10 and 2026-11-01. Any platform that runs an HTTP service with outbound `fetch` will do; these are the ones considered.

- **Cloudflare Workers** has a free tier and cannot reach private networks, which covers the resolved check. The free plan allows 10 ms of CPU per request, which waiting on the network does not count against, and 50 outbound requests per request. Its `TextDecoder` covers Shift_JIS, GBK, and windows-1252 among the WHATWG encodings. It adds a `CF-Worker` header to outbound requests, so a target site can tell a resolver fetch from a browser. Request logs that record the full URL can be switched off with `observability.logs.invocation_logs = false`; real-time logs through `wrangler tail` still show it to the account owner.
- **workerd** runs standalone, configured with a Cap'n Proto text file. Its `network` service with `allow = ["public"]` and `deny = ["private"]` blocks private addresses below the JavaScript layer, and the configuration must set it. Its README warns it is not a sandbox against implementation bugs on its own; a resolver runs only its own code.
- **Node in a container** is the option for anyone with a VPS. The resolved check runs fully there, with `dns.promises.lookup`. Run as a non-root user with no writable filesystem.
- **Deno** was acquired by Cloudflare on 2026-10-09; the runtime gets one more year of fixes. Fine for local development, not as a deployment story.
- **bunny.net Edge Scripting** runs scripts on Deno, with 50 subrequests per request, no free tier, and a small monthly floor. It does not document private-network blocking, so the static and resolved checks in code would be the only protection.
- Amazon and some shorteners serve captchas to datacenter IPs. Expect `amzn.to` to fail from some providers.

workerd, `config.capnp`:

```capnp
using Workerd = import "/workerd/workerd.capnp";

const config :Workerd.Config = (
  services = [
    (name = "resolver", worker = .resolver),
    (name = "internet", network = (allow = ["public"], deny = ["private"]))
  ],
  sockets = [(name = "http", address = "*:8080", http = (), service = "resolver")]
);

const resolver :Workerd.Worker = (
  modules = [(name = "entry.js", esModule = embed "entry.js")],
  compatibilityDate = "2026-10-01",
  globalOutbound = "internet",
  bindings = [(name = "RESOLVER_TOKEN", fromEnvironment = "RESOLVER_TOKEN")]
);
```

## Possible additions

Each of these can come later without a version bump, because the client ignores unknown fields and headers:

- An `ETag` on the manifest, so the client can skip a download on app start.
- Each hop's status code, as a new field beside `hops`; changing `hops` itself from strings to objects would be a version bump.
- Suffix or path entries for listed links, as a new field beside `hosts`.

## Fixtures

One JSON file per case. The client's `test/resolver.test.js` plays every file through `src/resolver.js`, and `scripts/fake-resolver.mjs` serves them for development; a resolver plays them through its own code with a fake upstream, as `resolver/test/contract.test.ts` does.

Shape:

```json
{
  "name": "listed-plain-301",
  "note": "free text for the reader",
  "request": { "url": "https://bit.ly/3abc" },
  "upstream": [ { "url": "…", "status": 301, "headers": { "location": "…" }, "body": "" } ],
  "response": { "status": 200, "body": { "version": 1, "url": "…", "expanded": true, "hops": ["…", "…"], "meta": {} } }
}
```

- `request.url` is the value of the `url` query parameter. `null` means no `url` parameter: the manifest request. `""` is a present but empty parameter, which is `400 bad-url`.
- `request.token` and `request.method` appear only on the error cases that need them. The client always sends `GET` with the token it was given.
- `upstream` is the recorded chain the fake upstream serves, keyed by URL. The client ignores it. `delayMs` on an entry tells the fake upstream to wait before answering.
- `response` is what the resolver answers. The client reads `status` and `body` and nothing else.
- `note` is for the reader. Everything else in a file is part of the contract.
- `500 misconfigured` has no fixture: the shape cannot describe a resolver's configuration, and the client treats it like any error.
- `error-rate-limited` describes an optional feature; a resolver without rate limiting skips it.
