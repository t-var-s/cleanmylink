This plan groups history items by domain. When three or more saved links with a title share a domain, the list shows one row for the domain that opens to show the titles. It is the first of three plans written together on 2026-12-04: `frontend_search.md` is the next feature that adds state to the history list, and `frontend_framework.md` considers a JavaScript framework and TypeScript with both features in view.

The plan was made actionable later the same day, and the question of `frontend_framework.md` was answered for now: no framework and no TypeScript, and the effort goes into plain modern JavaScript, with limits to be met when they come and a refactor accepted then. So this is the first feature built that way on purpose. The list is updated in place by a small module behind a narrow boundary, which is what keeps a later refactor to one file, and the build writes down what it cost and what would count as a limit. Both are under Limits.

## Decisions so far

- Only entries with a title take part. An entry without a title shows its full URL as it does today, never joins a group, and does not count towards one
- A group forms at three or more entries with the same domain. One or two stay separate items
- The domain is the one already shown above a title: the URL's hostname without a leading `www.`. So `en.wikipedia.org` and `pt.wikipedia.org` are two domains. There is no list of public suffixes
- A group is a `details` element. Its `summary` shows only the domain. Inside, each item shows its title and its `Saved ... ago` line, without the domain line, which the summary already gives
- A group sits in the list where its newest entry would sit. Inside, entries are newest first
- A group is closed until something opens it. It opens by itself when the link just cleaned is in it, which includes the link whose late title makes it join or form a group
- Grouping is computed for each render and stored nowhere. Storage, the sync with a resolver, and the resolver contract do not change
- No framework and no TypeScript, decided on 2026-12-04. How the build is held to plain modern JavaScript is under How it is built
- The oldest browser the app is written for is modern Safari, decided on 2026-12-04. The plan takes that as Safari 17.4, of March 2024, which is the release its newest method needs
- The list is no longer emptied and rebuilt. Elements are kept between renders and changed in place, by a module that is the only code touching the list's children. The reasons are under The list module
- Both new modules are plain JavaScript, and the two shapes a row can have are described in a comment above `buildHistoryView()`. No type annotations are added: nothing in `npm test` would check them, so they would be comments that can go stale. Whether the modules become TypeScript stays with `frontend_framework.md`, and would be a rename
- `specifications.md` has the feature: the author added its sentence under History behavior on 2026-12-04
- The work is done on `main`, one step after the other, with no branch
- Safari and Firefox are checked by the author, by hand, after deployment. The build does not wait for them

## What it is for

A person who cleans many links from one site, such as ten videos in an evening, gets a list where that site takes one row, and the other links stay in view. The history holds up to 100 entries for 72 hours, so one busy site can otherwise push everything else off the screen.

## How it is built

`frontend_framework.md` says a framework would take over turning state into DOM, update only the elements that changed, and so keep an open group, the keyboard focus, and a running animation through an update. Those are worth having without one. The structure that gives them is also what a refactor would need to find, if it comes:

- **One derivation.** What the list shows is computed from state by a pure function, `buildHistoryView()`. A framework would not write this part, and it carries over to any option
- **One place for view state.** The set of open groups is in `state`, and the DOM is written from it. The DOM is never read to find out what is open
- **One writer.** `src/history-list.js` is the only code that touches the children of `#history-list`. Rows go in through `render()`, and a toggle and a share come out through two callbacks. This is the boundary named in `frontend_framework.md` under The history list only, so whatever might replace the module later has three names to answer to
- **In-place updates.** Elements are kept by key, so what a framework is said to give for nothing is either had for a counted number of lines or shown to be more trouble than that

The practices the two new modules are held to. The numbers, and what is said to have been tried, are from this machine on 2026-12-04 with Node 26.13.1:

