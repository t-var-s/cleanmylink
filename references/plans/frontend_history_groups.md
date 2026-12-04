This plan groups history items by domain. When three or more saved links with a title share a domain, the list shows one row for the domain that opens to show the titles. It is the first of three plans written together on 2026-12-04: `frontend_search.md` is the next feature that adds state to the history list, and `frontend_framework.md` considers a JavaScript framework and TypeScript with both features in view.

## Decisions so far

- Only entries with a title take part. An entry without a title shows its full URL as it does today, never joins a group, and does not count towards one
- A group forms at three or more entries with the same domain. One or two stay separate items
- The domain is the one already shown above a title: the URL's hostname without a leading `www.`, from `history.domainOf()`. So `en.wikipedia.org` and `pt.wikipedia.org` are two domains. There is no list of public suffixes
- A group is a `details` element. Its `summary` shows only the domain. Inside, each item shows its title and its `Saved ... ago` line, without the domain line, which the summary already gives
- A group sits in the list where its newest entry would sit. Inside, entries are newest first
- A group is closed until something opens it. It opens by itself when the link just cleaned is in it, which includes the link whose late title makes it join or form a group
- Grouping is computed for each render and stored nowhere. Storage, the sync with a resolver, and the resolver contract do not change
- `specifications.md` lags behind this plan. The sentences that will change are listed under Documents

## What it is for

A person who cleans many links from one site, such as ten videos in an evening, gets a list where that site takes one row, and the other links stay in view. The history holds up to 100 entries for 72 hours, so one busy site can otherwise push everything else off the screen.

## Design

### The view module

The work of deciding what the list shows moves out of `ui.renderHistory()` into a pure module with no DOM access, in the manner of `src/sync.js` and `src/diff.js`. It is called `src/history-view.js` here; whether it is written in TypeScript is decided in `frontend_framework.md`.

- `buildHistoryView(entries, { openDomains, reverse })` returns the rows to render, in render order:
  - `{ kind: "entry", entry, domain }` for a single item, where `domain` is absent for an entry without a title
  - `{ kind: "group", domain, entries, open }` for a group
- `entries` is `state.historyEntries`, already valid and newest first. The function changes neither it nor `openDomains`
- One pass does the grouping: count titled entries per domain, then walk the entries in order; an entry of a domain with three or more is added to that domain's group, and the group is emitted at the position of its first member. Since the input is newest first, that is the position of its newest entry, and no second sort is needed
- `reverse` is true on mobile. It reverses the rows and the entries inside each group, so the newest entry of a group sits closest to the action area like the newest entry of the list
- `domainOf(url)` moves into this module, so the group key and the text on screen cannot drift apart. `history.domainOf()` goes away, and the two assertions on it in `test/app.test.js` move to the new test file
- The options are an object so `frontend_search.md` can add its own without changing the callers

Tests of grouping, ordering, and the open flag call this function and need no DOM. This is the part a framework would not write, and it survives whatever `frontend_framework.md` decides.

### Which groups are open

- `state.openDomains` is a `Set` of domains. It lives in memory only: a reload shows every group closed
- `ui.renderHistory()` empties and rebuilds the list on every call, and it is called from four places: after a clean, after a late title, after a sync merge, and on a layout change. A group the user opened would close under them at each one, so the renderer sets `details.open` from the row's `open` flag every time
- A `toggle` listener on each `details` writes the element's state back: open adds the domain, closed deletes it. Setting `open` from code also fires `toggle`, which then writes the value it already has
- Opening by itself: `renderHistory({ newUrl })` adds the domain of `newUrl` to `openDomains` before building the view when that entry has a title. `resolving.attachLate()` passes the URL it attached a title to through a second option, `openUrl`, so the group opens without the item playing the arrival animation a second time. A sync merge passes nothing: a title that arrives from another device can form a group, and that group is closed
- A domain in `openDomains` that no longer forms a group is deleted at render, so a group that dissolves through expiry and forms again later starts closed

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
- `renderHistory()` splits into a function that builds one item, with a flag for leaving the domain line out, and one that builds a group from items. The share handler, the `aria-label` with the title, and the safe link attributes stay in the first and so apply inside a group unchanged
- `details` and `summary` bring the keyboard behaviour and the expanded state for assistive technology with no script
- The summary takes the look of `.history-domain` at a size that makes a comfortable tap target, with the same focus ring as `.history-link`. The inner list takes the outer list's gap and an indent, so its items read as belonging to the domain
- Opening and closing is not animated in the first version
- The item of the link just cleaned keeps `is-new` inside its group. The group row itself does not animate
- The stylesheet is the only place styles are set: the Content Security Policy is `style-src 'self'`

