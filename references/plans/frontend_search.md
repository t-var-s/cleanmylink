This plan is for searching the history list. Nothing about it has been designed yet. It exists now, on 2026-12-04, so the two plans written with it can take it into account: `frontend_history_groups.md` builds the list in a way search can extend, and `frontend_framework.md` weighs a framework against a history list that has groups and search.

## Decisions so far

- None on the feature itself
- Expected, not decided: a group that holds a match opens by itself, as a group does when a link just cleaned is in it

## What the other plans assume

- Search is a filter on the flat list of entries, applied before grouping. `buildHistoryView()` in `frontend_history_groups.md` takes its options as an object so a query can be added without changing its callers
- Search adds view state to the history list: at least the query, next to the set of open groups
- Search adds the first text field to the main page. `implementations.md` notes that nothing in the app opens the on-screen keyboard today, and so there is no visual viewport handling

If a decision below breaks one of these, the other two plans need another look.

## Open questions

- What is searched: the title, the domain, the full URL, the description and site name the resolver already stores but the app does not show?
- How does a match work: a substring, every word in any order, case and accents ignored?
- Where does the field go on mobile, where the panel is fixed near the bottom and the list scrolls behind it, and on desktop? Is it always there or behind a control?
- What does the open keyboard do to the mobile layout, which has none of the handling a text field needs?
- Does the list filter while typing or on submit?
- With a query, do matches stay grouped by domain with their groups open, or does the list go flat?
- Is the match highlighted in the title or URL?
- What does the list say when nothing matches?
- What clears the query: a control, Escape, cleaning a new link?
- Does a link cleaned while a query is active show in the list when it does not match?
- Does the query survive a reload or a visit to the settings page?
- Is there a number of saved links below which search is not shown?

## Documents

To be listed when the design exists. `specifications.md` is the author's to change.
