# Clean My Link resolver

The link resolver for [Clean My Link](../README.md): a Cloudflare Worker, written in TypeScript on Hono, that expands short links such as `t.co` and `bit.ly` and reads a page's title and description for the app's history. It implements the contract in [`../contract/README.md`](../contract/README.md) and is tested against the fixtures beside it.

The app works without a resolver, and there is no shared one. Anyone who wants short links expanded runs their own copy of this Worker on their own Cloudflare account and pastes its address into the app's settings. Cloudflare's free plan is enough.

## Host your own

You need a Cloudflare account and Node with npm.

```sh
git clone https://github.com/t-var-s/cleanmylink.git
cd cleanmylink/resolver
npm install
npx wrangler login                                   # authorises Wrangler in the browser, once
npm run deploy                                       # prints the Worker's address
openssl rand -base64 32 | tr '+/' '-_' | tr -d '='   # makes a token
npx wrangler secret put RESOLVER_TOKEN               # paste the token
```

The first deploy asks you to choose a `workers.dev` subdomain if the account has none. The Worker then answers at `https://cleanmylink-resolver.<your-subdomain>.workers.dev/`. Until the secret exists, every request answers `500 misconfigured`.

In the app's settings, paste the address with the token into `Your link resolver`:

```
https://cleanmylink-resolver.<your-subdomain>.workers.dev/?token=<token>
```

The token is the only thing that keeps the resolver yours. Replace it at any time with `npx wrangler secret put RESOLVER_TOKEN`, then save the new address in the app on each device.

What you may want to change in `wrangler.jsonc`:

- **`name`** is the Worker's name on your account and the first label of its address.
- **`RESOLVER_HOSTS`** is the list of short-link hosts the resolver expands.
- **`RESOLVER_ORIGINS`** names the origins allowed to call the resolver. The default is the published app and the local development servers, so it only changes if you also host the app somewhere else.
- **A domain of your own**, if its zone is on Cloudflare, goes in a local configuration so your checkout stays clean. Copy `wrangler.jsonc` to `wrangler.local.jsonc`, which is gitignored, and in the copy turn `workers.dev` off and add the route:

  ```jsonc
  "workers_dev": false,
  "routes": [
    { "pattern": "resolver.example.com", "custom_domain": true }
  ],
  ```

  Deploy it with `npm run deploy:local`, and set the secret with `npx wrangler secret put RESOLVER_TOKEN --config wrangler.local.jsonc`. Cloudflare creates the DNS record and the certificate; a Custom Domain will not replace a DNS record that already exists for that hostname. Keep the same `name` and the secret stays with the Worker. The same file is the place for a host list or origins you would rather not commit.

### Other platforms

This project deploys to Cloudflare Workers and nothing else. The code under `src/` uses Web standard APIs and Hono, and only `src/index.ts` is specific to Workers, so another runtime needs only a small entry file, with a rate limiter of its own or none. It also needs one thing this code does not do: on Workers, Cloudflare's network refuses to connect a Worker to private addresses, and the resolver relies on that. On Node, Deno, Bun, or a host that does not filter outbound connections, you must add the resolved address check the contract describes, or the resolver can be used to reach the network it runs in. The contract's notes on platforms cover the options.

## Privacy

The code logs no link and no token: one line per request with the method, status, the hostname of `url`, the hop count, and the elapsed time, such as `GET 200 bit.ly 2 hops 412 ms`. The exception is Cloudflare itself: the platform sees every request URL, token and link included, and real-time logs through `wrangler tail` show it to the account owner. Cloudflare's invocation logs, which would keep each request as `<method> <URL>`, are switched off in `wrangler.jsonc`.

## Development

```sh
npm install
cp .dev.vars.example .dev.vars   # then set RESOLVER_TOKEN
npm run dev                      # http://localhost:8788/?token=<token>
npm test
npm run typecheck
npm run bench                    # head tokenizer on a 64 KB page
```

`npm run dev` listens on port 8788, so it runs beside the app's fake resolver on 8787 and the Vite dev server on 5173. `.dev.vars` is gitignored.

`npm run typecheck` first writes `worker-configuration.d.ts`, the Workers runtime types for the compatibility date in `wrangler.jsonc`. The file is generated and gitignored. Tests and deploys do not need it.

npm 12 blocks dependency install scripts by default and warns about `esbuild`, `workerd`, and `fsevents`. Wrangler works without them: the platform binaries come from optional dependencies.

## Configuration

Environment variables. The token is a secret, set with `npx wrangler secret put RESOLVER_TOKEN` and, for local development, in `.dev.vars`. The others sit under `vars` in `wrangler.jsonc`.