- **The platform first.** `details` and `summary` for the group, with no script for opening, the keyboard, or the expanded state; `:focus-visible` for the ring; `scrollIntoView` and `scroll-margin` for the scroll. Script is written only for what the platform does not do
- **`app.js` gets smaller.** New code goes into modules that take what they need as arguments, as `createResolver()` does. `app.js` keeps the wiring and loses the roughly 80 lines that render the list. It is 1,782 lines before step 1, and a step that makes it longer is looked at again
- **Nothing is changed in place that was passed in.** `buildHistoryView()` uses `toReversed()` and builds new arrays, and its tests pass it deeply frozen entries and a frozen set, so a write throws instead of going unnoticed. Tried on the prototype
- **Language features that modern Safari has.** Vite lowers syntax to its build target and adds no missing functions, so a method is usable when the oldest browser has it, and that is now Safari 17.4. `Map.groupBy()` does the grouping, `toReversed()` the mobile order, and `Set.prototype.intersection()` the pruning of the open groups. With `Map.groupBy()` the view module of the prototype went from 51 lines to 23 and passed the same tests. All three were run on this Mac in the JavaScript engine of Safari 27.2 and in Node. Nothing from after 17.4 is used: iterator helpers, for one, came with 18.4
- **Coverage from Node itself.** `node --test --experimental-test-coverage` needs nothing installed, and `--test-coverage-lines` and `--test-coverage-branches` fail the run below a threshold. The unit tests cover 94.3% of lines and 93.7% of branches of `src/` today, and `app.js` 91.3% and 90.1%. The two new modules are held to 100% of both, which is reachable because one has no DOM and the other is small
- **No types.** `checkJs` over `src/` as it stands found nothing wrong, and annotations that nothing checks are comments

Considered and left out, with the reason:

- **Custom elements.** A `history-list` element would bring a lifecycle and its own tag. It needs `customElements` and `HTMLElement` to exist where the tests run, and the tests run on doubles
- **`template` elements cloned from the page.** The markup would live in `index.html`. The doubles would have to learn `cloneNode` and a selector engine, for a handful of elements built with `createElement` today
- **A store that renders when state changes.** The four calls to `renderHistory()` differ in what they know: which link arrived, which one to open for, whether to keep the scroll. A store would have to carry those as state that lasts one render
- **One delegated listener on the list.** `toggle` does not bubble, the doubles do not bubble anything, and with elements kept each listener is added once
- **`moveBefore()`.** Measured below. It would make rule 7 unnecessary only where it exists

Measured on 2026-12-04 in headless Chromium 158, with a prototype of the two modules in a scratch directory:

- Emptying and rebuilding the list moves focus to `body`
- Moving an element with `insertBefore` drops focus from a link inside it and restarts its CSS animation from zero
- Inserting a sibling before an element does neither. Replacing the children of a focused link does neither
- `moveBefore` exists there and keeps both. It is not used: WebKit and Firefox could not be checked on this machine, and the two rules under The list module make it unnecessary
- A `details` created open fires one `toggle` after it is in the page. Setting `open` to the value it has fires none. A click on the summary changes `open` at once and fires `toggle` in a later task
- The prototype kept focus and the arrival animation through a late title, kept focus through a merge that added an entry, formed an open group on a late title with focus still on the link that moved into it, and kept a closed group closed through a re-render and a reversal. `src/history-view.js` was 51 lines, 23 once it used `Map.groupBy()`, and `src/history-list.js` 159

## Design

### The view module

`src/history-view.js`, pure, with no DOM access, in the manner of `src/sync.js` and `src/diff.js`.

- `GROUP_MIN` is `3`
- `domainOf(url)` moves here from `history.domainOf()`, unchanged, so the group key and the text on screen cannot drift apart. `history.domainOf()` goes away, and its two assertions in `test/app.test.js` move to the new test file
- `buildHistoryView(entries, { openDomains = new Set(), reverse = false } = {})` returns the rows to render, in render order:
  - `{ kind: "entry", entry, domain }` for a single item, where `domain` is absent for an entry without a title
  - `{ kind: "group", domain, entries, open }` for a group
- `entries` is `state.historyEntries`, already valid and newest first. The function changes neither it nor `openDomains`
- `Map.groupBy()` puts the titled entries under their domains, in the order they came. Then one walk over the entries: an entry whose domain holds fewer than `GROUP_MIN` becomes a single row, and the first entry of a larger domain emits the group, with the entries `Map.groupBy()` collected. Since the input is newest first, that is the position of the group's newest entry, and no second sort is needed
- `reverse` is true on mobile. It reverses the rows and the entries inside each group, so the newest entry of a group sits closest to the action area like the newest entry of the list
- The options are an object so `frontend_search.md` can add its own without changing the callers

### The list module

`src/history-list.js`. `createHistoryList({ documentObject, list, relativeTime, canShare, onShare, onToggle })` returns `{ render(rows, { arrival = null } = {}) }`.

