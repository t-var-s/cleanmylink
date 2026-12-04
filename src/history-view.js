// What the history list shows, computed from the entries for each render.
// Pure: no DOM, and nothing passed in is changed.

export const GROUP_MIN = 3;

// The hostname shown above a title, without a leading "www.". It is also the
// key a group is formed on, so the two cannot drift apart.
export function domainOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

// Returns the rows to render, in render order. A row has one of two shapes:
//
//   { kind: "entry", entry, domain }
//     one item; domain is absent when the entry has no title
//   { kind: "group", domain, entries, open }
//     GROUP_MIN or more titled entries of one domain, newest first (oldest
//     first when reversed), open when openDomains holds the domain
//
// entries are valid and newest first. A group sits where its newest entry
// would sit. reverse turns the rows and the entries inside each group around,
// for the mobile list that has its newest entry nearest the action area.
export function buildHistoryView(entries, { openDomains = new Set(), reverse = false } = {}) {
  const titled = Map.groupBy(
    entries.filter((entry) => entry.meta?.title),
    (entry) => domainOf(entry.url)
  );
  const rows = [];

  for (const entry of entries) {
    if (!entry.meta?.title) {
      rows.push({ kind: "entry", entry });
      continue;
    }

    const domain = domainOf(entry.url);
    const members = titled.get(domain);
    if (members.length < GROUP_MIN) {
      rows.push({ kind: "entry", entry, domain });
    } else if (members[0] === entry) {
      rows.push({
        kind: "group",
        domain,
        entries: reverse ? members.toReversed() : members,
        open: openDomains.has(domain)
      });
    }
  }

  return reverse ? rows.toReversed() : rows;
}
