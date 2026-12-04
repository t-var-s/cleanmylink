This plan considers two changes to the front end: adopting a JavaScript framework, with Svelte, Vue, React, and Solid as the candidates, and adopting TypeScript. Both were decided against for now, later on the day it was written: see Decided for now. The rest is kept as the record of the question and is where it is taken up again. It was written on 2026-12-04 together with `frontend_history_groups.md` and `frontend_search.md`, because those two features are what make the question worth asking: they add state to the history list, and a refactor should be judged against the front end as it will be with them, not as it is today.

## Decided for now

On 2026-12-04, by the author:

- No framework and no TypeScript. The effort goes into plain modern JavaScript, and `frontend_history_groups.md`, under How it is built, says what that means for the first feature built this way
- The approach is expected to meet limits, and a refactor is accepted when it does. `frontend_history_groups.md` lists under Limits what counts as one. When one is met, this plan is opened again, and a rendering library for the list is weighed before a framework for the page
- The spike is not run until then
- The oldest browser the app is written for is modern Safari, taken as 17.4 in `frontend_history_groups.md`. This is what lets plain JavaScript use the methods a library used to be brought in for
- Nothing is installed for this. What stands in for the tooling a framework or TypeScript would bring is Node's own test coverage, with thresholds on the new modules

## Decisions so far

- The candidates are Svelte, Vue, React, and Solid, next to staying without a framework
- The framework and TypeScript are two decisions. Either can be taken without the other
- The choice is made on a spike that builds the same piece in each candidate, not on reputation
- Grouping is built first, without a framework. `frontend_history_groups.md` was made actionable for that on 2026-12-04: its list module updates the list in place behind an interface a candidate can be put behind, and it records what that cost under Limits

## The front end today

Measured on 2026-12-04 at commit `1cd7818`.

- Two pages, `index.html` and `settings.html`, each with its own entry module, bundled by Vite 8. One runtime dependency, `idb`, and one development dependency, `vite`
- `src/app.js` is 1,782 lines: one factory, `createApp()`, that returns an object of groups (`resolving`, `syncing`, `history`, `sharing`, `layout`, `ui`, `clipboard`, `stage`, `input`, `pwa`, `events`) around one `state` object. Every browser object it uses is injected, so tests pass doubles
- About 70 of those lines render the history list. `ui.renderHistory()` empties the list and rebuilds it from `state.historyEntries`, and is called from four places
- The rest is imperative because the browser interfaces are: clipboard reads and writes that must start inside a user activation, the transformation display with its timed animations and measured heights, the three-second race with the resolver, and the service worker update flow. `implementations.md` records browser behaviour this code was shaped around, such as a clipboard write in WebKit rejecting the one before it
- `src/settings.js` is 340 lines and renders the list of domain transformations with their switches
- `src/sync.js`, `src/diff.js`, `src/transforms.js`, `src/resolver.js`, `src/storage.js`, and `src/settings-storage.js` are modules without DOM access, 1,550 lines together
- Tests run with `node --test` and no build step. `test/app.test.js` is 3,264 lines against a hand-written `FakeElement`, and `test/settings.test.js` is 650. No candidate can render into those doubles
- Built JavaScript: the main page loads 28.1 KB and a shared 19.2 KB chunk, 8.9 KB and 6.9 KB gzipped; the settings page adds 5.8 KB, 1.9 KB gzipped
- The Content Security Policy is `script-src 'self'; style-src 'self'`: no `eval`, no inline script, and no `style` element or `style` attribute written from script
- The service worker caches the built app shell from a list `scripts/generate-sw.js` writes after the build
- The resolver in `resolver/` is TypeScript 7.0.2 with Vitest, and has its own `package.json`

## What is coming

- `frontend_history_groups.md`: the list becomes rows of single items and groups, each group open or closed, opening by itself for a link just cleaned
- `frontend_search.md`: a query that filters the list, and opens the groups with a match. Not designed yet
- Possibly per-item actions later, such as removing a link. Not planned

The state the list will be drawn from: the entries, which change after a clean, a late title, a sync merge, and a resolver change in another tab; the layout, mobile or desktop; the set of open groups; the query; and which item is new.

## What a framework would change