- `list` is the `#history-list` element. `relativeTime(timestamp)`, `canShare(entry)`, and `onShare(entry)` are the app's own functions, passed in so the module knows nothing of the app
- `arrival` is the URL of the link just cleaned, or `null`
- `onToggle(domain, open, element)` is called from the `toggle` event of a group

The rules, each of which a test or a browser check below holds to:

1. **One element per key.** An item is kept in a map by its URL and a group by its domain. A record that a render did not use is dropped from its map at the end of that render, so a group that dissolves and forms again is a new element
2. **The arrival is always new.** The item for `arrival` is built from scratch even when its URL had an element, so a link cleaned a second time arrives like any other
3. **A link is changed, not replaced.** The `li` and its `a` stay for the life of the record. The spans inside the link are replaced only when the title or the presence of the domain line changes, and the `Saved ... ago` text is set on every render. The click listener is added once, when `canShare(entry)` is true at creation, reads the entry from the record so it never shares a stale one, and returns the promise of `onShare()`, because the tests' `dispatchEvent` awaits its handlers
4. **Placing moves as little as it can.** One function serves the list and the inner list of every group:

   ```js
   function place(parent, nodes) {
     const wanted = new Set(nodes);
     for (const child of Array.from(parent.children)) {
       if (!wanted.has(child)) {
         parent.removeChild(child);
       }
     }

     nodes.forEach((node, index) => {
       const current = parent.children[index] ?? null;
       if (current !== node) {
         // An element from an earlier render loses is-new here: rule 5
         parent.insertBefore(node, current);
       }
     });
   }
   ```

   Played against a double that logs its calls: a new first, last, or middle element is one insert and no move; an expired element is one removal; an element that goes to the front is one move; a reversal of four is three moves; three items giving way to their group are three removals and one insert
5. **`is-new` is not replayed.** The item for `arrival` gets `is-new`, and a render with an arrival takes it from every other item. A render without one leaves it where it is, so a late title or a merge that lands during the 320 ms of the arrival does not cut it short, as today's rebuild does. An element that was not created in this render and has to be inserted, into the list or into a group, loses `is-new` first, because the insert would play the animation again. That is what makes a late title that forms a group show no arrival
6. **`open` is written from the row.** `details.open` is set from `row.open` when the two differ, and the module keeps no opinion of its own. A click closes a group at once and its `toggle` comes a task later, so a render that lands between the two opens the group again. That gap is left as it is
7. **Focus is put back once.** `render()` notes `documentObject.activeElement` when the list contains it, and after placing, focuses it again with `preventScroll` when the list still contains it and it is no longer the active element. It asks `contains()` both times and not `isConnected`, which the doubles do not have. This covers every move there is: a reversal, an item going into or out of a group, a group going to the front

The doubles in `test/app.test.js` keep `className` and `classList` apart, and existing assertions compare an item's `className` with `history-item` whatever its title. So the module writes `history-item` and `is-new` through `className` and `has-title` through `classList.toggle()`, as `renderHistory()` does today, and remembers on the record whether an item is marked.

### Which groups are open

- `state.openDomains` is a `Set` of domains. It lives in memory only: a reload shows every group closed
- `ui.renderHistory({ newUrl = null, openUrl = null, keepScroll = false } = {})` is still called from the same four places: after a clean, after a late title, after a sync merge, and on a layout change. It does, in order:
  1. the first-render flag, `is-entering`, and the empty text, as today
  2. for `newUrl ?? openUrl`: when that entry has a title, add its domain to `openDomains`
  3. `buildHistoryView(state.historyEntries, { openDomains, reverse: layout.isMobile() })`
  4. replace `openDomains` with its `intersection()` with the domains that are groups in the rows, so a group that dissolves through expiry and forms again later starts closed, and a domain added in step 2 that formed no group leaves nothing behind
  5. `app.historyList.render(rows, { arrival: newUrl })`
  6. the scroll, under Scroll
- `resolving.attachLate()` passes `{ openUrl: url, keepScroll: true }`, so the group opens without the item playing the arrival a second time. A sync merge passes `{ keepScroll: true }`: a title that arrives from another device can form a group, and that group is closed. A layout change passes nothing
- `ui.onGroupToggle(domain, open, element)` is what the list module calls. An open the set did not hold came from the user and not from a render, which is how the scroll below tells the two apart. It then adds the domain when open and deletes it when closed
- `app.historyList` is created inside `createApp()` next to `resolver`, with callbacks that go through `app` at call time, so a test that replaces `app.sharing.shareEntry` is still heard. The `try` around the share, with its ignored `AbortError` and its logged error, moves from `renderHistory()` to `sharing.shareFromHistory(entry)`, which is what `onShare` calls
- `ui.getOrderedEntries()` goes, since the view takes `reverse`

