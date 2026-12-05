## Current architecture

This repository holds two things: a static client-side app with a Vite build step, and in [`../resolver/`](../resolver) the optional link resolver, a Cloudflare Worker that anyone can deploy on their own account. The app has no backend of its own and works without a resolver. The app's source runtime remains plain HTML, CSS, and browser JavaScript; Vite bundles the browser entry and writes the deployable site to `dist/`.

The oldest browser the app is written for is Safari 17.4, of March 2024, decided on 2026-12-04 with no framework and no TypeScript. Vite lowers syntax to its build target and adds no missing functions, so a built-in method is used only when Safari 17.4 has it: `Map.groupBy()`, `toReversed()`, and `Set.prototype.intersection()` are, and iterator helpers, which came with 18.4, are not. The reasons are in [`plans/frontend_framework.md`](plans/frontend_framework.md) under Decided for now.

Verified on April 15, 2026:

- `npm test` passes
- `npm run build` writes the deploy artifact to `dist/`
- `dist/` excludes source-only directories such as `references/`, `test/`, `scripts/`, and `src/`
- the app runs locally from the Vite dev server and Vite preview server
- the main clipboard flow works in-browser when clipboard permissions are granted
- the blocked-permission path, empty-clipboard path, text-cleaning path, URL-cleaning path, history rendering, startup storage loading states, service worker registration, manifest availability, IndexedDB persistence, settings persistence, and localStorage migration were all checked in a local browser session

Verified on October 7, 2026, on an iPhone running iOS 27 in Safari against the `textbox` preview alias, builds `a2607e4` and `21c4660`: tapping the paste target shows Safari's Paste control over the box, the pasted link appears, the junk strikes and collapses, the clean link holds and the box empties, the clipboard holds the clean link, no keyboard opens, and the `Copy` control does not appear. The home-screen app and the desktop browsers are listed as gaps in `tests.yaml`.

## Height easing

The hero panel's height follows its content: the status wraps to one line or five, the output appears and goes, the output collapses as tokens shrink. The panel itself keeps its automatic height; each block that changes eases its own height, and the panel and the credit after it follow frame by frame. Easing the panel instead used to clip the credit: while the panel grew, the content was already at full size under its `overflow: hidden`, and while it shrank towards a height measured before the target was back, the credit went under its bottom edge until the easing ended and the height snapped. `ui.easeHeight(element, mutate, options)` wraps the changes:

- it reads the block's `getBoundingClientRect().height`, which is the height on screen even mid-easing, ends any running easing on that block through `ui.endEase(element)`, runs the change, reads the rect again for the new natural height, and if the two differ by a pixel or more adds `is-resizing` to the block and calls `element.animate()` with a `height` keyframe pair for `config.heightEaseMs` (240 ms) on `cubic-bezier(0.2, 0.7, 0.2, 1)`. With fill `none` the block is back on `height: auto` when the animation ends, at the same pixel height
- `options.from` and `options.to` replace the measured heights when the caller knows better: `from` when the block is hidden before the change, `to` when the change settles through a CSS transition after it. `options.delay` and `options.duration` put the easing on another clock than the default
- the change always happens; the easing is skipped when `element.animate` is missing, as in the unit-test doubles, or under reduced motion
- the animation's `onfinish` calls `ui.endEase(element)`, which cancels it, drops `is-resizing`, removes it from `state.heightAnimations`, a map from block to animation, and runs `ui.syncHistoryScroll()`
- `ui.pinHistoryScroll(animation, totalMs)` runs a `requestAnimationFrame` loop for as long as that animation is current, setting the history section's `scrollTop` to its `scrollHeight` on mobile, so the newest entry stays against the panel while the section's height changes under it. Without this the single sync after the render left the newest entry sliding under the growing panel for the length of the easing. The loop is bounded by `totalMs / 16 + 2` frames, which also keeps the synchronous `requestAnimationFrame` of the test double from recursing. One frame of lag remains at the start of a fast easing, a few pixels at most
- the blocks and their callers: `.hero-copy` through `ui.setStatusText()` for every status change, including the return from update mode; `#clean-output` through `stage.render()` for the output appearing or taking new text, with `from` the stage row's height when the output was hidden, so the box grows from the target it replaces, and through `stage.animate()` for the token collapse; `.clean-stage` through `stage.clear()` for the output going and the control coming back. The state or mode change that brings the control back is part of the measured change, so a row is never eased to a height without it
- the token collapse is a CSS transition on `font-size`, which brings the line count down a line at a time. `stage.animate()` measures the collapsed height ahead of the transition through `stage.measureCollapsed()`, which applies the end styles under `is-measuring`, a class that turns the token transitions off, reads the rect, takes the styles back, and commits that with a layout read before `is-animating` goes on for real; the output then eases to the measured height with `config.tokenCollapseDelayMs` (120 ms) and `config.tokenCollapseMs` (240 ms), the transition's own delay and duration, so the box shrinks in one move while the text reflows inside it. The measurement is skipped when layout cannot be read, as in the unit-test doubles. The history is not a caller

`ui.setStatusText(text)` also restarts the `is-swapping` fade through `ui.restartAnimation()` when the text actually changes, outside reduced motion, and `ui.pulseStatus()` uses the same helper for `is-pulsing`.

`ui.renderHistory({ newUrl, openUrl, keepScroll })` marks the list `is-entering` on the first render only, through `state.historyRendered`, builds the rows with `buildHistoryView()`, and hands them to the list module with `newUrl` as the arrival, whose item alone gets `is-new`. It is called from four places: `input.clean()` passes the cleaned URL as `newUrl`; `resolving.attachLate()` passes the URL as `openUrl` with `keepScroll`, so its group opens without the item arriving a second time; a sync merge passes `keepScroll`; the layout change passes nothing. The list is no longer emptied and rebuilt, so an arrival that is still running is not cut short by a late title or a merge; a layout change ends it, because the reversal moves the item. The rows, the module, and the opening rule are under Rendering and safety.

## File map