| Name | Meaning | Default |
|---|---|---|
| `RESOLVER_TOKEN` | the token the client must send; required | none: every request answers `500 misconfigured` |
| `RESOLVER_HOSTS` | comma-separated hosts to list in the manifest | `t.co,bit.ly,vm.tiktok.com,vt.tiktok.com,xhslink.com,xhslink.cn,xhsurl.com,xhsurl.cn` |
| `RESOLVER_ORIGINS` | comma-separated allowed origins for CORS, matched exactly | `https://cleanmylink.viewfromtheweb.com,http://localhost:5173,http://localhost:4173` |
| `RESOLVER_MAX_HOPS` | hop limit | `5` |
| `RESOLVER_HOP_TIMEOUT_MS` | per-hop timeout | `3000` |
| `RESOLVER_TOTAL_TIMEOUT_MS` | chain budget | `8000` |
| `RESOLVER_MAX_BODY_BYTES` | body read cap | `65536` |
| `RESOLVER_CACHE_TTL_S` | result cache lifetime, `0` disables | `3600` |
| `RESOLVER_CACHE_MAX_ENTRIES` | result cache size; the oldest entry goes first | `500` |
| `RESOLVER_USER_AGENT` | outbound `User-Agent` | a desktop Chrome string in `src/config.ts`; refresh it now and then |

`features` in the manifest is derived: `redirects` when `RESOLVER_HOSTS` is non-empty, `meta` always. A value that is set but does not parse, such as a non-numeric timeout or a host with a path, answers `500 misconfigured` rather than falling back to the default. Parsing runs per request and is memoised on the `env` object.

The rate limit is a binding, not an environment variable. `RESOLVER_LIMITER` under `ratelimits` in `wrangler.jsonc` holds the limit, 60, and the period, 60 seconds; both live there and not in `vars`, and the period can only be 10 or 60 seconds. `namespace_id` is a number of your choosing: bindings with the same one on an account share their counters. A local configuration must repeat the block. Without it the resolver runs with no limit.

## Workers notes

- **Outbound safety.** Every hop is checked in code before `fetch`: scheme, ports 80 and 443 only, the reserved hostnames, and literal IP addresses after URL parsing against the contract's blocked ranges, which normalises numeric forms such as `2130706433` and `0x7f.1`. Beyond the contract's list, IPv4-compatible `::/96` and 6to4 `2002::/16` addresses are checked against the IPv4 ranges they embed. **The resolved check is not active**: Workers cannot resolve a name from code, so Cloudflare's network is the control, refusing to connect a Worker to private addresses. A private address reached through DNS therefore fails as a fetch error with `502`, not `403`. DNS over HTTPS from the Worker was considered and rejected: one more round trip per hop, and `fetch` resolves the name again on its own, so it would not stop rebinding. That residual risk is accepted for a single-user service.
- **Token check.** Both tokens are hashed with SHA-256 and the digests compared without an early exit. `crypto.subtle.timingSafeEqual` exists on Workers only, so the core does not use it.
- **Headers.** One middleware of the resolver's own sets the CORS and fixed headers on every response, the error handler's included, rather than `hono/cors`, so a test can pin the exact set on every status.
- **Bodies.** Every response body that is not read is cancelled, and a read stops at the cap and cancels the rest, so no body holds one of the six connections a Worker may have open at once.
- **Timeouts.** The per-hop timeout and the chain budget are combined with `AbortSignal.any`, and also bound the body read.
- **CPU.** The free plan allows 10 ms of CPU per request; waiting on `fetch` does not count. The head tokenizer is a single linear pass over the buffered bytes; `npm run bench` put the worst case, a 64 KB page of meta tags that declares a non-UTF-8 charset and is decoded twice, at about 1 ms on an Apple Silicon Mac.
- **YouTube.** A YouTube page puts its title about 850 KB into 1.4 MB or more, far past the 64 KB cap. For a video, Short, live stream, embed, or playlist on `youtube.com`, `m.`, `music.`, or `youtube-nocookie.com`, the chain asks YouTube's oEmbed endpoint, `https://www.youtube.com/oembed?format=json&url=…`, instead of fetching the page, and answers its title with `siteName` `YouTube` and the `watch?v=` or `playlist?list=` address as `canonical`. `youtu.be` links get there through their redirect to `youtube.com/watch`, which is followed as usual, so a `youtu.be` link logs 2 hops. The oEmbed call shares the timeout of the hop it replaces. A video that cannot be embedded answers `401` there, which costs the meta: `502` for a link that was not expanded, an expansion without `meta` for one that was. Channel pages have no oEmbed and are fetched as usual, which finds no title within the cap.
- **Subrequests.** The free plan allows 50 per request; 5 hops use 5, plus one oEmbed call for YouTube. Workers adds a `CF-Worker` header naming the Worker's zone to every outbound request, so a target site can tell a resolver fetch from a browser whatever the `User-Agent` says.
- **Charsets.** Charset from `Content-Type`, then `<meta charset>` or `<meta http-equiv="content-type">`, then UTF-8; a byte order mark wins over all three. Workers' `TextDecoder` covers the WHATWG encodings, Shift_JIS, GBK, and windows-1252 among them.
- **No `HTMLRewriter`.** The meta and refresh parsers are a small tokenizer that understands tags, quoted attributes, comments, and raw-text elements such as `<script>` and `<style>`, and stops at `</head>`, `<body>`, or the byte cap. Nothing Workers-only appears outside `src/index.ts`; a test enforces it.
- **Cache.** Results are cached in memory, keyed by the exact request URL, `200` answers only. The memory belongs to one isolate, which Cloudflare recycles freely, so a hit is a bonus rather than a promise. The Cache API was not used: it is per data centre, and not worth it for one user.
- **Rate limit.** One token can make the Worker fetch at most 60 links a minute; past that it answers `429 rate-limited`. This bounds a leaked token used as a proxy and a client stuck in a loop. It does not protect the free plan's 100,000 requests a day, since the Worker has already run by the time it refuses, and it does not count requests with a wrong token, which fetch nothing. Only a request that is about to fetch counts, `HEAD` included: `OPTIONS`, a wrong token, the manifest, a bad `url`, and a cached answer are never counted or refused. The key is the token's role, never the token. Cloudflare enforces the limit approximately, so a few more may pass in a minute, and keeps the counters per location, so the limit holds in each data centre rather than across them. A limiter that fails lets the request through and writes `limiter error` to the log: the limit guards against accidents, and must not become a way for the resolver to fail. In a test before this was built, a few requests in the first seconds after the deploy that added the binding answered neither `200` nor `429`, for reasons not captured; wait a little after such a deploy before judging it.