### Markup and style

```html
<li class="history-item history-group">
  <details>
    <summary class="history-group-summary">example.com</summary>
    <ul class="history-group-list">
      <li class="history-item has-title">
        <a class="history-link" …>
          <span class="history-title">…</span>
          <span class="history-meta">Saved 5 min ago</span>
        </a>
      </li>
    </ul>
  </details>
</li>
```

- Built with `createElement` and `textContent` like the rest of the list
- `details` and `summary` bring the keyboard behaviour and the expanded state for assistive technology with no script. The summary keeps the browser's own marker
- `.history-group` is a block, not the flex row of `.history-item`, and its `details` takes the width of `.history-link`: all of it on mobile, `min(100%, 22rem)` against the right edge on desktop
- `.history-group-summary` takes the colour and size of `.history-domain`, the padding of `.history-link` so it is as easy to tap, `cursor: pointer`, and on `:focus-visible` the ring of `.history-link`
- `.history-group-list` is the outer list again, with no bullets, the same `0.6rem` gap, that gap above its first item, and a left indent of `0.75rem`, so its items read as belonging to the domain
- Opening and closing is not animated in the first version
- The item of the link just cleaned keeps `is-new` inside its group. The group row itself does not animate
- The stylesheet is the only place styles are set: the Content Security Policy is `style-src 'self'`

### Scroll

- After a clean, on the first render, and on a layout change the list is pinned as today: to its bottom on mobile, to its top on desktop. A group that opens by itself after a clean is at the bottom of the reversed mobile list, so the pin shows its newest items
- With `keepScroll`, `renderHistory()` reads, before it touches the list, whether the mobile list is at its bottom: `scrollHeight - clientHeight - scrollTop <= 2` on `.history-section`. It pins afterwards only when it was. Today a late title or a merge pins whatever the person was reading, which mattered little while there was nothing in the list to open. This is the one change in the plan to behaviour that exists, and it is step 5 so it can be left out. In the test doubles every size is `0` unless a test sets it, so the list counts as at its bottom, and the two tests that set a height do it for the transformation display and an easing, not for a late title or a merge
- A group the user opens by hand grows downwards from its summary. On mobile `ui.onGroupToggle()` brings it into view on the next frame: `element.scrollIntoView({ block: "nearest" })`, or `block: "start"` when the group is taller than the section, so the summary stays in view. The mobile panel is fixed over the bottom of the section, so whether `nearest` leaves the last item behind the panel is looked at in step 6, and `scroll-margin-bottom` on `.history-group` is the fix if it does
- On desktop the page scrolls and a group opened by hand needs nothing

## Steps

Each step ends with `npm test` passing and is one commit on `main`, in this order. Nothing is pushed or deployed by the build. Before the first: 174 unit tests pass, and the main page loads 28.11 kB and 19.15 kB of JavaScript, 8.96 kB and 6.86 kB gzipped.

1. **The view module.** `src/history-view.js` with `GROUP_MIN`, `domainOf()`, and `buildHistoryView()`. `src/app.js` imports `domainOf` for the one line that uses it, and `history.domainOf()` is deleted. `test/history-view.test.js` is added to `test:unit` in `package.json`:
   - two titled entries of a domain stay single; three form a group
   - entries without a title stay single, and three of them on one domain form no group
   - a domain with two titled and one untitled entry forms no group
   - a group sits at its newest entry's position among singles and other groups
   - entries inside a group are newest first
   - `reverse` reverses the rows and the entries inside each group
   - `open` follows `openDomains`
   - `www.` is dropped for the key, other subdomains are kept apart, and the host is lower-cased with no port
   - the arguments are not changed: they are passed deeply frozen in every test of this file

   `test:unit` gains `--experimental-test-coverage --test-coverage-include='src/history-*.js' --test-coverage-lines=100 --test-coverage-branches=100`, so the thresholds apply to the new modules only and the report stays short. Nothing on screen changes