- It takes over turning that state into DOM and keeping the two in step. It updates the elements that changed and leaves the others, so an open group, the keyboard focus, and a running animation survive an update. Today's rebuild loses all three. `frontend_history_groups.md` no longer rebuilds: it keeps the list's elements between renders, by seven rules in one module, and whether those rules hold up in the browser is the first measurement this plan waits for
- It gives a place for view state and for values derived from it, and re-renders when they change, so the four calls to `renderHistory()` go away
- It does not decide what the list shows. Grouping, ordering, matching a query, and which groups open are the project's own rules in any option, which is why `frontend_history_groups.md` puts them in a pure module first
- It does not simplify the clipboard, the transformation display, the resolver race, or the service worker. Moving them into a framework means writing them again around its lifecycle and verifying the browser behaviour again

## How far it would reach

- **The history list only.** The framework mounts into the list's element and the rest of `app.js` stays. The smallest change, and the place where the state is. The app then has two styles of code, and the boundary needs a defined way to pass entries in and events out
- **The main page.** `app.js` is rewritten as components. The whole of `test/app.test.js` is rewritten with it
- **Both pages.** The settings page is a list with switches, which suits a framework, and its test file is rewritten too

## Options

What is written here is what is known without measuring. Sizes are left to the spike on purpose.

- **No framework.** The view module from `frontend_history_groups.md`, its hand-written list module that keeps elements by key, and view state in `state`. Nothing new to install, and the tests keep their doubles. The cost is that the project owns the code a framework would bring: placing elements in order with as few moves as possible, putting focus back after a move, and keeping an animation from playing twice. A prototype on 2026-12-04 came to 159 lines for a list with groups. Each new kind of state held in the DOM that those rules do not cover adds to that
- **A rendering library for the list.** Not on the list of four, but the step between none and a framework: a library such as lit-html renders tagged template literals into an existing element and updates in place, with no compile step and no component model. To be measured only if the spike shows the four are too much for the list alone
- **Svelte.** Components are `.svelte` files compiled by a Vite plugin to code that updates the DOM directly, with a small runtime. State is declared with runes. TypeScript goes in `<script lang="ts">` and is checked by `svelte-check`, not by `tsc`. A component can be mounted into an existing element
- **Vue.** A runtime with a virtual DOM. Components are `.vue` files compiled by a Vite plugin. Templates must be compiled at build time: compiling them in the browser needs `eval`, which the policy forbids. State is `ref` and `computed`. Types in templates are checked by `vue-tsc`
- **React.** A runtime with a virtual DOM, the largest of the four, and the largest ecosystem. Components are functions written in JSX, which Vite transforms, and state lives in hooks. TypeScript is `.tsx` checked by plain `tsc`. Preact offers nearly the same interface at a fraction of the size and is measured next to it
- **Solid.** JSX compiled by its own Vite plugin to direct DOM updates, with no virtual DOM. State is signals, and a component function runs once, so the code looks like React and behaves differently. TypeScript is `.tsx` checked by plain `tsc`

All four need a compile step for components, so `node --test` can no longer import the component files as they are, and their tests need a DOM implementation or a real browser. That means at least a test runner integration and a DOM package on top of the framework and its Vite plugin.

## Criteria

- How much of today's complexity it removes for the list with groups and search, counted in the code of the spike
- What it adds to the JavaScript the main page loads, gzipped, against the 15.8 KB of today
- Whether it runs under the production Content Security Policy without loosening it
- How the tests are written and run, what replaces `FakeElement`, and whether dependency injection for the clipboard, storage, and fetch doubles still works
- How many packages it adds. This project has two today, and installs are done by the machine's admin, not in a working session
- Whether focus, open groups, scroll position, and the arrival animation survive an update without code for it
- Whether the mobile list, reversed and pinned to its bottom, and the eased panel heights can be expressed without fighting the framework
- How it sits next to the imperative code that stays, if it does not reach the whole page
- How TypeScript is checked in its component files
- How the two HTML entries, the head injection in `vite.config.mjs`, and the service worker's file list carry over
- How much a reader of `implementations.md` has to know about the framework to follow the app

## TypeScript

