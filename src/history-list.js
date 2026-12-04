// The only code that touches the children of the history list. Rows go in
// through render(), and a share comes out through onShare. Elements are kept
// between renders, an item by its URL, and changed in place, so the keyboard
// focus and a running arrival animation survive a render. The numbered rules
// are the ones in references/implementations.md.
export function createHistoryList({ documentObject, list, relativeTime, canShare, onShare }) {
  // Item records by URL, and by element for the insert of rule 5.
  const items = new Map();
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
    const record = { element, link, entry, title: undefined, saved: null, marked: false };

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

  // Rule 3: the spans are replaced only when the title changes. With a title
  // the item reads the link's domain in the smaller type, then the title; the
  // full URL is left out. The saved line is set on every render.
  function updateItem(record, entry, domain, marked) {
    const title = entry.meta?.title ?? null;

    record.entry = entry;
    if (record.title !== title) {
      record.title = title;
      record.saved = span("history-meta", "");
      const texts = title
        ? [span("history-domain", domain), span("history-title", title)]
        : [span("history-url", entry.url)];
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

  // Rule 4: brings parent's children to exactly nodes, in order, moving as
  // few of the elements already there as it can.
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
        if (!created.has(node)) {
          setMarked(records.get(node), false);
        }
        parent.insertBefore(node, current);
      }
    });
  }

  function render(rows, { arrival = null } = {}) {
    // Rule 7: a move can take focus from a link, so it is put back once.
    const active = documentObject.activeElement;
    const focused = list.contains(active) ? active : null;
    const used = new Set();
    created = new Set();

    const nodes = rows.map(({ entry, domain }) => {
      // Rule 2: the arrival is always new, so a link cleaned a second time
      // arrives like any other.
      let record = items.get(entry.url);
      if (!record || entry.url === arrival) {
        record = createItem(entry);
        items.set(entry.url, record);
      }
      used.add(entry.url);

      // Rule 5: a render with an arrival marks it alone, and one without
      // leaves the marks where they are.
      return updateItem(record, entry, domain, arrival === null ? record.marked : entry.url === arrival);
    });

    place(list, nodes);

    // Rule 1: a record this render did not use is dropped.
    for (const url of items.keys()) {
      if (!used.has(url)) {
        items.delete(url);
      }
    }

    if (focused && list.contains(focused) && documentObject.activeElement !== focused) {
      focused.focus({ preventScroll: true });
    }
  }

  return { render };
}