2. **The same list, with elements kept.** `src/history-list.js` for `entry` rows only: rules 1 to 5 and 7. `renderHistory()` builds its rows in three lines for now, one `entry` row per entry with its domain when it has a title, reversed on mobile, and calls `app.historyList.render()`. `sharing.shareFromHistory()`. `FakeElement` gains `parentNode`, kept by `append`, `insertBefore`, `removeChild`, `replaceChildren`, and the `innerHTML` setter; `insertBefore(node, reference)`, which takes the node out of its parent first as the DOM does; `removeChild`; `replaceChildren`; and `contains`. The 174 tests pass with two assertions changed and no other, which is the check that this step changed nothing else. Both follow from rule 5, and both said that the cleaned item's `className` is back to `history-item` after a later render, which was the rebuild cutting the arrival short: in `app writes an unlisted host at once, sends the offline URL, and attaches the late meta in place`, after the late title, and in `app pushes the one entry a clean saved with keepalive, without the clean waiting, and again when its title arrives`, after the merge. Each now says that the cleaned item is still `history-item is-new` and that it is the same object, and the second that the item merged in is `history-item`. New tests in `test/app.test.js`:
   - after a late title the item and its link are the same objects as before, and the link's children are the domain, the title, and the saved line
   - after a merge that adds an entry, every item that was there is the same object
   - a clean of a URL already in the list gives it a new item, marked `is-new`
   - a late title after a clean leaves `is-new` on the cleaned item; a second clean takes it away; a layout change takes it away
   - an entry that expires takes its element out, and the others are the same objects
   - a link that loses focus to a move has it again after the render. The test makes the list's `insertBefore` set `documentObject.activeElement` to `body`, as a browser does, and resizes to the other layout

   A late title in a test is `app.resolving.attachLate(url, { promise: Promise.resolve({ meta: { title } }) }, undefined)`. Lines of the new module and of `FakeElement`'s additions go into Limits here, before groups are in them
3. **Groups.** The list module gains `group` rows: rules 6 and the group half of 1 and 4. `state.openDomains`, `ui.onGroupToggle()`, and `renderHistory()` as under Which groups are open, with `buildHistoryView()` in place of the three lines. `resolving.attachLate()` passes `openUrl`. `ui.getOrderedEntries()` is deleted. `FakeElement` gains `open`. An existing test whose fixture has three or more titled entries on one domain now renders a group: its fixture gets distinct domains, and what it asserts stays. New tests in `test/app.test.js`:
   - three titled entries of one domain render one group row, with the domain as the summary and items without a domain line
   - a clean whose entry lands in a group renders the group open and marks only that item `is-new`
   - a late title that forms a group renders it open, with no item marked `is-new`, and the three links are the same objects that were in the list
   - a group the user opened is still open, and the same element, after a re-render for a sync merge and for a layout change
   - a group the user closed stays closed after a re-render
   - a sync merge that forms a group renders it closed
   - a group that loses a member to expiry gives its two remaining items back to the list, and is closed when a third title forms it again
   - an item inside a group shares only its URL, and is a safe external link when sharing is unavailable
   - mobile order: rows reversed and the entries inside a group reversed

   A user's toggle in a test is `details.open = false` and then `await details.dispatchEvent({ type: "toggle" })`. The existing `app renders a title with only the domain above it and the URL alone without one` stays true for one or two entries
4. **Styles.** `src/styles.css`: `.history-group`, `.history-group-summary`, `.history-group-list`, with the desktop width inside the existing `min-width: 960px` block. Checked in the browser at 390x844 and 1440x800
5. **Scroll.** `keepScroll` and the scroll in `ui.onGroupToggle()`. `FakeElement` gains `scrollIntoView`, which records its argument. New tests:
   - a late title and a sync merge leave `scrollTop` alone when the mobile list is not at its bottom, and pin it when it is
   - a clean and a layout change pin it wherever it was
   - a group opened by hand on mobile is scrolled into view, and one opened by a clean is not
6. **The browser.** The checks under Verification that playwright-cli can run, in Chromium. Whatever they change in `src/` comes back through `npm test`
7. **Documents and measurements.** `implementations.md` and `tests.yaml` as under Documents, and the table under Limits filled in, with the cells that wait for Safari and Firefox marked as waiting

## Verification