- Node 26, which the project requires, imports `.ts` files directly. Checked on 2026-12-04 with Node 26.13.1: a `node --test` file in JavaScript imported a `.ts` module with a union type and passed, with no build step and no flag. Node only strips the types, so the syntax must be erasable: no `enum`, no namespaces, no parameter properties
- Vite strips types in the build the same way. Neither checks them
- Checking needs `typescript` as a development dependency at the root and `tsc --noEmit` in `npm test`. Imports that name `.ts` files need `allowImportingTsExtensions` in the configuration
- Checked on 2026-12-04 with the resolver's TypeScript 7.0.2 over `src/*.js` as it is, with `checkJs` and no annotation written: 30 reports without `strict`, none of them a defect. 18 are options objects whose shape is inferred from the defaults in a destructuring, 6 are `value`, `disabled`, and `offsetWidth` read from what `querySelector` returns, 2 are an argument a transform does not use, 2 are spreads, and the last two are `import.meta.env` and a property set on `window`. With `strict`: 313, of which 221 are parameters with no type; 107 of the 313 are in `app.js`. So the checker finds nothing wrong today, and what it asks for is annotation
- Where types would pay first: the history entry and its `meta`, the rows of `frontend_history_groups.md`, a union that a renderer must handle in full, and the resolver's answers. `resolver/src/history.ts` already describes the same entry in TypeScript

Options, from least to most:

- **None.** As today. Decided for now
- **Checked JavaScript.** JSDoc types and `checkJs`. No file is renamed and no import changes; the annotations are wordier than TypeScript's
- **TypeScript for new and pure modules.** The view module is written in `.ts`, and the modules without DOM access are converted when they are next touched. `app.js` stays JavaScript and imports them
- **All of it.** `app.js` as well. It is one object literal whose groups refer to each other through `app`, built over injected doubles, so typing it is real work, and its test doubles need types or loosening

With a framework the last two meet: a rewrite of `app.js` into components would be written in TypeScript from the start.

## Spike

Not run now. It is run when a limit listed in `frontend_history_groups.md` is met, and by then the app holds the build without a framework, with its measurements.

The build without a framework is the app itself. Each candidate gets a throwaway directory outside `src/`, and is also tried in the real app on a branch, by writing `createHistoryList({ documentObject, list, relativeTime, canShare, onShare, onToggle })` with it and running the browser checks of `frontend_history_groups.md` against the result.

- The piece: the history list as it will be. Rows from the view module of `frontend_history_groups.md`, groups that open and close, a text field that filters the list as a stand-in for `frontend_search.md`, a button that adds an entry as a clean does, a button that gives an entry a title two seconds later as a late answer does, and the reversed order for mobile
- Each build imports the same view module, so only the rendering and the state handling differ
- Measured for each: lines of code for the piece; gzipped JavaScript added; packages added, direct and in total; whether it runs under the production policy from `site.config.mjs`; whether focus on a link, an open group, and the scroll position survive the late title; what a test of "a late title that forms a group renders it open" looks like and what it needs to run
- Written down in this plan with the date and the versions used, as measurements and not as impressions

## Order of work

Two orders were possible. The first was taken on 2026-12-04:

- **Grouping first.** `frontend_history_groups.md` lands without a framework. Its view module carries over to any option, the app gains the feature now, and the hand-written renderer becomes the baseline the spike compares against. The renderer and its tests in `app.test.js` are written a second time if a framework follows
- **Decision first.** The spike runs before grouping, and grouping is built once, in whatever is chosen. The feature waits for the decision

## A first reading

Given in conversation on 2026-12-04, before any spike, and recorded so the spike can prove it wrong. The decision that followed took its first two points and not its third: no TypeScript, for the reasons measured under TypeScript.

- No framework for now. The state that is coming belongs to one list, and the view module holds the part that gets complicated. A framework reaches about 70 lines of `app.js` and would cost the test harness for the rest
- If rebuilding the list starts to hurt, through lost focus, restarted animations, or per-item actions, a rendering library for the list alone before a framework for the page
- TypeScript for new and pure modules, and `app.js` left as it is

What would change this reading: search turning out to need much more view state than a query, more interactive features planned for the list or the settings page, or the spike showing one candidate handling the list in clearly less code at a small cost in size and with tests that stay simple.

## Documents

Updated only if something is adopted.

- `implementations.md`: the sentence `The app's source runtime remains plain HTML, CSS, and browser JavaScript`, the repository structure, the module structure of `app.js`, the testing notes, and the build section
- `tests.yaml`: the `file` and `command` of every entry whose test moves or changes runner
- `README.md`: Local development, if the commands change
- `specifications.md` does not change: none of this is visible to a user

## Open questions

- How far should a framework reach: the list, the main page, or both pages?
- Is a larger download acceptable for an app whose purpose is one fast action, and how much?
- Are new development dependencies welcome at all, given who installs them?
- Should the spike also include the rendering library and Preact, or only the four candidates and the baseline?
- Should the front end and the resolver share the types of a history entry, or keep them apart with the contract fixtures as the only link, as now?