### Scroll

- On mobile `ui.syncHistoryScroll()` pins the list to its bottom after every render, and the list is reversed. A group that opens by itself after a clean is at the bottom, so the pin shows its newest items
- A group the user opens by hand grows downwards from its summary. Near the bottom of the list its items would land out of view, so the `toggle` listener brings the group into view on the next frame. Which edge it aligns to when the group is taller than the list is settled in the browser, not here
- On desktop the list is pinned to the top after a render, and a group opened by hand needs nothing

## Steps

1. `src/history-view.js`: `buildHistoryView()` and `domainOf()`
2. `test/history-view.test.js`, added to `test:unit` in `package.json`:
   - two titled entries of a domain stay single; three form a group
   - entries without a title stay single, and three of them on one domain form no group
   - a domain with two titled and one untitled entry forms no group
   - a group sits at its newest entry's position among singles and other groups
   - entries inside a group are newest first
   - `reverse` reverses the rows and the entries inside each group
   - `open` follows `openDomains`
   - `www.` is dropped for the key and other subdomains are kept apart
   - the arguments are not changed
3. `src/app.js`: `state.openDomains`; `ui.renderHistory()` built on the view, with the two builder functions, the `toggle` listener, the opening rule for `newUrl` and `openUrl`, and the pruning of `openDomains`; `resolving.attachLate()` passes `openUrl`; `ui.getOrderedEntries()` goes, since the view takes `reverse`
4. `src/styles.css`: `.history-group`, `.history-group-summary`, `.history-group-list`, at both layouts
5. `test/app.test.js`: `FakeElement` gains `open` and whatever the scroll step calls. New tests:
   - three titled entries of one domain render one group row, with the domain as the summary and items without a domain line
   - a clean whose entry lands in a group renders the group open and marks only that item `is-new`
   - a late title that forms a group renders it open, with no item marked `is-new`
   - a group the user opened is still open after a re-render for a sync merge and for a layout change
   - a group the user closed stays closed after a re-render
   - a sync merge that forms a group renders it closed
   - an item inside a group shares only its URL, and is a safe external link when sharing is unavailable
   - mobile order: rows reversed and the entries inside a group reversed
   The existing `app renders a title with only the domain above it and the URL alone without one` stays true for one or two entries
6. `references/implementations.md` and `references/tests.yaml`, as under Documents

## Verification

- `npm test`
- In the browser through playwright-cli against the dev server and `npm run resolver`, which gives every link a made-up title, at a mobile and a desktop size:
  - clean three links of one domain: at the third title the three items become one open group with the new link in view
  - close the group, clean a link of another domain: the group stays closed and moves down one place
  - open a group by hand near the bottom of a long mobile list: its items are in view
  - keyboard: Tab reaches the summary, Enter and Space toggle it, Tab then reaches the links inside
  - the production policy under `npm run serve` reports no Content Security Policy violation

## Documents

- `specifications.md`, the author's to change. Under History behavior, after the sentence on titles, something like: `Three or more entries with a title and the same domain are shown as one group: a row with the domain that opens to show the titles. A group sits where its newest entry would sit, and opens by itself when a link just cleaned is in it.` The ordering rules gain that a group is ordered by its newest entry, and that mobile reverses the entries inside a group as well
- `implementations.md`: the file list gains the view module and its test; History rendering describes the rows, the two builder functions, `state.openDomains`, and the opening rule; Layout behavior gains the scroll after a toggle
- `tests.yaml`: a `history-view-grouping` entry for the module, an `app-history-groups` entry for the rendering, `app-history-responsive-ordering` gains the order inside a group, and a `browser-history-groups` entry for the checks above

## Open questions

- Should the summary also show how many links the group holds, such as `example.com · 5`? Decided so far: only the domain
- Should the summary show when the newest link in the group was saved, as items do?
- Should open groups be remembered across a reload? The plan keeps them in memory only
- When a title arrives through a sync and forms a group, three items in view become one closed row. Is that right, or should a group never form under the user without opening?
- Should opening be animated where the browser can animate `details` content?