- `npm test` after every step
- In the browser through playwright-cli against `npm run dev` and `npm run resolver`, which gives every link a made-up title, at 390x844 and at 1440x800. The first three are the feature, and the rest are the comparison:
  - clean three links of one domain: at the third title the three items become one open group with the new link in view
  - close the group, clean a link of another domain: the group stays closed and moves one place
  - open a group by hand near the bottom of a long mobile list: its items are in view and not behind the panel
  - keyboard: Tab reaches the summary, Enter and Space toggle it, Tab then reaches the links inside
  - with `npm run resolver -- --delay 150`, clean a link: the arrival animation runs to its end while the title replaces the URL. Read `getAnimations()[0].currentTime` on the item before and after the title
  - with `--delay 2000`, clean a link and Tab to an older link before the title arrives: `document.activeElement` is the same link afterwards
  - with `--delay 2000`, clean a third link of a domain and focus one of the other two: after the group forms, focus is on that link inside the group
  - focus a summary and resize from 390 to 1440 wide: focus is still on it and the group has kept its state
  - with `npm run resolver -- --history` and a second browser context on the same address, scroll the mobile list up, open a group, and clean a link in the other context: after the merge the scroll position and the open group are as they were
  - the production policy under `npm run serve` reports no Content Security Policy violation
- After deployment, by the author, by hand, in Safari on an iPhone and in Firefox, which playwright-cli has no browser for on this machine: the focus and animation checks above, and the tap target of the summary. If Safari does not put focus back after a move, that goes into Limits as it is found
- After deployment, by the author, in any browser: find in page for a title inside a closed group. Where the browser opens the group to show the match, the group is still open after the next clean, because the `toggle` reached `openDomains`

### Results in Chromium

Step 6, on 2026-12-04, at commit `444016e`, in headless Chromium 158.0.8127.89 through playwright-cli, at 390x844 and 1440x800 unless a check is about one layout. Links were cleaned by a `paste` event dispatched on the page, and read through the DOM. Nothing in `src/` changed as a result.

- Clean three links of one domain: passed on both. At the third title the three items became one open group, its newest item and its summary wholly in view, the mobile list pinned to its bottom. The item that moved into the group is not marked `is-new`, as rule 5 says
- Close the group, clean a link of another domain: passed on both. The group stayed closed and moved one place, up on mobile and down on desktop
- Open a group by hand near the bottom of a long mobile list: passed. With its summary just above the panel, a click opened it and brought its three items into view, the last one ending at the panel's top edge, 639 px, and none behind it. The section ends where the panel begins, so `scroll-margin-bottom` was not needed
- Keyboard: passed on both. Tab reached the summary, which matched `:focus-visible`; Enter and Space closed and opened it; Tab then reached the first link inside, and skipped the group's links while it was closed
- `--delay 150`, clean a link: passed on both. One animation, `history-enter-up` on mobile and `history-enter-left` on desktop, ran through the title without restarting: 100 ms and 183 ms on either side of the title on mobile, 133 ms and 150 ms on desktop, ending at 320 ms with the item still `history-item is-new has-title`
- `--delay 2000`, clean a link and Tab to an older link before the title: passed on both. `document.activeElement` was the same link afterwards
- `--delay 2000`, a third link of a domain with focus on one of the other two: passed on both. After the group formed, focus was on the same link inside the open group, still `:focus-visible`. The link fired `focusout` and then `focusin`, so the move took focus and rule 7 put it back
- Focus a summary and resize from 390 to 1440 wide and back: passed. Focus stayed on the same summary both ways, a closed group stayed closed, and a group opened with Enter stayed open
- `--history`, a second browser on the same address: passed. With the mobile list scrolled up to 60 px and a group opened by hand, a link cleaned in the other browser merged in on a `focus` event, and the list kept `scrollTop` 60 and the same group element, open. The other browser rendered the same group closed, as a merge forms it
- The production policy under `npm run serve`: passed, at both widths. With a history seeded in IndexedDB, since the production `connect-src` does not reach the local resolver, opening, closing, a clean into the group, and a layout change reported no `securitypolicyviolation` and no console error

Before these checks could run, `npm run resolver` gave most links no title: the answer arrived while the cleaned link was being saved, and the clean then skipped the late attach. That was a defect of the clean that predates this plan, fixed in its own commit, `4f85a6e`, before step 4.

## Limits

The approach is expected to meet limits, and a refactor is accepted when it does. This section is how a limit is recognised as one, and not argued about afterwards. The table is filled in at step 7, as measurements, and again when `frontend_search.md` has been built on the same modules.