## Code

```
src/index.ts         Workers entry: the rate limit binding, createApp({ limit })
src/app.ts           createApp(deps): config, method, token, CORS, routes, log line
src/config.ts        env parsing and defaults
src/chain.ts         the hop loop and the resolve answer
src/addresses.ts     blocked ranges, hostname rules, literal addresses
src/html.ts          charset, head tokenizer, meta refresh, meta fields
src/youtube.ts       YouTube video and playlist addresses, oEmbed meta
src/extractors/      per-host extractors, by hostname; none yet
src/cache.ts         in-memory cache with TTL and size cap
src/errors.ts        error codes and the JSON error body
test/contract.test.ts  plays every fixture in ../contract/ through the app
test/fixtures/         hand-written pages: other charsets, scripts, the t.co shape
```

`createApp(deps)` takes what tests replace: `fetch`, for the fake upstream, `now`, for the cache and the log line, `log`, and `limit`, the rate limiter, which `src/index.ts` builds from the binding and tests replace with one that answers as they need. The environment arrives per request as Hono's `c.env`, so tests call `app.request(url, init, env)`. Tests run with Vitest in Node and never reach the network. `@cloudflare/vitest-pool-workers`, which runs tests inside workerd, is the addition if a test ever needs the real runtime; none has yet.

The fixtures in `../contract/` are shared with the app, whose own tests play them through the client. A change to the contract, its fixture, and the resolver code that answers it can be one commit. `test/contract.test.ts` keeps a list of pending fixtures and a list of fixtures for optional features to skip, both empty now, and plays `error-rate-limited` with a limiter that refuses.

## Real links

Which listed hosts expand from Cloudflare's network, checked on the author's deployment. A host that never expands from there is removed from `RESOLVER_HOSTS`.

| Host | Result | Checked |
|---|---|---|
| `t.co` | expands | 2026-11-30, through the app |
| `bit.ly` | expands | 2026-11-30, through the app |
| `vm.tiktok.com` | expands | 2026-11-30, through the app, as TikTok share links |
| `vt.tiktok.com` | expands | 2026-11-30, through the app, as TikTok share links |
| `xhslink.com` | expands | 2026-11-30, through the app |
| `xhslink.cn` | not checked separately; same service as `xhslink.com` | |
| `xhsurl.com` | not checked separately; same service as `xhslink.com` | |
| `xhsurl.cn` | not checked separately; same service as `xhslink.com` | |

YouTube titles, which come from oEmbed rather than the page, were checked through the app on 2026-11-30 with a `youtu.be` link.