- [`../index.html`](../index.html): main Vite HTML entry with the shared head injection marker, hero panel with a visually hidden `h1`, an empty `role="status"` paragraph, and `.clean-stage` with a hidden, `aria-hidden` `output` for the transformation display and the paste target button, history section, initial saved-links loading copy, settings navigation after `main`, and module script loading
- [`../settings.html`](../settings.html): settings Vite HTML entry with the shared head injection marker, domain-transform toggles, initial settings loading row, disabled-until-ready save navigation, and module script loading, which the build marks render-blocking
- [`../site.config.mjs`](../site.config.mjs): Vite-side page registry, shared head metadata including the viewport meta with `interactive-widget=resizes-content`, page-specific title/description values, and the two CSP policy strings: the production policy and the development policy the dev server injects. The `theme-color` is `#091018`, the page background, so browser chrome on phones matches the app instead of a neutral grey
- [`../src/styles.css`](../src/styles.css): mobile-first layout, button, history, settings, view-transition, responsive desktop breakpoint at `960px`, and reduced-motion handling
- [`../src/transforms.js`](../src/transforms.js): ESM transform registry and shared cleanup logic for URLs and plain text
- [`../src/diff.js`](../src/diff.js): pure token diff between the text before and after cleaning, used by the transformation display
- [`../src/resolver.js`](../src/resolver.js): client for the optional link resolver with injected `fetch`: manifest validation, host listing, resolve requests, the history request, and the meta normaliser that history reuses
- [`../src/history-view.js`](../src/history-view.js): pure module for what the history list shows: `domainOf()`, `GROUP_MIN`, and `buildHistoryView()`, which turns the entries into rows of single items and groups
- [`../src/history-list.js`](../src/history-list.js): `createHistoryList()`, the only code that touches the children of `#history-list`. It keeps the list's elements between renders and changes them in place
- [`../src/sync.js`](../src/sync.js): pure module for the history a resolver saves: entry normalisation, the contract's merge, which links may leave the device, and list equality
- [`../contract/`](../contract): the resolver contract: its README is the contract document, version 1, for anyone building a resolver, and one JSON fixture per case, which the client's tests, the fake resolver, and the resolver in `resolver/` all read in place. [`../contract/history/`](../contract/history) holds the fixtures for the saved history, in a shape of their own
- [`../resolver/`](../resolver): the link resolver, a Cloudflare Worker in TypeScript on Hono that anyone can deploy on their own account. A separate npm project; see [The resolver](#the-resolver) and its own [`README.md`](../resolver/README.md)
- [`../src/app.js`](../src/app.js): app factory and controller for the paste target and the other input sources, the transformation display, clipboard access including the awaited write for short links, the link resolver flow, history persistence, the history sync with a personal resolver address, startup history loading state, responsive layout, button states, and service worker update handling
- [`../src/main.js`](../src/main.js): browser bootstrap entry that starts the app
- [`../src/storage.js`](../src/storage.js): async storage adapter used by app and settings controllers
- [`../src/settings-storage.js`](../src/settings-storage.js): settings normalization, defaulting, serialization, and enabled-transform composition helpers, plus the resolver settings normaliser, endpoint parser, and equality helper
- [`../src/settings.js`](../src/settings.js): settings page factory and controller for loading domain settings, rendering domain toggles, the resolver field with its validation and manifest check, saving staged changes, and handling settings storage read/write failures
- [`../src/settings-main.js`](../src/settings-main.js): browser bootstrap entry that starts the settings page
- [`../src/sw-template.js`](../src/sw-template.js): service worker template with build-time placeholders for app version and precached app-shell paths; its fetch handler leaves cross-origin requests to the network
- [`../public/manifest.webmanifest`](../public/manifest.webmanifest): install metadata and app icons, copied to `dist/` by Vite
- [`../public/assets/`](../public/assets): stable-path install icons, social preview image, and other public assets copied to `dist/assets/`
- [`../src/assets/`](../src/assets): source assets imported by bundled CSS, such as local fonts
- [`../scripts/generate-sw.js`](../scripts/generate-sw.js): post-build service worker generator that writes `dist/sw.js`
- [`../scripts/fake-resolver.mjs`](../scripts/fake-resolver.mjs): development-only fake link resolver on `http://localhost:8787` that serves the `contract/` fixtures, with `--delay`, `--fail`, `--token`, and `--history` flags
- [`../vite.config.mjs`](../vite.config.mjs): Vite config with explicit `dist` output and the head plugin that picks the development CSP under the dev server
- [`../netlify.toml`](../netlify.toml): Netlify build command, publish directory, and cache/security headers
- [`../test/transforms.test.js`](../test/transforms.test.js): Node test suite for transform behavior
- [`../test/diff.test.js`](../test/diff.test.js): Node test suite for the tokenizer and the token diff
- [`../test/resolver.test.js`](../test/resolver.test.js): Node test suite for the resolver client over the contract fixtures, with a fake `fetch` that serves them
- [`../test/history-view.test.js`](../test/history-view.test.js): Node test suite for `src/history-view.js`, with every argument deeply frozen
- [`../test/sync.test.js`](../test/sync.test.js): Node test suite for `src/sync.js`: the history fixtures' shape, the merge played against every `200` history fixture, untrusted entries, and which links stay on the device
- [`../test/storage.test.js`](../test/storage.test.js): Node test suite for the storage adapter, domain-transform settings, and resolver settings behavior
- [`../test/settings.test.js`](../test/settings.test.js): Node test suite for the settings page controller, including the resolver field
- [`../test/app.test.js`](../test/app.test.js): Node test suite for app module import safety, history behavior including `meta`, clipboard cleaning, the paste target, document paste and drop sources, the transformation display including its pending state, the Copy fallback, responsive history ordering, history groups and the list's elements kept between renders, the manifest refresh on start, the resolver flow with a fetch double answered by hand and a clipboard double that accepts promise-valued items, the history sync with the same fetch double, and PWA update button states
- [`../test/build.test.js`](../test/build.test.js): Node test suite for build output, the two CSP strings and where each lands, and generated service worker behavior, run in a sandbox with a fake worker global

## Runtime implementation details

### `src/transforms.js`

The transform layer is an ESM module. It exports:

- `parseUrl`
- `isSafeHttpUrl`
- `isTrackingParam`
- `stripTrackingParams`
- `findWrappedUrl`
- `unwrapRedirects`
- `joinSplitUrl`
- `stripTrackingFragment`
- `extractSingleUrl`
- `cleanUrl`
- `cleanText`
- `cleanInput`
- `isAllCaps`
- `toSentenceCase`
- `transformDefinitions`
- `urlTransforms`
- `textTransforms`
- `siteRules`
- `defaultEnabledTransforms`
- `isTransformEnabled`
- `trackingParamPrefixes`, `knownTrackingParams`, `trackingFragmentNames`, `redirectWrappers`, `maxUnwrapPasses`: the data behind the generic rules, exported so tests and future tooling can read them

Implementation choices:

- URL validation is based on `new URL(...)` plus an explicit `http:` or `https:` allowlist.
- URL cleaning always clones the input URL before mutation.
- The URL registry runs in array order, which is the order the specification fixes for generic rules: unwrap, strip parameters, strip fragments, then the site rules. Each `apply` mutates the same `URL` object, so a later rule sees the earlier rule's result. The unwrap rule replaces the whole URL through the `href` setter, which is how a site rule such as the `x.com` rewrite ends up running on a destination that was wrapped
- Tracking-parameter stripping is case-insensitive: `isTrackingParam(name)` lowercases the name, then checks the prefix list (`utm_`, `ref_`, `mtm_`, `pk_`, `hsa_`, `_bta_`) and the known-name set, which is stored lowercased
- Redirect unwrapping is offline. `redirectWrappers` lists each wrapper as an exact `host`, a `hostSuffix` for any subdomain, or a `hostPattern` regular expression, plus a `path` and the parameters to try in order. The Google search redirect uses a pattern so `google.co.uk/url`, `google.com.au/url`, and the other country domains unwrap like `google.com/url`. The path comparison drops trailing slashes, so `/l/` and `/l` are the same entry, and a bare `/` only matches a root path. The suffix form requires at least one label before the suffix, so `safelinks.protection.outlook.com` itself is not a wrapper and a host that merely contains the suffix in the middle is not either. `findWrappedUrl(url)` returns the first parameter value that parses as an `http:` or `https:` URL, or `null`; a `javascript:` or relative value leaves the wrapper untouched. `unwrapRedirects(url)` repeats this up to `maxUnwrapPasses` (4) times, so a mail safe link around a search redirect resolves in one clean, and a wrapper nested deeper than that is left at whatever level the fourth pass reached
- Fragment cleanup in `stripTrackingFragment(url)`: a text fragment directive (`:~:` and everything after it) is cut off, keeping any anchor before it, so `#install:~:text=foo` becomes `#install`. A fragment of the form `name=value` whose name is `xtor` or any tracking parameter is removed. The hash is then written back through the `hash` setter, which also drops a bare trailing `#`, the same reason `cleanUrl` re-assigns an empty `search`. Any other fragment, including SPA routes such as `#/route?x=1`, is kept
- `cleanInput` has three paths. First, `joinSplitUrl(text)` removes the whitespace from the trimmed text so a line-wrapped link still counts as one URL, but only when every whitespace-separated piece after the first begins with a URL character (`/ ? & # = % . - _ : ; , + @ ~`); a piece that starts with a letter, as in `https://a.com/x see this`, means the text is not a split link and the join is skipped, so the URL is extracted instead. A link wrapped in the middle of a plain word is the accepted loss. Second, `extractSingleUrl(text)` scans for runs of non-whitespace characters starting with `http://` or `https://`, trims trailing sentence and markup punctuation one character at a time (ASCII `.,;:!?'"»›)]}>…` and the full-width `。，、；：！？）】》」』`), keeps a closing parenthesis that balances one inside the URL as in Wikipedia titles, keeps only tokens that parse as HTTP(S), and returns the token when exactly one distinct one remains. The whole text is the comparison base for `changed`, so an extracted link always counts as changed. Third, plain-text cleanup. Extraction runs before sentence-casing on purpose: paths and IDs are case-sensitive, and an all-caps share text must not lowercase its link
- The YouTube site rule clears the search and then re-sets `v` and `t` in that order when present, so `si`, `list`, `feature`, and the rest are dropped
- Transforms are defined with stable `id`, `label`, `type`, `category`, `defaultEnabled`, and `apply` metadata so a settings UI can persist user choices without depending on array order.
- Site-rule transforms also expose `domainLabel` metadata for the settings UI.
- `apply(...)` receives a context object with the active `enabledTransforms` map, so later transforms can inspect settings without changing the registry contract.
- `cleanUrl`, `cleanText`, and `cleanInput` accept an optional `enabledTransforms` map. Missing keys fall back to each transform's `defaultEnabled` value.
- Plain-text cleaning converts all-caps text to sentence case only when there are at least two letters.

Current default-enabled transforms, in registry order:

- `unwrap-redirects`: redirect unwrapping
- `strip-tracking-params`: tracking-parameter cleanup
- `strip-tracking-fragments`: text and tracking fragment cleanup
- `x.com` -> `fxtwitter.com` except article paths
- `reddit.com` -> `redlib.freedit.eu`
- `youtube.com` / `youtu.be` -> clear search params, then keep only `v` and `t` if present
- whitespace cleanup for plain text
- sentence-case conversion for all-caps plain text

### `src/resolver.js`

The client for the optional link resolver, a service the user runs and pastes into settings. The contract, version 1 of the manifest and resolve responses, lives in this repository: [`../contract/README.md`](../contract/README.md) and the fixtures beside it. Condensed, the client consumes:

- the manifest, `GET <endpoint>`: `{ "service": "cleanmylink-resolver", "version": 1, "features": [...], "hosts": [...] }`. The client reads `service`, `version`, `features`, and `hosts`
- a resolve, `GET <endpoint>&url=<encoded>`: `{ "version": 1, "url": "https://…", "expanded": true, "hops": [...], "meta": { "title", "description", "siteName", "canonical" } }`. The client reads `url`, `expanded`, and `meta` and ignores `hops` and unknown fields
- the saved history, `POST <endpoint>&history=1` with `{ "version": 1, "entries": [...] }`, answered with the whole saved list in the same shape. The client reads `entries`
- every non-`200` status and every thrown `fetch` is one outcome: no result

`resolver.js` is a pure module with no DOM access, like `transforms.js`. It exports:

- `createResolver({ fetch, settings, now })`: `settings` is a `{ endpoint, manifest }` record or a function returning the current one, which is how `app.js` lets the client see a refreshed manifest without being rebuilt. `now` defaults to `Date.now`
  - `isConfigured()`: the endpoint parses as `http` or `https`
  - `isListedHost(url)`: `url.hostname`, lower-cased, equals an entry of `manifest.hosts`. Exact only: no subdomains, no suffixes, no paths, which is what version 1 of the manifest promises
  - `fetchManifest(endpoint, { signal, timeoutMs = 5000 })`: resolves to `{ fetchedAt, hosts, features }`, the stored manifest shape, or throws a `ResolverError` whose `kind` is `network` for a thrown `fetch`, a timeout, or an aborted signal; `unauthorized` for a `401`; and `invalid` for any other status, a non-JSON body, a wrong `service`, or a `version` other than the integer `1`. `hosts` and `features` default to `[]` when missing or not arrays of strings
  - `resolve(url, { signal, timeoutMs = 10000 })`: resolves to the normalised response or `null` and never throws. It builds the request with `new URL(endpoint)` and `searchParams.set("url", href)`, so the token stays wherever the user put it and nothing else is added. Two parts of the link stay on the device: a link with a username or password resolves to `null` without a request, and the fragment is removed before the request and set back on the answer's `url` when that URL has no fragment of its own, which is what a browser does across a redirect. HTTP never sends a fragment to the link's server, so no redirect depends on it, and a fragment can hold a secret such as a decryption key
  - `hasHistory()`: the endpoint is set and the stored manifest's `features` holds `history`. A resolver lists the feature only for a token that may use it, so this is false for a shared address and for a resolver without a store
  - `syncHistory(entries, { signal, timeoutMs = 10000, keepalive = false })`: resolves to the answer's `entries` array, untrusted and not yet normalised, or `null`, and never throws. It builds the request with `searchParams.set("history", "1")` on the endpoint and sends `POST` with the JSON as a string body and no headers, so the browser labels it `text/plain` and it stays a CORS simple request with no preflight; `credentials: "omit"`, `cache: "no-store"`, `redirect: "error"`, and `keepalive` as asked. It makes no request without the feature, without an endpoint, or when `entries` is not an array
- `normalizeMeta(value)`: the normaliser history reuses. Each field must be a string; whitespace is collapsed, C0 and C1 control characters are stripped, the result is trimmed and capped by code point at 300 for `title`, 1000 for `description`, 100 for `siteName`, and 2048 for `canonical`, which must also parse as `http` or `https`. Empty fields are dropped; a `meta` that is not an object or keeps no field becomes `null`
- `normalizeManifest(value)`, `normalizeResolveResponse(value)`, `isHostListed(url, hosts)`, `cleanMetaText(value, cap)`, `parseHttpUrl(value)`, `metaFieldCaps`, `resolverServiceName`, `resolverContractVersion`, `manifestTimeoutMs`, `resolveTimeoutMs`, `historyTimeoutMs`, `historyFeature`, and `ResolverError`

Requests are `GET` with no custom headers, except the history request described above, with `credentials: "omit"`, `cache: "no-store"`, and `redirect: "error"`, so they stay CORS simple requests with no preflight. Timeouts come from `AbortSignal.timeout`; a caller's signal is combined with it through `AbortSignal.any` where available, and through an `AbortController` otherwise. `response.url` is returned as the parsed `href`; a response whose `url` is missing, not a string, or not `http(s)` is discarded whole, and `expanded` is coerced to boolean.

The fixtures in `contract/` are `{ name, note, request: { url }, upstream: [...], response: { status, body } }`. `request.url` is `null` for the manifest and `""` for a present but empty parameter; `request.token` and `request.method` appear only on the error cases that need them; `delayMs` on an upstream entry is for the fake upstream. The client reads `request` and `response` only. There are 20: the manifest, a listed host with a plain 301 chain, a listed host answering with a meta refresh, a listed host the resolver cannot expand, a listed host whose redirect lands on an error page, which still counts as expanded, an unlisted host with meta only, a non-HTML destination, a chain over the hop limit, a hop into a private address, a `javascript:` `Location`, one fixture per error status (400, 401, 405, 413, 429, 502, 504, with 403 being the private-address case), an empty `url` parameter, a page with an ISO-8859-1 `<meta charset>`, and a page whose `<head>` is cut by the 64 KB cap. `test/resolver.test.js` serves them through a fake `fetch` keyed on the `url` parameter, and `scripts/fake-resolver.mjs` serves them over HTTP the same way.

The history fixtures are in `contract/history/`, a folder of their own, because everything above finds a fixture by `request.url` and the manifest by `request.url` being `null`, and the directory listings that load the fixtures above only take the `.json` files directly in `contract/`. Their shape is `{ name, note, now, token, stored, request: { method, history, body }, response: { status, body } }`: `now` is the resolver's clock, `token` is `personal` or `shared`, `stored` is the saved list before the request, `request.history` says whether the `history` parameter is present, and a `body` that is a string is sent as it is. `request.history` is an addition to the shape the plan gave, needed to tell the manifest case from the `GET` with `history`. There are 12: a read of an empty store, a push into an empty store, a newer incoming entry that keeps the saved title, an older one that brings a late title, an identical push, expired entries on both sides with a timestamp in the future, the cap with 100 saved and one new, entries that cannot be used among good ones, the shared token's `403`, a body that is not JSON, `GET` with `history`, and the manifest with `history`.

### `src/sync.js`

A pure module with no DOM access, which imports only `normalizeMeta` and `parseHttpUrl` from `resolver.js`. It is the client's side of the contract's History section; `resolver/src/history.ts` is the same rules in the resolver, and the fixtures in `contract/history/` hold the two together. It exports:

- `normalizeEntries(value, now)`: the usable entries of an untrusted list. An entry must be an object whose `url` is a string that parses as `http` or `https` within 8 KB, counted in bytes, and whose `timestamp` is a finite number; anything else is dropped and the others stay. The `url` is kept exactly as given, because entries are matched on it. The timestamp is truncated to whole milliseconds and one in the future is set to `now`. `meta` goes through `normalizeMeta()`, and a meta that keeps no field is left out. Unknown fields are not kept
- `mergeEntries(local, incoming, now, { ttlMs, limit })`: the contract's merge, with the app's 72 hours and 100 as defaults. `incoming` goes through `normalizeEntries()`; `local` is taken as already normalised. For each incoming entry against the local one with the same `url`: with none it is added; a newer one brings its timestamp and its meta when it has one, else the local meta stays; one that is not newer changes nothing but a missing meta. Then entries with `now - timestamp >= ttlMs` are dropped, the rest sorted newest first with ties by `url`, and the first `limit` kept. It returns new entry objects and changes neither argument, so `history.attachMeta()`, which mutates an entry in place, never reaches into a list it does not own
- `isSyncable(entry)`: whether an entry's link may be sent to the resolver's history. False for a link with a username, a password, or a fragment, the same parts `resolve()` keeps on the device. A resolve can send the link without its fragment and put it back on the answer; a history entry cannot, because the link is the entry and one without the fragment would come back as a second entry. So these entries stay on the device where they were cleaned. This keeps the specification's sentence that the resolver receives every link `without its #fragment, and never a link containing a username or password` true with history on; it is the implementer's reading and not in the plan, and sending fragments would be a change to `isSyncable()` alone
- `entriesEqual(left, right)`: same entries in the same order, comparing `url`, `timestamp`, and every meta field
- `historyTtlMs`, `historyLimit`, and `maxEntryUrlBytes`

### `src/diff.js`

`diff.js` is a pure ESM module with no DOM access. It exports:

- `tokenize(text)`: splits on runs of whitespace and on the URL delimiters `/ ? # & = : . , ; ! @ $ ' ( ) * + [ ]`, keeping every delimiter as its own token, so joining the tokens gives the original text back. Words such as `utm_source` stay whole because `_` and `-` are not delimiters
- `diffSegments(input, output)`: returns `{ text, kind }` segments with `kind` of `same`, `removed`, or `added`. It runs a longest-common-subsequence over the two token arrays with a quadratic `Uint16Array` table, then walks it forward. Within each changed run the removed text comes before the added text, empty segments are dropped, and neighbours of the same kind are merged. Concatenating the `same` and `removed` segments gives the input; `same` and `added` give the output
- `maxDiffTokens` (300): above this many tokens on either side the diff falls back to one `removed` segment for the whole input and one `added` segment for the whole output. Identical strings return a single `same` segment without building the table

### `src/app.js`

`app.js` exports `createApp(...)` and `bootApp(...)`. `createApp(...)` accepts browser dependency overrides for test doubles, and `bootApp(...)` initializes the app returned by the factory. `src/main.js` is the browser entry that calls `bootApp()`.

The app object is organized with grouped concerns:

- `config`
- `messages`
- `elements`
- `state`
- `storage`
- `resolver`: the resolver client from `src/resolver.js`, reading `state.resolverSettings` live
- `resolving`: loads the resolver settings, refreshes the manifest on start, and runs the cleaning flow's side of the resolver: one request per clean, the decision between the resolver's answer and the offline result, and the late meta attachment
- `syncing`: keeps the history in step with the one a personal resolver address saves; see History sync below
- `history`
- `sharing`
- `layout`
- `ui`
- `clipboard`
- `stage`
- `input`
- `pwa`
- `dev`
- `events`

Important behavior in the current implementation:

- Local history key: `clean-my-link-history`
- IndexedDB database: `clean-my-link-storage`
- IndexedDB object store: `keyval`
- History TTL: `72 * 60 * 60 * 1000`
- History limit: `100`
- Desktop breakpoint: `960`
- Resolver decision window: `3000` ms, request timeout: `10000` ms
- History sync timeout: `10000` ms
- Default button mode: paste
- Alternate button modes: copy, update, retry-update

History handling:

- Storage access goes through async `storage.readHistoryEntries()` and `storage.writeHistoryEntries()` methods.
- Storage access goes through the shared async adapter in `src/storage.js`; the default backing store is IndexedDB via `idb`.
- Existing `localStorage` values are copied into IndexedDB on first missing read and left in place for rollback.
- If IndexedDB cannot open or a write fails, the adapter falls back to the localStorage-compatible implementation.
- History entries are loaded into `state.historyEntries` during app startup.
- Rendering reads from in-memory state instead of reading storage directly.
- History loading is wrapped in `try/catch` so malformed local storage or IndexedDB data does not break the app.
- Startup sets the history empty slot to `Loading saved links from this device...` with `aria-busy="true"` while the async history read is pending.
- The history loading state is cleared and the history panel is rendered as soon as `readHistoryEntries()` settles, before transform settings and service-worker update checks continue.
- Persisted entries are re-validated before use.
- Invalid entries are removed when encountered.
- Entries are stored newest first.
- Saving the same cleaned URL again moves it to the front instead of creating duplicates.
- Only valid HTTP(S) URLs are saved.

History `meta`:

- An entry is `{ url, timestamp }` with optional `meta` and `resolverId` fields. Existing entries load without migration and remain local until the user cleans their URL under an active personal address
- `history.normalizeEntry()` keeps a well-formed resolver digest and any fields kept by `normalizeMeta()` from `src/resolver.js`. The next history save persists any cleanup that did not change the entry count
- `history.save()` de-duplicates by URL. A re-clean inherits existing metadata when the URL and resolver association match. It records the association that was active when the clean began, including when the device is offline
- `history.attachMeta()` attaches a late resolver answer to an existing entry with the same URL and association. The caller re-renders in place after a successful attachment
- `canonical` is stored and not applied, because too many sites point it at their homepage

Rendering and safety:

- History items are built with `createElement` and `textContent`.
- User-controlled content is never interpolated with `innerHTML`.
- History items remain external links rendered with `target="_blank"` and `rel="noopener noreferrer"`.
- When `entry.meta.title` exists, the item gets the `has-title` class and the link's children are `.history-domain`, then `.history-title`, then `.history-meta`; the full URL is not shown. Inside a group the `.history-domain` line is left out, because the summary gives it. `domainOf(url)` from `src/history-view.js` gives the domain, and is also the key a group forms on, so the two cannot drift apart: the URL's `hostname`, which is already lower-cased and carries no port, with one leading `www.` removed, so `https://www.example.com/a` shows `example.com` and `https://en.wikipedia.org/wiki/URL` keeps `en.wikipedia.org`. The link's `aria-label` is the title, so its accessible name is the title while the domain stays visible to show where the title points. Without a title the item renders exactly as before: `.history-url`, `.history-meta`, no `aria-label`. Only `title` is shown; `description`, `siteName`, and `canonical` are stored for later
- `buildHistoryView(entries, { openDomains, reverse })` returns the rows in render order, without changing its arguments. A row is `{ kind: "entry", entry, domain }`, with no `domain` for an entry without a title, or `{ kind: "group", domain, entries, open }`. Only entries with a title take part: when `GROUP_MIN`, 3, or more of them share a domain, `Map.groupBy()` collects them and the first, which is the newest, emits the group where it would sit. One or two stay single, and an entry without a title never joins or counts. Entries inside a group are newest first; `reverse`, on mobile, turns the rows and the entries inside each group around, so the newest entry of a group sits nearest the action area too. `open` is whether `openDomains` holds the domain. The options are an object so a search can add its own
- A group renders as `li.history-item.history-group` holding a `details`, whose `summary.history-group-summary` is the domain only, and a `ul.history-group-list` of items. `details` and `summary` give the keyboard, the expanded state for assistive technology, and find in page with no script, and the summary keeps the browser's marker
- `createHistoryList({ documentObject, list, relativeTime, canShare, onShare, onToggle })` returns `{ render(rows, { arrival }) }`, and `app.historyList` is created in `createApp()` with callbacks that go through `app` when they are called. It holds to seven rules:
  1. one element per key: an item is kept by its URL and a group by its domain, and a record that a render did not use is dropped at its end, so a group that dissolves and forms again is a new element
  2. the arrival is always new: the item for `arrival` is built from scratch even when its URL had an element, so a link cleaned a second time arrives like any other
  3. a link is changed, not replaced: the `li` and its `a` stay for the life of the record; the spans are replaced only when the title or the presence of the domain line changes, and the saved line is set on every render. The click listener is added once, when `canShare(entry)` is true at creation, reads the entry from the record, and returns the promise of `onShare()`, which is `sharing.shareFromHistory()`
  4. placing moves as little as it can: one `place(parent, nodes)` serves the list and each group's inner list. It removes the children that are not wanted, then walks the wanted ones and inserts each that is not already at its index
  5. `is-new` is not replayed: a render with an arrival marks it alone, and a render without one leaves the marks where they are. An element from an earlier render that has to be inserted loses `is-new` first, because the insert would play the animation again; that is why a late title that forms a group shows no arrival. `history-item` and `is-new` are written through `className` and `has-title` through `classList.toggle()`, and the record remembers whether its item is marked
  6. `open` is written from the row, and only when it differs. A click closes a group at once and its `toggle` comes a task later, so a render that lands between the two opens the group again; the gap is left as it is
  7. focus is put back once: `render()` notes `documentObject.activeElement` when the list contains it and, after placing, focuses it again with `preventScroll` when the list still contains it and it is no longer active. This covers a reversal, an item going into or out of a group, and a group going to the front. It asks `contains()`, not `isConnected`, which the test doubles do not have. A link that a merge moves into a group that forms closed cannot take focus back, since the inside of a closed `details` is not rendered, so the group's summary takes it instead: the user keeps their place, hears the domain, and opens the group with Enter. Added on 2026-12-04 after Chromium showed focus falling to `body` in that case
- `state.openDomains` is a `Set` of the domains of open groups, in memory only, so a reload shows every group closed. `renderHistory()` adds the domain of `newUrl ?? openUrl` when that entry has a title, builds the rows, then replaces the set with its `intersection()` with the domains that are groups, so a group that dissolves and forms again later starts closed. The group of a link just cleaned therefore opens by itself, including one its late title forms; a group a merge forms is closed
- `ui.onGroupToggle(domain, open, element)` is what the list module calls from a group's `toggle`, whether a user or a render changed it. It adds the domain when open and deletes it when closed; an open the set did not hold came from the user
- When the Web Share API is available for a saved entry, tapping that saved item shares entry-derived data instead of opening a new tab.
- The current share payload is URL-only, built from the saved entry as `{ url: entry.url }`, so future entry metadata can enrich the share data without changing the history rendering flow.
- User-cancelled shares are ignored; unexpected share errors are logged without changing the app status. Both happen in `sharing.shareFromHistory(entry)`.

Responsive behavior:

- `body.dataset.layout` is set to `mobile` or `desktop`.
- On mobile, history is rendered in reverse order, the entries inside each group too, and auto-scrolled to the bottom.
- On desktop, history is rendered in storage order and scroll position is reset to the top.
- After a clean, on the first render, and on a layout change the list is pinned as above. With `keepScroll`, from a late title and a sync merge, `renderHistory()` reads before it touches the list whether `.history-section` is at its bottom, `scrollHeight - clientHeight - scrollTop <= 2`, and pins afterwards only when it was, so a title or a link arriving from elsewhere does not move a list the user has scrolled up. On desktop the section does not scroll and always counts as at its bottom
- A group the user opens on mobile grows down from its summary, so `ui.onGroupToggle()` brings it into view on the next frame with `scrollIntoView({ block: "nearest" })`, or `block: "start"` when it is taller than the section so the summary stays in view. A group a render opens is not scrolled: the pin above already shows it. On desktop the page scrolls and a group opened by hand needs nothing. The section ends where the mobile panel begins, so `nearest` leaves no item behind the panel, which headless Chromium confirmed on 2026-12-04
- `resize` and `orientationchange` run `layout.apply()`, which re-syncs the layout mode and the history scroll position. Nothing in the app opens the on-screen keyboard, so there is no visual viewport handling: `body` is `100dvh` and the browser's own chrome changes are already reported through `dvh`.
- There is no measurement of the hero panel. Status changes go through `ui.setStatus()` or `ui.setPrimaryActionMode()`, and the output is shown and hidden through `stage.showOutput()`; all three schedule `layout.apply()` so the mobile history list stays scrolled to its newest entry when the panel grows. Any future change that alters the panel height outside those paths must schedule `layout.apply()` or call `ui.syncHistoryScroll()` itself.

Input sources:

All sources feed `input.clean(text, { source })`, which cleans offline with the enabled transforms, keeps the result in `state.lastResult`, starts the clipboard write inside the activation, starts the transformation display with `stage.play()`, then waits for the write, sets the status, hands the outcome to `stage.finish()`, and saves URL results to history. With a resolver set the flow forks after the offline clean, described under Link resolver flow below; without one, or offline, nothing changes. `input.clean()` does not wait for the display; the stage empties after the animation and hold when the write succeeded, or switches to the Copy fallback when it was refused. Text that is empty after trimming reports the empty-clipboard status and leaves any running display alone. There is no typed input: a link that is on screen but not on the clipboard has to be copied first.

- In `paste` mode the click handler starts one clipboard read synchronously before disabling the control so Safari can present its Paste control for that tap. With `navigator.clipboard.read()`, the app looks through the returned items for the first nonblank `text/plain` value. If none is available, it takes the first nonblank, non-comment line from the items offering `text/uri-list`, using the same line parsing as a drop. Browsers exposing only `readText()` use that method for the single read. If both methods are unavailable, the status reads `Press Cmd+V or Ctrl+V to paste a link.`.
- Paste anywhere: a `document` `paste` handler cleans when the event is not already handled and its target is not editable (`INPUT`, `TEXTAREA`, `SELECT`, or `isContentEditable`). It reads `text/plain` from `clipboardData`, calls `preventDefault()`, and cleans. Pastes without plain text, or whose text is empty after trimming, and pastes in update mode keep the browser default. Cmd+V or Ctrl+V is the desktop zero-click path.
- Drop: `dragenter`, `dragover`, `dragleave`, and `drop` are handled on `.app-panel-hero`. Drags carrying `text/uri-list` or `text/plain` are accepted, highlighted with the `is-dragover` class, and counted with `state.dragDepth` so moving across child elements does not flicker the highlight. The drop reads the first non-comment line of `text/uri-list` and falls back to `text/plain`. Drags of files only are left to the browser.
- `input.guard()` wraps every source: `NotAllowedError` reports the blocked status, any other failure reports the generic error, and the control's loading state is always cleared.

Control and stage state:

- `state.buttonMode` is `paste`, `copy`, `update`, or `retry-update`. `ui.setPrimaryActionMode()` sets the label, mirrors the mode into `data-mode` on `.clean-stage`, and swaps the control's look in one place: the `paste-target` class in `paste` mode, the `push-button` class otherwise. The `clean-button` class stays for the sizing. The stylesheet keys the layout off `data-state` and `data-mode`.
- `.clean-stage` carries `data-state`, set through `stage.setState()`: `idle` with the target as a box and the output hidden, `cleaning` while the transformation shows, `done` while the clean string holds after the animation or while a refused write-back leaves it in the output beside `Copy`, and `update` in the PWA update modes.
- In the `update` and `retry-update` modes `ui.setPrimaryActionMode()` cancels any running display and sets the stage to `update`, which hides the output and lets the control fill the row as `Update Now` or `Try again`. Returning to `paste` restores the default status, as `ui.defaultStatus()` gives it, and the `idle` state. In update mode the paste and drop handlers ignore their events and leave the browser default alone. The `online` and `offline` listeners check `ui.isUpdateMode()`.
- `input.reset()` is the one place the end of a clean goes through: it cancels the display and, outside update mode, returns the control to `paste` and the stage to `idle`. It runs at the end of the hold, after a successful `Copy`, after an unexpected write-back failure, and once during `init()`.
- a clean that a newer clean has replaced, which `input.clean()` detects as `state.lastResult` no longer being its own record, sets no status and calls neither `stage.finish()` nor `input.reset()`; it only saves its history entry. This matters for the awaited write, whose rejection by a later write must stay silent
- The control is a real `button` with `type="button"`: focusable and activated by Space and Enter. It is not focused on load. Because it is hidden while the output shows, the browser drops keyboard focus to the body during a clean, so `input.reset()` calls `input.restoreFocus()`, which focuses the button with `preventScroll` when `document.activeElement` is missing or the body; focus held by anything else is left alone. A button never opens the on-screen keyboard.

Transformation display:

- `stage.play(input, result)` runs right after the clipboard write has been called, so the `writeText` or `write` call is already inside the paste or click activation before anything renders. It first cancels any earlier display, then remembers the result in `state.stageResult` and the input in `state.stageInput`. The input passed in is the trimmed source text, so a whitespace-split URL shows the whitespace being removed. For a changed result it hands over to `stage.reveal(input, result)`, which renders the segments, marks the display as animating, and arms `state.animationTimer` for `config.revealHoldMs` (300 ms) before `stage.animate()` runs, so the pasted text shows for a beat before the junk starts to go. The reveal counts as animation time, which is why a write-back that settles during it waits for the display instead of settling at once; a second paste during the reveal cancels it through `stage.cancel()` like any other pending timer
- a result with `pending` set, the awaited resolver path, has no output yet. `stage.play()` then renders the pasted text as one plain `same` segment, sets `cleaning`, and arms nothing: the pending state sits between the reveal and the diff. When the outcome is known `input.clean()` fills the same result record in and calls `stage.proceed(result)`, which ignores a result that is no longer current and otherwise runs `stage.reveal()` from `state.stageInput`, so the diff, the reveal timer, the animation, and the hold follow as for any clean. The stage keeps its single-result contract: one record, mutated in place, no two-result display. `data-state` stays `cleaning` through the pending state, so the stylesheet needs no new rule. An unchanged outcome renders the plain string and `stage.finish()` pulses the status as before
- `stage.render(segments, mutate)` empties `#clean-output` and appends one `span` per segment with the classes `tok tok-same`, `tok tok-removed`, or `tok tok-added`, filled through `textContent`; user text never goes through `innerHTML`. It shows the output, sets the `cleaning` state, runs the caller's further change, such as the `done` state or the `copy` mode, all inside one `ui.easeHeight()` on the output, and schedules `layout.apply()`, because the output can be taller than the target and the newest mobile history entry would otherwise end up under the panel. While the stage is `cleaning` or `done` in `paste` mode, the stylesheet hides the target, so the output takes its place in the row
- `stage.animate()` reads `offsetWidth` to commit the starting styles, adds `is-animating` to the output, which starts the CSS transitions, inside the height easing described above, and arms `state.animationTimer` with `windowObject.setTimeout` for `config.animationTimeoutMs` (450 ms), counted from the end of the reveal. The first `transitionend` on the output whose `propertyName` is `font-size`, or the timeout, whichever comes first, ends the animation through `stage.endAnimation()`
- `stage.finish(result)` runs once the write-back has settled and ignores results that are no longer the current display. It settles at once when no animation is running, otherwise `stage.endAnimation()` settles when the animation ends. Settling with a refused write-back calls `stage.showCopy()`, so the Copy state appears as soon as the animation is over, with no hold. Settling with a successful write re-renders the output as the plain clean string, sets `done`, and arms `state.animationTimer` for `config.resultHoldMs` (500 ms), after which `input.reset()` hides the output and brings the target back
- an unchanged result renders the plain string without the `is-animating` class, skips the collapse, and `stage.finish()` restarts the `is-pulsing` animation on the status through `ui.pulseStatus()`; there is no reveal, and the 500 ms hold still applies
- the control stays hidden during the animation and the hold in `paste` mode, so a tap on the box cannot restart the display; a new document paste or drop still can
- `stage.cancel()` clears `state.animationTimer` and forgets `state.stageResult` and `state.stageInput`; it leaves the output on screen. It runs from `stage.play()` for a new paste, drop, or target clean and from `stage.showCopy()`, which both render over the output next, so the box eases from the old text's height to the new, and from `input.reset()` and `ui.setPrimaryActionMode()` when update mode starts, which follow it with `stage.clear(mutate)`: the output is emptied and hidden and the caller's change, the `idle` state with the `paste` mode or the `update` state, runs inside one `ui.easeHeight()` on the stage row, so the row eases from the output's height to the control's, and `layout.apply()` is scheduled. A write-back that settles after its display was cancelled changes nothing on the stage. `stage.play()` also returns the control from `copy` to `paste` when a new clean starts, so `Copy` never shows beside a running transformation
- if the write-back fails unexpectedly, `input.reset()` clears the display and the generic error status is shown
- reduced motion: `stage.prefersReducedMotion()` reads `windowObject.matchMedia(config.reducedMotionQuery)`, where the query is `(prefers-reduced-motion: reduce)`, and treats a missing `matchMedia` as no preference. When it matches, `stage.play()` renders nothing and `stage.finish()` settles straight to the end state with no hold and no status pulse: a successful write returns the control to `Click to paste a link here` as soon as the write resolves, and a refused write shows the Copy state at once. The JS branch is needed because the stylesheet's global reduced-motion rule sets `transition: none`, so `transitionend` would never fire and the display would otherwise wait for the 600 ms timeout and then hold
- `#clean-output` is `aria-hidden="true"`: the `output` element is a live region by default, and the status paragraph is the only announcement per clean

Clipboard flow:

- Only a tap on the paste target reads the system clipboard. Paste and drop events carry their own data.
- Writes the cleaned output immediately after cleaning, before any other await and before the transformation display renders, so it stays inside the paste or click activation: `navigator.clipboard.writeText(...)` for every link but a listed short link, and `clipboard.writeOutcome()` for those
- `clipboard.writeBack(output)` returns `{ written: true }` on success and `{ written: false }` when `writeText` rejects with `NotAllowedError` or is unavailable; any other rejection propagates to the generic error status
- A refused write-back is not an error: the status stays `All clear!`, and once the animation ends `stage.showCopy()` renders the plain clean string in the output, sets the stage to `done`, switches the control to `Copy` beside it, and selects the output's text through a `Range` on `window.getSelection()`, so a keyboard copy also works. The output is `user-select: text` with pointer events in that state. Paste and drop events do not always carry the activation `writeText` needs, for example Safari's Edit-menu paste or a drop from another window. Verified on an iPhone running iOS 27 on 5 October 2026 with the former text field: a paste chosen from the QuickType suggestion above the keyboard carried no user gesture, so the write-back was refused and `Copy` was needed. That is why the field was replaced by the target: on the tap path the write happens inside the same tap that showed the browser's Paste control, so `Copy` is not expected to appear on iOS at all
- Tapping `Copy` calls `clipboard.copyLast()`, which writes `state.lastResult.output` inside its own click activation, then `input.reset()` hides the output and returns the control to `Click to paste a link here` with the status unchanged. If that write is refused too, the control stays `Copy` and the blocked status is shown
- A new paste or drop replaces the Copy state. `stage.play()` returns the control to `paste` at the start of every clean, so `Copy` is never on screen while an awaited write is pending and `copyLast()` cannot race it
- Reads domain-transform settings during app startup through `storage.readDomainTransformSettings()`, composes them with default transforms, and keeps the resulting enabled-transform map in memory for clipboard cleaning.
- If domain-transform settings cannot be read during main-page startup, the app falls back to default transform settings and logs the storage error.
- Shows blocked/error/empty/success status messages based on the outcome
- Stores only URL results in history. A share text whose single URL was extracted counts as a URL result: the extracted clean link goes to the clipboard and to history, and the transformation display diffs the whole pasted text against it, so the title and the prompt around the link appear as removed tokens

### Link resolver flow

With a resolver set, `input.clean()` forks after the offline clean. The offline result is always computed: it is the answer for most links and the fallback for a listed short link. Call its URL `offlineUrl`; everything keys on it, because it is the only URL known inside the gesture.

- `resolving.start(offline)` returns `null` when the result is not a URL, `app.resolver.isConfigured()` is false, or `navigator.onLine === false`, and the clean runs exactly as without a resolver. Otherwise it aborts any pending resolve for the same `offlineUrl`, creates an `AbortController` in `state.pendingResolves`, a map from `offlineUrl` to controller, and starts `app.resolver.resolve(offlineUrl, { signal, timeoutMs: config.resolveTimeoutMs })` with the 10 s timeout. The returned request record keeps `answer` and `settled` once the promise settles, so the flow can read an answer that already arrived without awaiting, and removes its controller from the map in a `finally`. The resolver receives the offline-cleaned URL and never the pasted one: the pipeline has already unwrapped a Facebook redirect around a `bit.ly` link, and the tracking parameters it removed never leave the device
- `app.resolver.isListedHost(offlineUrl)` decides the path. Listed, the awaited path: the result record gets `pending`, `resolving.decide(request, offline)` races the request against a `windowObject.setTimeout` of `config.resolveDecisionMs` (3 s) and resolves to `resolving.outcome(offline, answer)`, where `answer` is `null` at the timer. The request is not aborted at the decision: a late answer still carries `meta` for the history entry. The status becomes `Expanding short link...` at once. Unlisted, the background path: `clipboard.writeBack(offlineUrl)` as before, no status change, and the request runs on for the title only
- `resolving.outcome()` is the clipboard outcome. When the answer has `expanded` true, its `url` goes through `cleanInput()` with the enabled transforms, the full local pipeline, because short-link destinations carry their own tracking parameters; the expanded result is used only when that comes back as a URL that `isSafeHttpUrl()` accepts. Otherwise, including a listed host the resolver could not expand, a `null` answer, and the timer, the offline result stands. The outcome is `{ output, isUrl, changed, expanded }` and is merged into the same result record, so `state.lastResult`, the stage, and `copyLast()` all see the final output
- `clipboard.writeOutcome(offlineUrl, outcome)` is the awaited write. With `navigator.clipboard.write`, `windowObject.ClipboardItem`, and `windowObject.Blob` all present, it makes one `clipboard.write([item])` inside the gesture with a `ClipboardItem` whose `text/plain` is a promise: `outcome` mapped to its `output`, with a rejection mapped to `offlineUrl`, then wrapped in a `Blob` of type `text/plain`. The promise therefore always settles, to the offline result at worst, because WebKit holds the write open until it does and `decide()` always resolves within 3 s. A write that resolves is `{ written: true }`, a `NotAllowedError` is `{ written: false }` and the Copy control, and any other rejection propagates to the generic error as `writeBack()` does. The spike of 2026-10-12 showed iOS Safari, the home-screen app, and desktop Chromium accept this item with a promise that settles after 2 s and 6 s, so it is the primary path. When `ClipboardItem` is missing, or the constructor throws synchronously because the browser rejects a promise value, the fallback is two writes: `writeBack(offlineUrl)` now, still synchronous within the gesture, then `writeBack(expanded)` once the outcome differs; a refused second write shows Copy with the expanded result. The fallback exists for a browser that rejects promise-valued items and is not designed around; Firefox was left out of the spike on purpose
- WebKit documents that a `write()` started while an earlier one is pending rejects the earlier one at once. A second paste, a drop, or a tap on the target during the window therefore supersedes the pending write: the superseded clean's `await writing` rejects, `input.clean()` sees that `state.lastResult` is no longer its record, records `written: false`, and sets no status, no stage change, and no error. The `writing` promise also gets an empty `catch` as soon as it is created, because the rejection can arrive while the flow is still awaiting the outcome and would otherwise count as unhandled. The superseded clean still saves its history entry and its late title
- Once the write settles and the clean is still current, the status becomes `All clear!` and `stage.finish()` runs as before. History is saved under the clipboard outcome, the cleaned expanded URL when the awaited path expanded and `offlineUrl` otherwise, with the answer's `meta` when the answer has already settled. Whenever the entry was saved without `meta`, `resolving.attachLate(url, request)` awaits the request, calls `history.attachMeta(url, answer.meta)` when there is a `meta`, and re-renders through `ui.renderHistory({ openUrl: url, keepScroll: true })` when it attached. The test is the `meta` saved and not whether the request had settled: an answer that lands while the entry is being written, which a resolver on the same machine does nearly every time, used to settle the request after the save had read it and before the check, and its title was lost; fixed on 2026-12-04. An answer that arrives after the entry was de-duplicated away or pruned is dropped by `attachMeta()`; an answer with `expanded` true after the window attaches to the offline entry, since that is where the clipboard outcome went
- `state.pendingResolves` is aborted for an `offlineUrl` by a new clean of the same `offlineUrl`, through `resolving.abort()`, and whole by the window's `pagehide` event, through `resolving.abortAll()`. An aborted request resolves to `null` and attaches nothing
- Under reduced motion the awaited path shows `Expanding short link...` with nothing rendered and finishes at once when the outcome lands, like any clean
- The transformation display shows one diff, from the pasted text to the clipboard outcome, once the outcome is known. A two-step display, short link to long link and then the junk striking out, is a possible later iteration

Verified on 2026-10-18 in headless Chromium through playwright-cli against the dev server and the fake resolver, with the paste target and a clipboard seeded through `writeText`: with `--delay 2500` a `bit.ly` link showed `Expanding short link...` with the pasted text in the output, then `All clear!` with the diff to `https://www.example.com/article?id=42`, the title in history, and the expanded URL on the clipboard; with `--delay 4000` the offline `bit.ly` link went to the clipboard at 3 s and the title attached to that entry at 4 s while the display finished on its own; with `--fail 1` a `t.co` link fell back at once with no sign of the resolver beyond the browser's own network log line for the 502; and an unlisted `example.net` link was written at once and gained its made-up title in place 1.5 s later. The entries are `browser-resolver-*-desktop` in `tests.yaml`. iOS with a real network hop, macOS Safari, and Firefox remain listed gaps.

This repository owns the contract: [`../contract/README.md`](../contract/README.md) and its fixtures change here first. The resolver in [`../resolver/`](../resolver) tests against the fixtures in place, see [The resolver](#the-resolver); anyone else can build one on any platform from the contract document.

Titles are not backfilled. The app does not ask the resolver to resolve history entries that have no `meta`: that would fetch every link in the history at once, and it would run again on every start for links the resolver could not read. An entry gets a title when its link is cleaned, or when a sync brings one that another device has.

### History sync

With a personal resolver address the history is also saved by the resolver, so a link cleaned on one device shows on the others. The `syncing` group does this, and nothing in it is in the path of a clean: the clipboard, the status, and the transformation display never wait for a sync, and a failed sync shows nothing and logs nothing. The contract is the History section of [`../contract/README.md`](../contract/README.md).

- The client derives `resolverId` from the SHA-256 digest of the parsed address, including its token and omitting the fragment. History carries the digest locally. Changing the token or endpoint creates a new local association. Sync runs automatically when the manifest advertises `history`, the digest is available, and the device is online
- **A full sync**, `syncing.full()`, sends eligible entries associated with the saved address using the contract fields `url`, `timestamp`, and optional `meta`. The app reads the saved settings after the startup manifest refresh and before syncing on focus, visibility, reconnection, page-cache restoration, or a settings change from another tab
- The Settings page broadcasts a change notification after a successful address save or removal. Open tabs re-read storage, cancel the previous address's pending resolves and full sync, and ignore results from its already-sent keepalive pushes
- One full sync runs at a time. `state.syncRun` holds the running promise; a call during it sets `state.syncAgain` and returns the same promise. `syncing.runFull()` loops once more only when the flag is set and the local list changed while the request was in flight: it compares the entries it sent with the syncable entries on the device when the answer arrives, before the answer is merged, so a difference can only be a local change. `focus` and `visibilitychange` usually arrive together when the app returns to the front, and without this check each return made two requests back to back; now it makes one. The plan asked for one more run after any request during a run; the check was added on 2026-12-02 after the first implementation, in place of a timer, which would have delayed every sync to save the second request. A sync that failed is not repeated by a queued request either; the next event starts a new one
- **A quick push**, `syncing.push(url)`, sends the one entry with that `url`, with `keepalive: true`, so the request can outlive the page when a link is cleaned and the app left at once. It is one entry because a `keepalive` body is limited to 64 KB, and an entry with every field at its cap is about 12 KB. `input.clean()` calls it right after `history.save()` and the render, without awaiting it, and `resolving.attachLate()` calls it after `history.attachMeta()` attached a title. The second push carries the same timestamp with the title, which the resolver's merge takes because the saved entry has none. It returns `null`, sending nothing, when sync is off, when the entry is gone, or when its link may not leave the device
- **The answer** of either goes through `syncing.apply()` with the association captured when the request started. Incoming entries are validated and take that association. The history merge only combines metadata within an address. Across addresses, the most recent entry for a URL wins as a whole, with the on-device entry winning ties. The combined list keeps the device TTL and cap. When `entriesEqual()` detects a change, the app persists the result and re-renders in place
- The window's `pagehide` calls `syncing.abort()` beside `resolving.abortAll()`: it aborts the full sync's `AbortController`, kept in `state.syncController`, and clears `state.syncAgain` so a queued run does not start on a hidden page. An aborted request resolves to `null` and applies nothing. A quick push has no controller and is left alone, which is the point of `keepalive`
- A sync that brings the first links to a device with an empty history does not change the status: the default status is written on start and on the return from update mode, as before, so it reads `cleanmylink` from the next start
- Resolver requests go to the network even when the resolver shares the app's origin. The service worker bypasses requests with `cache: "no-store"`. The CSP allows connections to any `https` host

Known limits, which the contract lists too: two devices of 100 entries end up with the newest 100 of the 200; a title that changed between two cleans can differ between devices until the link is cleaned again; timestamps come from each device's clock, so a device whose clock is behind saves entries that expire early, and one whose clock is ahead has its entries set to the resolver's clock, again at each sync and with a row written each time, until that clock passes them. A link cleaned and left at once relies on the `keepalive` push leaving the phone in the background; when it does not, the link reaches the store at the next full sync on that device.

Verified on 2026-12-02 in headless Chromium through playwright-cli, with three separate browser sessions as three devices, against the dev server at `http://localhost:5173` and the resolver under `wrangler dev` on `http://localhost:8788` with throwaway tokens. Two sessions saved the personal address and each made its first sync on return to the main page. In the first, with the history request held for 3 seconds by a route, a click on the target with `https://example.com/?utm_source=newsletter&fbclid=abc` on the clipboard showed `All clear!` after 55 ms with `https://example.com/` on the clipboard; the push with the entry left at 56 ms, the resolve answer came at 59 ms, and a second push carried the title `Example Domain` at 60 ms. In the second session, which had an empty history, a `focus` event brought the entry with its domain and title, and it was still there after a reload. The third session saved the shared address: its clean of an `example.org` link made a resolve request and no history request, its history stayed its own, and the first session did not receive it. The entries are `browser-history-sync-desktop` and `browser-shared-address-desktop` in `tests.yaml`.

### Settings

The settings page only exposes site-specific URL transforms:

- `x.com` -> `fxtwitter.com`
- `reddit.com` -> `redlib.freedit.eu`
- `youtube.com` / `youtu.be` query cleanup

Settings behavior:

- Global cleanup, meaning redirect unwrapping, tracking-parameter cleanup, fragment cleanup, URL extraction from share text, and plain-text cleanup, is not exposed in settings and continues to apply by default. The three generic URL rules are `cleanup` entries in the registry with an `enabledTransforms` key each, so a test can switch one off, but `settings-storage.js` only persists `siteRules` and the settings page only renders those.
- The initial HTML includes a settings loading row for the case where the script has not run, but `init()` replaces it at once: it renders the toggles from `siteRules` with the default states and the inputs disabled, sets the form `aria-busy`, and only then awaits `readDomainTransformSettings()`. When the read settles, `ui.applyDraft()` moves the inputs to the saved states and reads `offsetWidth` to commit them while the form is still busy, so the switch transition does not play on load, then `setLoading(false)` enables the inputs and the save button. The page therefore has its final height from its first frame, which matters for the arriving view transition
- `settings.html`'s module script is marked `blocking="render"` by the `renderBlockingScriptPlugin` in [`../vite.config.mjs`](../vite.config.mjs), driven by `renderBlockingScript: true` on the page in [`../site.config.mjs`](../site.config.mjs). The source HTML has no such attribute because Vite rewrites the tag during the build; the plugin adds it in the dev server and in `dist/`. Browsers without the attribute ignore it and paint the toggles a frame later at most
- The settings form starts with `aria-busy="true"` and the save button disabled; `settings.js` clears both once saved settings are loaded or defaulted.
- If settings cannot be read, the page falls back to default-enabled domain rules, renders the toggles, and reports `Settings could not be loaded. Defaults are shown.`
- Settings are staged in memory while the user changes toggles.
- The save action uses a square icon button with `/assets/icon_save.webp` and adjacent text.
- The save label starts as `Confirm and go back to cleaning`.
- The save label changes to `Save changes and go back to cleaning` when staged settings differ from saved settings.
- On save, the settings controller writes through `storage.writeDomainTransformSettings(...)` and navigates back to `/`.
- Malformed settings storage falls back to default-enabled domain rules.
- Missing transform IDs fall back to each transform's `defaultEnabled` value.

Link resolver field:

- A `Your link resolver` section sits below the toggles in `settings.html`: an `h2`, one input, and a `role="status"` line of its own, `#settings-resolver-status`. The existing `#settings-status` keeps reporting storage failures
- The input is `type="url"`, `inputmode="url"`, `autocapitalize="off"`, `autocomplete="off"`, `spellcheck="false"`, placeholder `https://yourendpointgoeshere?token=xxxxxxx`, labelled by the heading. The section has no help text; the placeholder shows the shape of the address, token included. It is the first text input in the app, so the keyboard check on the iPhone is a listed gap. It starts disabled and `ui.setLoading()` enables it with the toggles, and `ui.applyDraft()` fills it with the saved endpoint
- The form carries `novalidate`. Without it the browser's own bubble for `type="url"` fires on submit and preempts the status line; the controller does all the checking
- `input` events keep `state.draftEndpoint` and clear the resolver status. `ui.hasChanges()` is true when the toggles differ or `resolverEndpointsEqual(draftEndpoint, savedResolver.endpoint)` is false, and `ui.syncSaveLabel()` switches between `Confirm and go back to cleaning` and `Save changes and go back to cleaning` on it, or shows `Checking the resolver...` while `state.isCheckingResolver` is set
- `actions.save()` runs on submit: the site-rule write as before, and on its failure the storage message and no navigation. Then, only when the trimmed field differs from the saved endpoint, `resolverSettings.save(endpoint)`:
  - empty: `writeResolverSettings({ endpoint: null, manifest: null })`, no network
  - not accepted by `parseResolverEndpoint()`, which takes `https:` anywhere and `http:` only on `localhost`, `127.0.0.1`, and `[::1]`: the status `That address is not a Clean My Link resolver.`, no request
  - otherwise `ui.setCheckingResolver(true)` disables the save button and sets the checking label, leaving the field enabled so the keyboard does not close under the user, and `app.resolver.fetchManifest(endpoint)` runs with its 5 second timeout. A `ResolverError` maps `network` to `Could not reach the resolver.`, `unauthorized` to `The resolver rejected the token.`, and everything else to `That address is not a Clean My Link resolver.`; the previous value stays saved, the field keeps the attempt, the button is enabled again, and the page stays
  - on success `writeResolverSettings({ endpoint, manifest })` stores the trimmed endpoint with the `{ fetchedAt, hosts, features }` the client returned; a write failure shows the storage message and stays
- Only after every write succeeded does the page navigate to `/`. A submit during the check is ignored
- `createSettingsApp()` takes `fetchObject`, defaulting to `globalThis.fetch`, `now`, and an optional `resolver` client, so the tests inject a fake `fetch` and a fixed clock

Settings storage:

- Storage key: `clean-my-link-transform-settings`
- Stored shape: `{ version: 1, enabledTransforms: { [transformId]: boolean } }`
- Only site-rule transform IDs are serialized; any global cleanup IDs are ignored by normalization.
- Settings use the same IndexedDB key/value store, copy-and-keep localStorage migration, and localStorage fallback path as history.

Resolver storage:

- Storage key: `clean-my-link-resolver`
- Stored shape: `{ version: 1, endpoint, manifest }` with `manifest` as `{ fetchedAt, hosts, features }`. An unset resolver has `null` for both fields. The endpoint carries its token and is stored in IndexedDB in plain text
- `src/storage.js` exposes `readResolverSettings()` and `writeResolverSettings(settings)` on both adapters, through the same migration and fallback paths as the other keys. Reads return the normalised record without the version
- `cacheResolverManifest(endpoint, manifest)` refreshes the manifest only for the current address. IndexedDB checks and writes in the same transaction. The localStorage fallback writes the cached manifest separately and reads it only when it matches the saved address and is current
- Normalisation on read, in `normalizeResolverSettings()` in `src/settings-storage.js`: the endpoint must pass `parseResolverEndpoint()` or the whole record falls back to `{ endpoint: null, manifest: null }`; the endpoint is trimmed; `hosts` and `features` must be arrays of strings, else `[]`; `fetchedAt` must be a finite number, else `0`; a missing or malformed manifest becomes `{ fetchedAt: 0, hosts: [], features: [] }`. `resolverEndpointsEqual()` compares two endpoint strings after trimming, with `null` and an empty field equal, and is what the settings page uses for the save label
- The IndexedDB adapter's `readRaw(key)` used to hardcode two keys in its branch for when the database cannot open, history or settings. It now returns the fallback storage's raw string for whatever key it was given, and every caller parses its own string, so the third key needed no third branch and a fourth would need none either. When neither IndexedDB nor a fallback storage exists, every key reads as its default instead of throwing

Localhost development helper:

- On `localhost`, `127.0.0.1`, and `[::1]`, `app.dev.installHelpers()` exposes `window.resetAppCache(...)`.
- `window.resetAppCache({ reload = true })` unregisters local service workers, clears Cache Storage, and optionally reloads the page.
- The helper is intended for local iteration when the service worker's cache-first behavior would otherwise keep stale assets in the browser.
- Service worker registration is skipped in Vite dev mode through `import.meta.env.DEV`, so local HMR is not controlled by a production worker.

### `index.html` and `settings.html`

The main page heading is a visually hidden `h1` that always reads `Clean My Link`. Below the status, `.clean-stage` with `data-state="idle"` and `data-mode="paste"` holds a hidden `output` element with `aria-hidden="true"` for the transformation display, then the paste target: `<button id="clean-button" class="paste-target clean-button" type="button">` with the `.clean-button-label` span reading `Click to paste a link here` and the spinner markup. The output comes first in the DOM so the row reads text then button in the Copy state, which matches the visual order and the tab order. There is no form, no label, and no text field, so nothing on the page can open the on-screen keyboard. The settings link sits after `main` in the DOM, so the tab order is the target, the credit link, history links, then settings; it is `position: fixed`, so its place on screen does not change. The status line is `<p id="status-message" class="status-message" role="status">`, empty in the HTML. The default status depends on history: `ui.defaultStatus()` returns `config.defaultStatus`, `Remove junk parameters from any URL you paste or drop in.`, while `state.historyEntries` is empty and `config.returningStatus`, `cleanmylink`, once it holds a link, so a returning user's first sight of the app is its name. Expired entries are pruned on load, so a history that has only expired entries counts as empty, and a text-only clean never counts because it is not saved. `init()` writes the default straight into `textContent` right after `history.load()`, with no height easing and no `is-swapping` fade, so the first message appears as if it had been in the page; the HTML ships no text so a returning user never sees the first-run message swap out. `ui.setStatus()` falls back to `ui.defaultStatus()` for an unknown key, and the return from update mode uses it too; `role="status"` gives it polite, atomic live-region semantics, so `ui.setStatus()` only needs to replace `textContent`. The status keeps the former heading's visual style through `.status-message`, including an explicit `font-weight: 700`, because the headline font ships only in weight 400 and the browser synthesizes the bold. `.visually-hidden` is the shared utility for off-screen text.

The settings form carries `novalidate` and holds, after the toggle list, a `section.settings-resolver` labelled by its `h2`, with the help paragraph, the `#settings-resolver-endpoint` input, and the `#settings-resolver-status` line, then the existing `#settings-status` and the save row.

Each HTML entry keeps a small `<head>` containing an `<!-- app-head -->` marker. During the Vite HTML transform, `vite.config.mjs` injects generated head tags from `site.config.mjs`.

Shared generated head metadata:

- character set, viewport, theme color, and referrer policy
- the viewport meta is `width=device-width, initial-scale=1, interactive-widget=resizes-content`, so Chrome on Android shrinks the layout viewport for the on-screen keyboard; Safari ignores the extra directive
- restrictive `Content-Security-Policy` meta tag: the production policy in the build, the development policy under the dev server
- shared Open Graph and Twitter image metadata
- manifest and icon links
- stylesheet link to `/src/styles.css`, which Vite fingerprints in production

Page-specific generated metadata:

- title
- description
- Open Graph title and description
- Twitter title and description

The Vite build inputs are derived from the same page registry, so adding a new HTML entry should start in `site.config.mjs`.

The body contains only two user-facing sections:

- hero/action panel
- recent-links panel

It also includes a settings link using `/assets/icon_settings.webp`; the link is positioned top-right on mobile and bottom-right on desktop.

### `src/styles.css`

The CSS matches the current product direction:

- dark background with subtle grid
- restrained card styling rather than marketing-heavy chrome
- mobile layout is a flex column: `body` is `height: 100dvh` with `overflow: hidden`, `.app-shell` and `.app-column` are flex columns that fill it, `.history-section` takes the remaining height with `flex: 1 1 auto; min-height: 0; overflow-y: auto`, and `.hero-stage` is `flex: none` at the bottom with the mobile gutters as its only padding. It has no `env(safe-area-inset-bottom)` padding: the viewport meta has no `viewport-fit=cover`, so the inset is always zero, and without `cover` Safari already keeps the page above the home indicator in the browser and in the home-screen app
- the visual order on mobile comes from `order` on `.history-section` and `.hero-stage`, so the DOM keeps the hero first
- below `580px` the hero keeps the mobile gutters; from `580px` the `34rem` column already fits inside the viewport with its gutters, so the hero panel fills the column, which keeps the width the old fixed panel had
- `.settings-page` and the `960px` desktop breakpoint reset `body` to `display: block`, `height: auto`, and `overflow: auto`, so the settings page and the desktop grid scroll normally
- on desktop the page itself scrolls once the history is taller than the window, so `.hero-stage` is `position: sticky; top: 2.25rem; align-self: start` in the grid, with its `min-height` of one viewport less the shell's `4.5rem` of padding. The stage keeps that one-viewport box in place and centres the hero panel in it, so the panel stays in the middle of the window while the history scrolls by. Without `align-self: start` the stage stretched to the history's height and the panel was centred in the whole column, off-screen below a long list
- the history section is not an `.app-panel`; its mobile rules are its own, and the `960px` block gives it the panel border, background, shadow, blur, `1.25rem` padding, and `1.2rem` gap directly. Between `540px` and `959px` the section therefore keeps its `3.25rem` top padding, mobile gutters, and `0.9rem` gap, where the old `.app-panel` media rules used to override them
- `.clean-stage` is a flex row aligned to the bottom, or to the top under `is-resizing` so the control keeps its top edge while the row eases, with a `0.6rem` gap and `min-width: 0`, because the hero panel is a grid and the output's min-content width would otherwise be an unbroken URL. It declares `--field-line` and `--field-padding`, which the output and the target share
- `.clean-output` is the box: `--field-line`, `--field-padding`, a `1px` solid `--line-strong` border, the dark field background, a `16px` monospace font, a single-line minimum height, and a five-line `max-height` with internal scrolling. It takes the remaining width with `flex: 1 1 0`, adds `white-space: pre-wrap` and `overflow-wrap: anywhere`, so line breaks in the source text survive and an unbroken URL wraps instead of widening the panel, and `pointer-events: none`. `.clean-output[hidden]` keeps `display: none` against the block display. Under `.clean-stage[data-mode="copy"]` it gets pointer events and `user-select: text`, so the selected clean string can be copied
- `.paste-target` is the same box as a button: the output's metrics with a `2px` dashed accent border at reduced opacity and the padding reduced by `1px` on each side so the height matches, the muted colour, the copy font at `16px`, left-aligned text with no uppercase, `cursor: pointer`, and the box's own transitions. It overrides the accent typography that `.clean-button` sets for the push-button modes, so it has to stay later in the stylesheet. `:active` makes the border solid in the accent colour and lightens the background one step with no translate; `:focus-visible` shows the shared focus ring; `:disabled` shows the progress cursor. Hover, inside `@media (hover: hover)`, turns the border solid and brighter and brightens the label. The spinner inside it uses accent colours against the dark background, and `.push-button.is-loading` keeps the lighter gradient for the push-button modes only
- `.app-panel-hero.is-dragover .paste-target` switches the dashed border to solid accent while a text drag is over the panel
- `.clean-stage[data-state="cleaning"] .paste-target` and `[data-state="done"] .paste-target` are `display: none`, so the output takes the target's place in the row without moving anything. In `copy` mode the control no longer carries `paste-target`, so it stays visible: `.clean-stage[data-mode="copy"] .clean-button` is `flex: none; width: auto; min-width: 6.5rem` beside the output, and `.clean-stage[data-state="update"] .clean-button` is `flex: 1 1 auto` across the row
- `.tok-removed` starts with a transparent line-through, `.tok-added` starts at `font-size: 0` and `opacity: 0`. Under `.clean-output.is-animating`, removed tokens dim to the muted color and their strike line appears over 160 ms, then removed tokens shrink to `font-size: 0` and fade out while added tokens grow to `1em` and fade in over 240 ms after a 120 ms delay, about 360 ms in total. With the 300 ms reveal and the 500 ms hold the whole display takes about 1.2 s, tuned on the device round to match how fast the status and the history react. Shrinking `font-size` collapses inline text even across wrapped lines, which a width transition cannot do. Both token kinds use `vertical-align: top`, because a zero-size inline box aligned on its baseline would stretch the line box under the fixed `--field-line` height
- `.status-message.is-pulsing` runs a 520 ms `status-pulse` keyframe that tints the status with the accent and scales it by 3% from its left edge, for unchanged results. `.status-message.is-swapping` runs a 180 ms `status-swap` opacity fade whenever the status text changes, and the combined selector lists both animations so neither drops the other
- `.hero-copy.is-resizing`, `.clean-output.is-resizing`, and `.clean-stage.is-resizing` clip the block's overflow while `ui.easeHeight()` eases its height; the class is only on during the easing. `.hero-copy` has `align-content: start`, so its rows keep their natural size while it is taller than its content. `.clean-output.is-measuring` turns the token transitions off for the collapse measurement
- `.history-item` has no animation of its own. `.history-list.is-entering .history-item` keeps the 180 ms `fade-in` for the first render, and `.history-item.is-new` runs a 320 ms `history-enter-up` from 10px below, which `[data-layout="desktop"]` swaps for `history-enter-left` from 12px to the right, so a cleaned link arrives from the panel's side on both layouts and the older entries do not flicker
- `.settings-panel[aria-busy="true"]` turns off the switch transitions and shows the progress cursor on the toggles while the saved settings are loading, so the switches take their saved states without sliding
- `.settings-resolver` is a grid with the heading in the muted `h2` style, and `.settings-resolver-input` is the output box's look as a field: the dark field background, the `--line-strong` border, the copy font at `16px` so iOS does not zoom into it, the accent border with the shared focus ring on `:focus-visible`, and the progress cursor at reduced opacity while disabled. `.settings-status:empty` is `display: none`, so an empty status line takes no space
- `.history-group` is a block, not the flex row of `.history-item`. `.history-group-summary` is a card like the items it opens: it shares the `.history-link` rule for the padding, background, border with its accent edge, radius, and transitions, and its hover and `:focus-visible` rules, and shows the domain in the type of `.history-title` with `cursor: pointer`. It stays `display: list-item`, so it keeps the browser's marker, coloured with `--accent` through `::marker` and, for Safari before 18.4, `::-webkit-details-marker` in a rule of its own. The first version had the muted type of `.history-domain` on no background, which the author found too subdued beside the item cards. `.history-group-list` is the outer list again, with no bullets and the same `0.6rem` gap, that gap above its first item, and a `0.75rem` left indent. In the `960px` block the group's `details` takes the width of `.history-link`, `min(100%, 22rem)`, against the right edge. Opening and closing is not animated; an item that arrives inside a group keeps `is-new`, and the group row itself does not animate
- `.history-title` is the bold copy-font line the URL used to be, shown in full with no clamp, as the URL had none; `.history-domain` above it is the muted `0.9rem` weight-400 type with a `0.3rem` gap below it
- `.app-panel-hero.is-dragover` highlights the panel border while a text drag is over it
- one `.push-button` class carries the blue gradient, border, shadow, pressed, hover, focus-visible, and disabled-cursor rules for the control in its `copy` and update modes, the settings link, and the settings save button. `.clean-button` only adds its size and typography, `.settings-link` and `.settings-save-button` only add the square icon sizing and their own positioning or disabled opacity
- `touch-action: manipulation` is declared once on `html`; descendants inherit the effective value, so no other selector repeats it
- two-column product layout on desktop
- startup loading styles for storage-backed history and settings content
- settings page styles for the domain-toggle form
- `.visually-hidden` utility for screen-reader-only text such as the page heading
- cross-document View Transitions API opt-in with a restrained 180 ms root fade and normal navigation fallback
- `.app-panel-hero` and `.settings-panel` share `view-transition-name: panel`, so the hero card and the settings card are one group that travels and resizes between the two pages over 260 ms on a `cubic-bezier(0.2, 0.7, 0.2, 1)` curve. The browser's own cross-fade is kept for the old and new content: its plus-lighter blend keeps the shared card background solid through the swap, where a sequential fade left the card invisible mid-flight. The settings icon and the save button are not named; they fade with the root, because an icon flying across the page to become a different icon read as a gimmick
- no JavaScript calls `document.startViewTransition()`; page-to-page animation is browser-managed through `@view-transition { navigation: auto; }`
- the reduced-motion block turns off the animation on every view-transition pseudo-element, not only the root
- hover refinements only inside `@media (hover: hover)`
- global reduced-motion fallback
- local fonts are referenced from `src/assets/`, so Vite fingerprints them into `dist/assets/`

### Vite build

The production build is:

- `npm run build`
- `vite build`
- `node scripts/generate-sw.js`

Vite writes the deployable site to `dist/`. That output contains the app shell, `index.html`, `settings.html`, bundled and fingerprinted JS/CSS/font assets, files copied from `public/`, and the generated `sw.js`.

`references/`, `test/`, `scripts/`, and `src/` are not publishable production artifacts. `test/build.test.js` checks that those directories are absent from `dist/`.

Build-step details:

- `vite.config.mjs` uses `transformIndexHtml` to inject shared and page-specific head metadata from `site.config.mjs`.
- `vite.config.mjs` derives `build.rollupOptions.input` from the same page registry used for metadata.
- `test/build.test.js` verifies that built HTML pages receive generated metadata, that the source marker is removed from `dist/`, that the stylesheet is fingerprinted, and that the Netlify CSP header remains aligned with the shared CSP string from `site.config.mjs`.
- Netlify serves the homepage's Settings link as `/settings`. For that same-origin navigation, the worker looks up the precached `/settings.html` document so the link works offline from the first install.
- `site.config.mjs` exports two policies. `contentSecurityPolicy` is the production string, with `connect-src 'self' https:` so the page can reach the link resolver the user chose. `developmentContentSecurityPolicy` is the same string with `http://localhost:* http://127.0.0.1:*` appended to `connect-src`, for the fake resolver on `http://localhost:8787`. The dev server is not exempt from the meta tag: `appHeadPlugin()` runs its HTML transform in dev too, so `renderHeadTags(page, { development })` picks the development string when Vite signals the dev server through `context.server`, and the production string otherwise. `dist/` and the Netlify header carry the production string only; `test/build.test.js` asserts the built HTML contains neither `localhost` nor `127.0.0.1`, and calls the exported plugin's handler with and without a `server` on the context. Checked on 2026-10-18 by fetching the dev page and the built page: they carry the two different strings

### `src/sw-template.js` and `dist/sw.js`

The source service worker is a template. `scripts/generate-sw.js` reads the completed `dist/` tree after Vite runs, replaces placeholders, and writes `dist/sw.js`.

The generated service worker uses a versioned cache name:

- `APP_VERSION` is generated at build time from the package version, git short SHA, and a build ID or timestamp
- `CACHE_NAME` is derived from `APP_VERSION`
- `APP_SHELL` is generated from the actual files in `dist/`, excluding `sw.js` itself

Current behavior:

- pre-caches the app shell on install
- deletes old Clean My Link caches on activate and preserves other apps' caches
- claims clients after activation
- listens for `{ type: "SKIP_WAITING" }`
- handles only GET requests for the exact precached app-shell URLs and the extensionless Settings navigation
- leaves `no-store` requests, including same-origin resolver calls, to the browser
- uses the current version's cache and falls back to the network on a miss

### `public/manifest.webmanifest`

The manifest currently defines:

- standalone display mode
- background and theme colors
- 192px and 512px icons
- install name and short name

## The resolver

[`../resolver/`](../resolver) holds the link resolver, one implementation of the contract. It was built in a separate repository and added here on 2026-11-30. Its documentation is [`../resolver/README.md`](../resolver/README.md): hosting, configuration, the Workers notes, and the code layout. This section records how it sits in this repository.

- It is its own npm project, with its own `package.json` and `package-lock.json`, and not an npm workspace. Netlify installs and builds the root only, so the app's build never installs Wrangler, workerd, Vitest, or TypeScript, and someone hosting a resolver installs nothing of the app's
- The two projects keep their own tools: the app is plain JavaScript tested with `node --test`; the resolver is TypeScript, `strict` with `noUncheckedIndexedAccess`, tested with Vitest. The root `npm test` runs the app's tests only. `npm run test:resolver` runs the resolver's from the root and needs `npm install` inside `resolver/` first
- [`../contract/`](../contract) is the one thing they share. `resolver/test/contract.test.ts` reads the fixtures in place, so a contract change, its fixture, the client change, and the resolver change can be one commit
- `resolver/wrangler.jsonc` is generic and holds nothing of any one deployment: the Worker is named `cleanmylink-resolver` and answers on the deploying account's `workers.dev` address, which is what `npm run deploy` publishes for anyone who clones the repository
- A deployment of one's own, such as a custom domain, goes in `resolver/wrangler.local.jsonc`, a full copy of the configuration that is gitignored and published with `npm run deploy:local`, which passes it to Wrangler with `--config`. The author's deployment is such a file, so its Worker name and hostname are not in the repository. A Worker's name is its identity on Cloudflare: the `RESOLVER_TOKEN` secret and the custom domain belong to the Worker of that name, so the local file keeps the name the Worker was first deployed under. Wrangler has no way for one configuration to extend another, so the local file repeats the shared settings and is kept in step by hand
- Deploy credentials are a Wrangler OAuth login with chosen scopes, not the default grant, which asks for write access to every product Wrangler knows across the account. The resolver needs `account:read`, `user:read`, `workers_scripts:write`, and `workers_tail:read` for `wrangler tail`; a Custom Domain adds `zone:read` and `workers_routes:write`. `ssl_certs:write` in the default grant is for mTLS certificates and is not needed. The resolver README lists them under Deploy credentials. `wrangler whoami` warns about every default scope left out, comparing the grant against `DefaultScopeKeys` in Wrangler and changing nothing. The author logged in again on 2026-12-05 with those six scopes and `pages:write`, the last for Pages projects outside this repository. With the new grant, `wrangler secret list --config wrangler.local.jsonc` listed `RESOLVER_SHARED_TOKEN` and `RESOLVER_TOKEN`, and `wrangler deploy --dry-run --config wrangler.local.jsonc` listed the Durable Object and the rate limit. A dry run does not reach the zone, so the Custom Domain under these scopes is checked by the next `npm run deploy:local`; should it fail on the zone's Workers routes, `workers:write` is the scope to add
- `worker-configuration.d.ts`, the Workers runtime types, is generated by `npm run cf-typegen`, which `npm run typecheck` runs first, and is gitignored. Nothing in the code refers to the generated bindings interface, so a clone without `.dev.vars` typechecks
- The rate limit is injected like `fetch`: `Deps` in `src/app.ts` has `limit(env, key)`, true when the request may go on, and `src/index.ts` builds it from the `RESOLVER_LIMITER` rate limit binding. The adapter reads the binding as `unknown` and checks it has a `limit` function before using it as the runtime's `RateLimit` type, so the generated bindings interface stays unused, and a configuration without the block, such as a `wrangler.local.jsonc` not yet brought in step, runs with no limit. Other platforms and most tests pass no limiter and get no limit. The key is the token's role, never the token: `personal`, `shared`, or `personal-history` for a history request. `handle()` asks after the token check, the manifest, the `url` checks, and the cache lookup, right before the chain, so only a request about to fetch counts, `HEAD` included, and `OPTIONS`, a wrong token, the manifest, a bad `url`, and a cached answer are never counted or refused; a `429` is not a `200`, so it is never cached. A limiter that throws or rejects lets the request through and writes `limiter error`, and nothing else, to `console.error`. That is decided in `app.ts`, so any injected limiter gets the same treatment, and the adapter has no `try`/`catch` of its own: the limit guards against accidents and must not become a way for the resolver to fail. The limit, 60 per 60 seconds under `namespace_id` `7301`, sits in `wrangler.jsonc`, since Cloudflare takes it from there and not from `vars`, and the local configuration repeats it.
- Two tokens, two roles. `RESOLVER_SHARED_TOKEN` is an optional secret beside `RESOLVER_TOKEN`; `Config` in `src/config.ts` has `sharedToken: string | null`, `null` when the variable is unset or empty, and a value equal to `RESOLVER_TOKEN` is a configuration problem, `500 misconfigured`, because one value for both would make the role depend on which comparison came first. `roleOf()` in `src/app.ts` replaces the single comparison: it always runs `tokensMatch()` twice, against the personal token and against the shared one, or the personal one again when there is no shared token, and yields `personal`, `shared`, or `null` for `401 bad-token`. Everything after the check works from the role: it is the limiter's key, so the group on the shared token has its own allowance of 60 a minute; it decides whether the manifest lists `history`; and the log line ends with ` shared` for the shared role, after ` cache` and ` history`, so the owner can tell the group's use from their own. The result cache keeps its key, the request URL, so each token has its own cached answers. A shared address is for a few people the owner trusts a little: there is one shared token, and revoking it means replacing it and sending the new address to the others
- History is injected like the limiter: `Deps` has `history(env)`, which answers a `HistoryStore`, `{ sync(incoming, now): Promise<HistoryEntry[]> }`, or `undefined`. Without it, or without a store, the feature is absent: no `history` in the manifest and `403 no-history`. `features(config, role, hasHistory)` in `src/config.ts` lists `history` for the personal role with a store only
- `src/history.ts` is portable and pure: the entry type, `HISTORY_TTL_MS` and `HISTORY_LIMIT`, `normalizeEntries(value, now)` with the caps and `cleanText()` of `src/html.ts`, and `mergeHistory(stored, incoming, now)`, which returns `{ entries, upserts, deletes }` so a store writes only what changed: nothing for a push of what is saved, the link and the one it pushed out for a new link on a full list. It mirrors `src/sync.js` in the app, and the two are held together by the fixtures in `contract/history/`, which both sides play
- The history route in `handle()`: a request with a `history` parameter, whatever its value, is a history request, and `url` beside it is ignored. `OPTIONS` answers first, with `Access-Control-Allow-Methods: GET, POST`. A history request that is not a `POST` answers `405` with `history takes POST` and `Allow: POST, OPTIONS`; a `POST` without `history` stays `405` with the message the `error-method` fixture has. Both come before the token check, as `405` did before. After the token check, `syncHistory()` needs the personal role and a store, `403 no-history` otherwise, before the body is read; asks the limiter under `personal-history`, with the same failing-open rule through the shared `countAgainstLimit()`; reads the body through `readBody()`, which refuses a declared `Content-Length` over 1 MB and stops a streamed body at 1 MB, `413 too-large`; parses it as JSON whatever its type, `400 bad-body` when that fails or there is no `entries` array; normalises the entries with the app's `now()`; and answers `{ version: 1, entries }` with what `store.sync()` returned. A store that throws is `502 upstream` through the existing error path, with only the error's name logged. The log line has no hostname: `POST 200 - 0 hops 41 ms history`
- `src/index.ts` holds the `HistoryStore` Durable Object class and the adapter, and stays the only file with Workers-only code, `import { DurableObject } from "cloudflare:workers"` among it, so `test/portability.test.ts` is unchanged. The class extends `DurableObject<ResolverEnv>` and implements the `HistoryStore` interface, imported under another name. There is one object, `idFromName("history")`: the store belongs to the deployment and not to the token, so replacing the personal token keeps the saved links. One table, created in the constructor: `entries (url TEXT PRIMARY KEY, timestamp INTEGER NOT NULL, meta TEXT) WITHOUT ROWID`, with `meta` as JSON. `sync()` reads the table, runs `mergeHistory()`, and writes the deletes and the upserts; the SQL API is synchronous and nothing is awaited between the read and the last write, so two devices pushing at once cannot lose an update. It then arms the alarm for the oldest entry's expiry when none is armed or the armed one is later; `alarm()` deletes what has expired and arms again while rows remain. Rows are deleted with SQL and never with `storage.deleteAll()`, which drops the table while the constructor that creates it does not run again. The adapter reads `env.RESOLVER_HISTORY` as `unknown` and checks it has `idFromName` and `get` before using it as `DurableObjectNamespace<HistoryStore>`, like the limiter's, so the generated bindings interface stays unused and a configuration without the block runs without history. The Worker calls the object through RPC, `stub.sync(incoming, now)`
- `resolver/wrangler.jsonc` has the `durable_objects` binding `RESOLVER_HISTORY` for the class `HistoryStore` and the migration `v1` with `new_sqlite_classes`, the kind of Durable Object the free plan allows. The author's `wrangler.local.jsonc` got the same two blocks on 2026-12-02; it is gitignored, so the change is on the author's machine only
- The Durable Object class is the one piece of the resolver its tests do not run: `@cloudflare/vitest-pool-workers` 0.23.0 requires Vitest 4 and the resolver is on Vitest 5.1.0. The tests use `memoryStore()` in `test/helpers.ts`, built on the same `mergeHistory()`, and the class was checked by script under `wrangler dev`, below
- `.dev.vars`, the local development token, and `.wrangler/` are ignored by both `.gitignore` files; `wrangler.local.jsonc` by the resolver's
- Ports: Vite dev 5173, Vite preview 4173, the fake resolver 8787, `wrangler dev` 8788. All four run side by side, and the fake resolver stays the way to work on the app without a token
- The repository is MIT licensed, the resolver included

Verified on 2026-11-30 from `resolver/` in this repository, without a `.dev.vars`: `npm test` passes 249 tests and skips `error-rate-limited`; `npm run typecheck` is clean; `wrangler deploy --dry-run` builds for `wrangler.jsonc` and for the author's `wrangler.local.jsonc`; and Wrangler's own configuration reader resolves the first to `cleanmylink-resolver` on `workers.dev` and the second to the author's existing Worker on its custom domain with `workers.dev` off.

The author's Worker was deployed from `resolver/` on 2026-11-30. It took the new version and kept its `RESOLVER_TOKEN` secret and its custom domain. Checked from outside without the token: `401 bad-token` for a request with no token or a wrong one, which also shows the configuration parses and the secret is set, since a missing token answers `500 misconfigured` first; `405` for `POST`; `204` with the CORS headers for `OPTIONS` from the app's origin; and no CORS headers for another origin. A resolve with the production token, through the app, is the remaining check.

Verified on 2026-12-02 from `resolver/`, for the rate limit, before any deploy: `npm test` passes 261 tests and skips none; `npm run typecheck` is clean; `wrangler deploy --dry-run` lists `RESOLVER_LIMITER (60 requests/60s)` as a Rate Limit binding for `wrangler.jsonc` and for the author's `wrangler.local.jsonc`; and under `npm run dev`, by script, 70 links from `https://example.com/?n=1` to `?n=70` resolved in 21 seconds answered exactly 60 `200` then 10 `429` with the `error-rate-limited` body, the manifest still answered `200`, `?n=1` answered `200` from the cache with ` cache` on its log line, and nothing wrote `limiter error`.

The author's Worker was deployed with the binding on 2026-12-02, from `ee55f94` with `npm run deploy:local`. The deploy output listed `RESOLVER_LIMITER (60 requests/60s)` as a Rate Limit binding and kept the custom domain. Checked about 25 seconds later, straight against the Worker rather than through the app: a wrong token answered `401` and the production token the manifest, so the secret stayed; `https://bit.ly/2QglpGx` expanded to its bizjournals.com article in 346 ms, without `meta`; and a scripted burst of 80 different links over 21 seconds, from one location, answered 61 `200` then 19 `429` with the `error-rate-limited` body, the `bit.ly` resolve 40 seconds earlier likely counting in the same minute. Nothing answered other than `200` or `429`, and the manifest still answered `200` after the burst.

Verified on 2026-12-02 from `resolver/`, for the two tokens and the history, before any deploy: `npm test` passes 346 tests and skips none; `npm run typecheck` is clean; `wrangler deploy --dry-run` lists `RESOLVER_HISTORY (HistoryStore)` as a Durable Object beside the rate limit. Under `wrangler dev`, Wrangler 4.158.0, by script against the real object, with a fresh local state per case: every `200` fixture in `contract/history/` answered its list, with timestamps moved to the real clock, and a plain read afterwards answered the same list; the other fixtures answered their `400`, `403`, `405`, and the manifest with `history`; the shared token's manifest had no `history`; four pushes sent at once all landed. An identical push of 100 entries followed by a read left the object's SQLite file and its write-ahead log untouched, a late title changed them and one row then had a `meta`, and one new link on a full list left 100 rows without the oldest. Three entries seeded 6, 12, and 20 seconds short of 72 hours were deleted with no request made, at 6.0, 12.0, and 19.5 seconds, the alarm re-armed each time for the oldest entry left and not armed once the table was empty. The log held `POST 200 - 0 hops … ms history`, `POST 403 - 0 hops … ms history shared`, and `GET 200 - 0 hops … ms shared`, and no token and no link.

The author deployed the Worker with `npm run deploy:local` on 2026-12-02 at 22:13 UTC. Checked from outside without a token: `OPTIONS` answers `204` with `Access-Control-Allow-Methods: GET, POST` for the app's origin; a `POST` with `history` and a wrong token answers `401 bad-token`, which the previous version answered with `405`, and which also shows the configuration parses and `RESOLVER_TOKEN` survived, since a missing token answers `500` first; a `GET` with `history` answers `405` with `history takes POST`; and a `POST` without `history` still answers `405`. `wrangler secret list` shows `RESOLVER_TOKEN` alone, so there is no shared address yet. Not checked, because it needs the production token: that the manifest lists `history`, which shows the Durable Object binding and its migration took on the custom domain, and a first sync. The app's sync code is not on the production site until the frontend is deployed as well.

## Security notes

Current security-relevant measures in the codebase:

- only `http` and `https` URLs are accepted as links
- stored history is treated as untrusted input
- user content is rendered through safe DOM APIs
- external links use `noopener noreferrer`
- CSP disallows remote scripts, objects, and forms. `connect-src` is `'self' https:`, widened from `'self'` on 2026-10-18 so the page can reach the link resolver the user chose in settings, whose host cannot be known ahead of time. `script-src`, `style-src`, `img-src`, `object-src`, `base-uri`, and `form-action` are unchanged, so under `script-src 'self'` the loosening only matters to code the user already chose to run. CSP and CORS are two different gates on the same request: CSP is the policy the page imposes on itself, CORS is the resolver's allow list of origins that may read its answers. The dev server injects a development policy that also allows `http://localhost:*` and `http://127.0.0.1:*`; it never reaches `dist/`
- the HTML CSP meta tag is generated from `site.config.mjs`, and `test/build.test.js` asserts the Netlify response header matches the same policy string
- the service worker caches only the built app shell at install time
- a personal resolver syncs eligible history entries associated with that address. The resolver saves up to 100 cleaned links in its live history for up to 72 hours. SQLite point-in-time recovery has a separate retention window documented in the resolver README. The client keeps links with credentials or fragments local and validates incoming entries before displaying them. A shared address resolves links and the owner's log shows the hostname of each link the group resolves
- the resolver endpoint, token included, is stored in plain text in IndexedDB like history. Browser requests omit cookies and use no custom headers. A resolve sends the offline-cleaned URL with its fragment removed and skips URLs with a username or password. A resolved URL reaches the clipboard and history only after the full local pipeline accepts it as an `http(s)` URL

## Validation status and gaps

Current automated coverage:

- transform behavior in [`../test/transforms.test.js`](../test/transforms.test.js)
- tokenizer and token diff behavior in [`../test/diff.test.js`](../test/diff.test.js)
- settings storage, domain-only settings behavior, and transform-setting default normalization in [`../test/storage.test.js`](../test/storage.test.js)
- resolver settings normalisation, the endpoint rules, the manifest defaults, and the key-agnostic fallback read in [`../test/storage.test.js`](../test/storage.test.js)
- the resolver client over the contract fixtures, with the fixtures themselves checked for shape and lossless normalisation, in [`../test/resolver.test.js`](../test/resolver.test.js)
- the history merge against every `200` fixture in `contract/history/`, untrusted entries, and the links that stay on the device in [`../test/sync.test.js`](../test/sync.test.js); `hasHistory()` and `syncHistory()` in [`../test/resolver.test.js`](../test/resolver.test.js)
- the history sync in [`../test/app.test.js`](../test/app.test.js): the full sync after the manifest refresh on start and on focus, visibility, and online, one at a time with one more run after a request during one, the quick push with `keepalive` after a clean and after a late title, the merge that keeps local-only entries, the untrusted answer, the quiet unchanged and failed outcomes, the links held back, no request without the feature, offline, or without a resolver, and the abort on `pagehide` that spares the push
- settings page controller behavior, including settings-read fallback, loading-state clearing, and the resolver field with its validation, messages, busy state, and writes, in [`../test/settings.test.js`](../test/settings.test.js)
- history `meta` loading, de-duplication inheritance, late attachment, title rendering, the URL-only share payload, and the manifest refresh on start in [`../test/app.test.js`](../test/app.test.js)
- the resolver flow in [`../test/app.test.js`](../test/app.test.js): the awaited path with the promise-valued item, the pending display and the diff to the outcome, the decision window and the late meta, the two-write fallback and its refused second write, the background path with the in-place re-render, the pruned entry, the abort on re-clean and on `pagehide`, the skips without an endpoint and offline, the silent superseding of a pending write, and reduced motion; the fetch double is answered by hand and respects its abort signal, the clipboard double accepts a `ClipboardItem` with a promise and rejects a pending write when a new one starts
- import safety, startup history loading, malformed history fallback, history expiry pruning, history de-duplication, history limit enforcement, clipboard URL/text cleaning, unchanged-input status, unexpected clipboard failure handling, the transformation display with its transitionend and timeout endings, hold, cancellation, and reduced-motion branch, the refused write-back Copy fallback with the output selection, the paste target in idle and after a clean, plain-text priority and URL-only clipboard reads, the hint when neither clipboard read method is available, document paste including whitespace-only pastes, drop sources, responsive history ordering, saved-link share/fallback behavior, PWA update button states, and the control in update mode for [`../src/app.js`](../src/app.js) in [`../test/app.test.js`](../test/app.test.js)
- the history view in [`../test/history-view.test.js`](../test/history-view.test.js), and history groups, the elements kept between renders, the opening rule, and the scroll with `keepScroll` in [`../test/app.test.js`](../test/app.test.js). `test:unit` runs with Node's own coverage and fails below 100% of lines and of branches of `src/history-*.js`, the two list modules, which reach it; a module that no test file imports would be missing from the report rather than failing it
- build output, generated service worker including its cross-origin early return, generated HTML head metadata, the production and development CSP strings, and Netlify CSP alignment checks in [`../test/build.test.js`](../test/build.test.js)
- the resolver in [`../resolver/test/`](../resolver/test), run with `npm run test:resolver`: the contract fixtures through the app with a fake upstream, headers and CORS on every status, configuration, the token check, the address checks, the hop loop, the head tokenizer and charsets, YouTube through oEmbed, the cache, the rate limit with its injected limiter, the two tokens and their roles, the history rules as pure functions and the history route with a store in memory, the log line, and Workers-only APIs kept out of the core

Current gaps:

- no automated browser test for clipboard permission states
- no automated browser test for service worker registration, update lifecycle, or offline cache reuse
- the resolver's `HistoryStore` Durable Object class is not run by any automated test; it was checked by script under `wrangler dev`
- reduced motion is covered by unit tests with an injected `matchMedia` and by a playwright-cli run with `page.emulateMedia({ reducedMotion: 'reduce' })`, not by an automated browser test
- history groups were checked in headless Chromium only, on 2026-12-04, in `browser-history-groups` and `browser-history-in-place-updates`. Left to the author after deployment, by hand: in Safari on an iPhone and in Firefox, focus kept through a move and the arrival animation kept through a late title, and the tap target of the summary; in any browser, find in page for a title inside a closed group, and that the group is still open after the next clean. The test doubles cannot hold focus, animations, layout, or the timing of `toggle`, which is why these are browser checks

## Local development

Run locally:

```bash
npm run start
```

Current Vite dev server:

- `http://127.0.0.1:5173/`
- use `npm run dev -- --port 5174` when a second developer or browser session needs a separate port

Preview the built production artifact:

```bash
npm run build
npm run preview
```

Current Vite preview server:

- `http://127.0.0.1:4173/`

Run tests:

```bash
npm test
```

Run the resolver's tests, after `npm install` inside `resolver/`:

```bash
npm run test:resolver
```

Fake resolver for the link resolver flow:

```bash
npm run resolver -- --delay 2500 --fail 0.5 --token dev --history
```

`scripts/fake-resolver.mjs` listens on `http://localhost:8787` and serves the `contract/` fixtures: the manifest for a request without `url`, each fixture's recorded response when `url` equals its `request.url`, and for any other `url` an unlisted-host answer with a made-up title, so every link gains a title during development. The fixtures that carry a `request.token` or `request.method` describe the server's own checks and are not matched by `url`; the token check answers `401` with the `error-bad-token` body, a method other than `GET`, `HEAD`, or `OPTIONS` answers `405`, a `url` that is not `http(s)` answers `400`, and a `url` over 8 KB answers `413`. `--delay <ms>` waits before every resolve answer, not the manifest, so the settings check stays quick; `--fail <rate>` answers `502` with the `error-upstream` body at that rate; `--token <value>` sets the expected token, `dev` by default. `--history` adds `history` to the manifest's features and keeps a saved list in memory for as long as the process runs: `POST` with a `history` parameter merges the body's entries into it with `mergeEntries()` from `src/sync.js` and answers the whole list, with `400 bad-body`, `405`, and `413` as the contract has them, so the sync between two browser windows can be worked on without the Worker. Without the flag a history request answers `403 no-history`, as a shared address would. Every response carries `Cache-Control: no-store`, `Content-Type: application/json; charset=utf-8`, `X-Content-Type-Options: nosniff`, and `Access-Control-Allow-Origin` with `Vary: Origin` for `http://localhost:5173`, `http://127.0.0.1:5173`, `http://localhost:4173`, and `http://127.0.0.1:4173`; `OPTIONS` answers `204` with `Access-Control-Allow-Methods: GET, POST`. The log line is the method, the status, the hostname of `url`, `manifest`, or `history`, and the elapsed time, never the query string, which would hold the token and every link. The endpoint to paste into settings is `http://localhost:8787/?token=dev`; the dev server's development CSP is what lets the page reach it.

Verified on 2026-10-18 from the dev server at `http://127.0.0.1:5173/settings.html` in headless Chromium through playwright-cli: saving `http://localhost:8787/?token=wrong` keeps the page, keeps the attempt in the field, and shows `The resolver rejected the token.`; saving `http://localhost:8787/?token=dev` navigates to `/`, the resolver logs the manifest request of the check and a second one from the refresh on app start, and the endpoint shows again on return to settings.

When a local browser session is stuck on stale cached assets, run this in the devtools console:

```js
await window.resetAppCache()
```

Clipboard spike, retired on 2026-10-12. To decide whether the resolver plan's awaited clipboard write could be a single `navigator.clipboard.write()` with a promise-valued `ClipboardItem`, a throwaway page with one button per write, `writeText` now, a `ClipboardItem` with a `Blob` now, and a `ClipboardItem` whose `text/plain` promise settled after 2 s or 6 s, was deployed outside `public/` to the `spike` preview alias with `npx netlify deploy --dir=spike --alias=spike --no-build`, since the clipboard API needs a secure context and a LAN address on the phone is not one. The Netlify CSP header applied there, so the script and stylesheet were separate files.

Results, deploy `6acd48fbefde61e387c3ecd1`, on an iPhone running iOS 27 in Safari and again from the home screen, and on a desktop Chromium browser: `ClipboardItem` and `clipboard.write` exist everywhere, the 2 s and 6 s promise writes resolved and landed on the clipboard, and locking the phone during the 6 s wait changed nothing. WebKit documents the rule in its Async Clipboard API post: `write()` must be called inside the gesture handler, and the Blob promises inside the item may resolve later, while a `writeText()` placed after an `await` is refused. So the single-write awaited path is the one to build, and the two-write fallback only exists for a browser that rejects promise-valued items. Firefox was not run, on purpose. The page's files are gone; `tests.yaml` carries the results under `clipboard-promise-ios` and `clipboard-promise-chromium`. The alias keeps serving the last deploy until something else is deployed to it.

Deploy preview:

```bash
npm run netlify:deploy
```


Deploy production:

```bash
npm run netlify:deploy:prod
```

Netlify uses [`../netlify.toml`](../netlify.toml):

- build command: `npm run build`
- publish directory: `dist`
- `sw.js` and `manifest.webmanifest` revalidate on each request
- built assets under `/assets/*` are cacheable as immutable

The PWA cache version is generated during `npm run build`; do not manually edit `APP_VERSION` in the generated `dist/sw.js`.