| Measure | Before | After, at step 7 on 2026-12-04 |
| --- | --- | --- |
| Code for the list | about 80 lines in `app.js`: `renderHistory()`, `getOrderedEntries()`, `domainOf()` | `history-view.js` 55 lines. `history-list.js` 141 after step 2, 193 after step 3, and 195 once rule 7 hands focus to a closed group's summary; the prototype was 159. In `app.js`: `renderHistory()` 32 lines, `ui.onGroupToggle()` 15 with its scroll, `sharing.shareFromHistory()` 9, the creation of `app.historyList` 8, and `state.openDomains` 1, about 80 with their comments |
| JavaScript the main page loads, gzipped | 8.96 kB and 6.86 kB | 10.00 kB and 6.86 kB; 31.09 kB and 19.15 kB before gzip |
| Packages added | | none |
| Production policy | unchanged | unchanged; no violation under `npm run serve` in Chromium |
| Tests | 174, `node --test`, no build step; 94.3% of lines and 93.7% of branches | 203, still `node --test` with no build step: 9 in `history-view.test.js` and 20 in `app.test.js`, one of them for the fix in `4f85a6e`. `src/` 94.75% of lines and 94.27% of branches, `app.js` 91.36% and 90.52%, the two modules 100% and 100%, which `test:unit` enforces. `FakeElement` went from 95 lines to 139: 39 in step 2 for `parentNode`, `insertBefore`, `removeChild`, `replaceChildren`, `contains`, and the `innerHTML` setter, 1 for `open`, 4 for `scrollIntoView`. The test `app opens a group a late title forms, with no item marked new and the same links inside` is 27 lines |
| `app.js` | 1,782 lines | 1,783: 1,774 after step 1, 1,743 after step 2, 1,764 after step 3, 1,766 after the fix, 1,783 after step 5. Steps 3 and 5 made it longer with what the plan puts in `app.js`, `state.openDomains`, `ui.onGroupToggle()`, and `keepScroll`; looked at again, nothing of it belongs in the two modules, which take no app state |
| What only a browser could check | | focus that a move takes, seen as `focusout` and `focusin`, and that rule 7 puts back; the arrival animation running through a title, through `getAnimations()`; a group opened by hand clear of the mobile panel; Enter and Space on a summary and Tab into the group; the focus ring on the summary; focus on a summary through a layout change; a merge from a second browser keeping the scroll and an open group; the production policy; and, found in Chromium, focus falling to `body` when a merge forms a closed group around the focused link, which led to rule 7 focusing the summary. Waiting for the author: Safari and Firefox for focus and the animation, the summary's tap target, and find in page |
| Focus, open group, scroll, arrival animation | all lost or reset on every render | Focus: after a clean, kept with no code, since inserting the new item moves nothing, and by rule 7 when the clean moves the group the focused link is in; after a late title, kept by rule 3, and by rule 7 when the title forms the group; after a merge, kept by rule 4, by rule 7 when it moves, and moved by rule 7 to the summary when the merge forms a closed group around the focused link; after a layout change, kept by rule 7. Open group: kept after all four by `state.openDomains` and rule 6, and the group of a link just cleaned is opened by the opening rule. Scroll: after a clean and a layout change, pinned as before, on purpose; after a late title and a merge, kept with `keepScroll` when the list is scrolled up. Arrival animation: after a late title, kept by rules 3 and 5, and ended on purpose by rule 5 when the title moves the item into a group; after a merge, kept by rule 5; after a layout change, ended by rule 5, since the reversal moves the item; a clean ends the previous arrival on purpose. Seen in Chromium for every case but focus and the animation after a merge, which are held by unit tests. Safari and Firefox: waiting |
| Rules a rendering library would own | | rule 1, about 24 lines; rule 2, 1; rule 3, about 47 with the markup of an item; rule 4, 15; rule 5, about 15; rule 6, 3; rule 7, 7; and 14 for the markup of a group and about 12 for the render that ties them together |
| Rules that stay in any option | | grouping, `buildHistoryView()` and `domainOf()` in 55 lines; the opening rule, 4 lines of `renderHistory()`; the pruning of `openDomains`, 3; the scroll, 3 for `keepScroll` and 7 in `ui.onGroupToggle()` |
| Defects in order or identity | | none: no bug in `place()` or in the records turned up after step 3's tests first passed. Two other defects are not counted, as neither is in order or identity: a title lost when it arrived while the cleaned link was being saved, a defect of the clean that predates this plan, fixed in `4f85a6e`; and focus falling to `body` when a merge forms a closed group, described below the limits and fixed in rule 7 |

Any of these is a limit, and reopens `frontend_framework.md`, where a rendering library for the list comes before a framework for the page:

