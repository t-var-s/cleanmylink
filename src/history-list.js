// The only code that touches the children of the history list. Rows from
// buildHistoryView() go in through render(), and a share and a group's toggle
// come out through onShare and onToggle. Elements are kept between renders,
// an item by its URL and a group by its domain, and changed in place, so the
// keyboard focus, an open group, and a running arrival animation survive a
// render. The numbered rules are the ones in references/implementations.md.
export function createHistoryList({ documentObject, list, relativeTime, canShare, onShare, onToggle }) {
  // Rule 1: item records by URL, group records by domain, and item records
  // by element for the insert of rule 5.
  const items = new Map();
  const groups = new Map();
  const records = new WeakMap();
  // The elements built in the render under way.
  let created = new Set();

  function span(className, text) {
    const element = documentObject.createElement("span");
    element.className = className;
    element.textContent = text;
    return element;
  }

  // Rule 3: the li and its a stay for the life of the record, and the click
  // reads the entry from the record so it never shares a stale one.
  function createItem(entry) {
    const element = documentObject.createElement("li");
    const link = documentObject.createElement("a");
    const record = { element, link, entry, title: undefined, domain: undefined, saved: null, marked: false };

    element.className = "history-item";
    link.className = "history-link";
    link.href = entry.url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    if (canShare(entry)) {
      link.addEventListener("click", (event) => {
        event.preventDefault();
        return onShare(record.entry);
      });
    }

    element.append(link);
    records.set(element, record);
    created.add(element);
    return record;
  }

  // is-new is written through className and has-title through classList, so
  // a write of the one puts the other back.
  function setMarked(record, marked) {
    if (record.marked !== marked) {
      record.marked = marked;
      record.element.className = marked ? "history-item is-new" : "history-item";
      record.element.classList.toggle("has-title", record.title !== null);
    }
  }

  // Rule 3: the spans are replaced only when the title or the presence of
  // the domain line changes. With a title the item reads the link's domain in
  // the smaller type, then the title, and the full URL is left out; inside a
  // group the summary gives the domain. The saved line is set on every render.
  function updateItem(record, entry, domain, marked) {
    const title = entry.meta?.title ?? null;

    record.entry = entry;
    if (record.title !== title || record.domain !== domain) {
      record.title = title;
      record.domain = domain;
      record.saved = span("history-meta", "");
      const texts = title === null
        ? [span("history-url", entry.url)]
        : domain === undefined
          ? [span("history-title", title)]
          : [span("history-domain", domain), span("history-title", title)];
      record.link.replaceChildren(...texts, record.saved);
      if (title) {
        record.link.setAttribute("aria-label", title);
      } else {
        record.link.removeAttribute("aria-label");
      }
      record.element.classList.toggle("has-title", title !== null);
    }

    record.saved.textContent = `Saved ${relativeTime(entry.timestamp)}`;
    setMarked(record, marked);
    return record.element;
  }

  function createGroup(domain) {
    const element = documentObject.createElement("li");
    const details = documentObject.createElement("details");
    const summary = documentObject.createElement("summary");
    const inner = documentObject.createElement("ul");

    element.className = "history-item history-group";
    summary.className = "history-group-summary";
    summary.textContent = domain;
    inner.className = "history-group-list";
    details.append(summary, inner);
    details.addEventListener("toggle", () => onToggle(domain, details.open, element));
    element.append(details);
    created.add(element);
    return { element, details, summary, inner };
  }

  // Rule 4: brings parent's children to exactly nodes, in order, moving as
  // few of the elements already there as it can. It serves the list and the
  // inner list of every group.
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
        if (!created.has(node) && records.has(node)) {
          setMarked(records.get(node), false);
        }
        parent.insertBefore(node, current);
      }
    });
  }

  function render(rows, { arrival = null } = {}) {
    // Rule 7: a move can take focus from a link, so it is put back once. A
    // link in a closed group cannot take it, so its group's summary does.
    const active = documentObject.activeElement;
    const focused = list.contains(active) ? active : null;
    const usedItems = new Set();
    const usedGroups = new Set();
    created = new Set();

    const itemFor = (entry, domain) => {
      // Rule 2: the arrival is always new, so a link cleaned a second time
      // arrives like any other.
      let record = items.get(entry.url);
      if (!record || entry.url === arrival) {
        record = createItem(entry);
        items.set(entry.url, record);
      }
      usedItems.add(entry.url);

      // Rule 5: a render with an arrival marks it alone, and one without
      // leaves the marks where they are.
      return updateItem(record, entry, domain, arrival === null ? record.marked : entry.url === arrival);
    };

    const nodes = rows.map((row) => {
      if (row.kind === "entry") {
        return itemFor(row.entry, row.domain);
      }

      let group = groups.get(row.domain);
      if (!group) {
        group = createGroup(row.domain);
        groups.set(row.domain, group);
      }
      usedGroups.add(row.domain);
      place(group.inner, row.entries.map((entry) => itemFor(entry, undefined)));

      // Rule 6: open is written from the row, and only when it differs.
      if (group.details.open !== row.open) {
        group.details.open = row.open;
      }
      return group.element;
    });

    place(list, nodes);

    // Rule 1: a record this render did not use is dropped, so a group that
    // dissolves and forms again is a new element.
    for (const url of items.keys()) {
      if (!usedItems.has(url)) {
        items.delete(url);
      }
    }
    for (const domain of groups.keys()) {
      if (!usedGroups.has(domain)) {
        groups.delete(domain);
      }
    }

    if (focused && list.contains(focused) && documentObject.activeElement !== focused) {
      const closed = [...groups.values()].find((group) => !group.details.open && group.inner.contains(focused));
      (closed ? closed.summary : focused).focus({ preventScroll: true });
    }
  }

  return { render };
}