- `history-list.js` goes well past twice the prototype's 159 lines, or a second list needs the same code
- More than two defects in order or identity turn up in step 6, or one turns up that the doubles could not have caught and a DOM implementation would have
- A kind of state held in the DOM turns up that rule 7 does not cover and that needs its own rule, such as a text selection or a field inside an item
- Safari or Firefox lose focus or an animation where Chromium does not, and the fix is particular to one browser. This one is judged after deployment
- The doubles become the work: a feature needs more lines added to `FakeElement` than to `src/`, or a defect reaches the browser that a real DOM in the tests would have caught. That is a limit of the test doubles before it is one of plain JavaScript, and the first answer to it is a DOM for the tests, which is an installed package and so a question for the author

None of them is met while every cell of the survival row reads kept, the module stays near its size, and the tests still run on the doubles with no build step. If one is met, the refactor starts from `createHistoryList()`: whatever replaces the module takes the same rows and gives back the same two callbacks, and `history-view.js` and the rest of `app.js` do not change.

At step 7, on 2026-12-04, in Chromium, none of the limits was met. `history-list.js` is 195 lines, against well past 318, and no second list needs it. No defect in order or identity turned up in step 6. `FakeElement` grew by 44 lines against about 250 lines of JavaScript added to `src/`, and no defect reached the browser that a DOM in the tests would have caught. The limit on Safari and Firefox waits for the author's checks after deployment.

One finding sat next to the third limit. A link that a merge moved into a group that formed closed could not take focus, since the inside of a closed `details` is not rendered, so focus fell to `body` and rule 7 could not put it back. It was seen in Chromium with two browsers on one address. It is focus, the state rule 7 is for, and not a new kind of state, so it was not counted as meeting the limit. The author chose to keep the group closed and give focus to its summary: rule 7 now focuses the summary of a closed group that holds the focused link, two lines more, and Chromium showed the summary focused and `:focus-visible`, with Enter opening the group. The survival row therefore reads kept or moved on purpose in every cell: the scroll after a clean or a layout change and the arrival after a layout change are reset as before, and focus in that one case goes to the summary.

## Documents

- `specifications.md` is the author's, and already says: `Three or more entries with a resolved title and the same domain are shown as one group: a row with the domain that opens to show the titles. A group sits where its newest entry would sit, and opens by itself when a link just cleaned comes in.` The build does not touch the file. Two things the plan does are finer than that sentence and are recorded in `implementations.md` only: on mobile the entries inside a group are reversed like the list, and with step 5 a title or a link arriving from elsewhere does not move a list the person has scrolled
- `implementations.md`: a sentence under Current architecture names the oldest browser, which nothing states today; the file map gains the two modules and the view's test; the paragraph on `ui.renderHistory({ newUrl })` under Height easing and the Rendering and safety list describe the rows, the list module with its seven rules, `state.openDomains`, and the opening rule; Responsive behavior gains `keepScroll` and the scroll after a toggle; Validation status and gaps gains the coverage thresholds on the two modules and what was left to check by hand
- `tests.yaml`: a `history-view-grouping` entry for the module; an `app-history-kept-elements` entry for step 2; an `app-history-groups` entry for step 3; `app-history-entrance` gains that a late title leaves `is-new` in place, and the two `covers` lines that say a late answer re-renders with no `is-new` and that a merge re-renders with nothing marked new are reworded to match the two changed assertions of step 2; `app-history-responsive-ordering` gains the order inside a group and the scroll of step 5; a `browser-history-groups` entry for the first four browser checks and a `browser-history-in-place-updates` entry for the rest, each with its device line, which is headless Chromium until the author's checks after deployment add to it

## Left to the author

None of these holds up a step. Each has the answer the first version is built with.

- Should the summary also show how many links the group holds, such as `example.com · 5`? Built with: only the domain
- Should the summary show when the newest link in the group was saved, as items do? Built with: no
- Should open groups be remembered across a reload? Built with: memory only
- When a title arrives through a sync and forms a group, three items in view become one closed row. Is that right, or should a group never form under the user without opening? Built with: it forms closed
- Should opening be animated where the browser can animate `details` content? Built with: no
- Is step 5 wanted? Built with: yes, as its own commit
- Which release does modern Safari mean? Built with: 17.4. A newer answer changes nothing here, and an older one takes `Map.groupBy()` out again, for about 30 lines
