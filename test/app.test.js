import test from "node:test";
import assert from "node:assert/strict";

import { bootApp, createApp } from "../src/app.js";
import { resolverHistoryId } from "../src/sync.js";

function deferred() {
  let resolve;
  const promise = new Promise((settle) => {
    resolve = settle;
  });

  return { promise, resolve };
}

class FakeElement {
  constructor(tagName = "DIV") {
    this.tagName = tagName;
    this.attributes = new Map();
    this.children = [];
    this.classes = new Set();
    this.dataset = {};
    this.listeners = new Map();
    this.style = {};
    this.classList = {
      toggle: (className, force) => {
        const shouldAdd = force === undefined
          ? !this.classes.has(className)
          : Boolean(force);

        if (shouldAdd) {
          this.classes.add(className);
          return true;
        }

        this.classes.delete(className);
        return false;
      }
    };
    this.disabled = false;
    this.open = false;
    this.focused = false;
    this.hidden = false;
    this.textContent = "";
    this.value = "";
    this.scrollHeight = 0;
    this.clientHeight = 0;
    this.offsetHeight = 0;
    this.scrollTop = 0;
  }

  focus() {
    this.focused = true;
  }

  select() {
    this.focused = true;
    this.selected = true;
  }

  blur() {
    this.focused = false;
  }

  append(...children) {
    children.forEach((child) => this.adopt(child));
    this.children.push(...children);
  }

  // A node put in a parent leaves the one it was in, as in the DOM.
  adopt(node) {
    if (node && typeof node === "object") {
      node.parentNode?.removeChild(node);
      node.parentNode = this;
    }
  }

  insertBefore(node, reference) {
    this.adopt(node);
    const index = reference ? this.children.indexOf(reference) : -1;
    this.children.splice(index === -1 ? this.children.length : index, 0, node);
    return node;
  }

  removeChild(node) {
    this.children.splice(this.children.indexOf(node), 1);
    node.parentNode = null;
    return node;
  }

  replaceChildren(...nodes) {
    this.innerHTML = "";
    this.append(...nodes);
  }

  contains(node) {
    for (let current = node; current; current = current.parentNode) {
      if (current === this) {
        return true;
      }
    }
    return false;
  }

  addEventListener(type, handler) {
    const handlers = this.listeners.get(type) || [];
    handlers.push(handler);
    this.listeners.set(type, handlers);
  }

  async dispatchEvent(event) {
    event.target ||= this;
    for (const handler of this.listeners.get(event.type) || []) {
      await handler(event);
    }
  }

  getBoundingClientRect() {
    return { height: 0 };
  }

  scrollIntoView(options) {
    (this.scrolledIntoView ||= []).push(options);
  }

  removeAttribute(name) {
    this.attributes.delete(name);
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }

  toggleAttribute(name, force) {
    if (force) {
      this.setAttribute(name, "");
      return;
    }

    this.removeAttribute(name);
  }

  set innerHTML(value) {
    this._innerHTML = value;
    this.children.forEach((child) => {
      child.parentNode = null;
    });
    this.children = [];
  }

  get innerHTML() {
    return this._innerHTML || "";
  }
}

function createClock() {
  let now = 0;
  let nextId = 1;
  const timers = new Map();

  return {
    setTimeout(callback, delay = 0) {
      const id = nextId;
      nextId += 1;
      timers.set(id, { callback, at: now + delay });
      return id;
    },

    clearTimeout(id) {
      timers.delete(id);
    },

    get pending() {
      return timers.size;
    },

    async advance(ms) {
      const target = now + ms;

      for (;;) {
        const [next] = [...timers.entries()]
          .filter(([, timer]) => timer.at <= target)
          .sort(([, left], [, right]) => left.at - right.at);
        if (!next) {
          break;
        }

        const [id, timer] = next;
        timers.delete(id);
        now = timer.at;
        timer.callback();
        await new Promise((resolve) => setImmediate(resolve));
      }

      now = target;
    }
  };
}

function createSelection() {
  return {
    ranges: [],
    removeAllRanges() {
      this.ranges = [];
    },
    addRange(range) {
      this.ranges.push(range);
    }
  };
}

function createWindowObject({
  innerWidth = 390,
  clock = createClock(),
  reducedMotion = false
} = {}) {
  const selection = createSelection();
  const listeners = new Map();

  return {
    innerWidth,
    selection,
    getSelection() {
      return selection;
    },
    addEventListener(type, handler) {
      listeners.set(type, [...(listeners.get(type) || []), handler]);
    },
    async dispatchEvent(event) {
      for (const handler of listeners.get(event.type) || []) {
        await handler(event);
      }
    },
    cancelAnimationFrame() {},
    requestAnimationFrame(callback) {
      callback();
      return 1;
    },
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    matchMedia(query) {
      return {
        media: query,
        matches: reducedMotion && query === "(prefers-reduced-motion: reduce)"
      };
    }
  };
}

function createHarness({
  historyEntries = [],
  domainSettings = {},
  clipboardText = "",
  innerWidth = 390,
  reducedMotion = false,
  navigatorOverrides = {},
  windowOverrides = {},
  storageOverrides = {},
  resolverSettings = { endpoint: null, manifest: null },
  fetch = async () => {
    throw new TypeError("No network in tests");
  }
} = {}) {
  const documentObject = createAppDocument();
  const clock = createClock();
  const windowObject = Object.assign(createWindowObject({ innerWidth, clock, reducedMotion }), windowOverrides);
  const historyWrites = [];
  const clipboardWrites = [];
  const resolverWrites = [];
  let savedResolverSettings = resolverSettings;
  const fetchCalls = [];
  const errors = [];
  const navigatorObject = {
    onLine: true,
    clipboard: {
      async readText() {
        return clipboardText;
      },

      async writeText(value) {
        clipboardWrites.push(value);
        clipboardText = value;
      }
    },
    ...navigatorOverrides
  };

  const storage = {
    async readHistoryEntries() {
      return historyEntries.map((entry) => ({ ...entry }));
    },

    async writeHistoryEntries(entries) {
      historyWrites.push(entries.map((entry) => ({ ...entry })));
    },

    async readDomainTransformSettings() {
      return domainSettings;
    },

    async readResolverSettings() {
      return structuredClone(savedResolverSettings);
    },

    async writeResolverSettings(settings) {
      savedResolverSettings = structuredClone(settings);
      resolverWrites.push(structuredClone(settings));
    },

    async cacheResolverManifest(endpoint, manifest) {
      if (savedResolverSettings.endpoint !== endpoint) {
        return false;
      }
      await storage.writeResolverSettings({ endpoint, manifest });
      return true;
    },

    ...storageOverrides
  };

  const app = createApp({
    documentObject,
    windowObject,
    navigatorObject,
    locationObject: {
      hostname: "example.com"
    },
    storage,
    consoleObject: {
      error(...args) {
        errors.push(args);
      }
    },
    fetchObject(...args) {
      fetchCalls.push(args);
      return fetch(...args);
    }
  });

  return {
    app,
    documentObject,
    windowObject,
    navigatorObject,
    storage,
    historyWrites,
    clipboardWrites,
    resolverWrites,
    fetchCalls,
    errors,
    clock
  };
}

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" }
  });
}


function createAppDocument() {
  const elements = {
    "#status-message": new FakeElement("P"),
    "#clean-button": new FakeElement("BUTTON"),
    ".clean-button-label": new FakeElement("SPAN"),
    "#clean-output": new FakeElement("OUTPUT"),
    ".clean-stage": new FakeElement(),
    ".hero-copy": new FakeElement(),
    ".app-panel-hero": new FakeElement(),
    ".history-section": new FakeElement("SECTION"),
    "#history-list": new FakeElement("UL"),
    "#history-empty": new FakeElement("P")
  };
  const documentObject = new FakeElement("HTML");
  const body = { dataset: {} };
  documentObject.activeElement = body;
  elements["#clean-output"].hidden = true;
  elements["#clean-button"].classes.add("paste-target");
  elements["#clean-button"].classes.add("clean-button");

  return Object.assign(documentObject, {
    body,
    documentElement: {
      style: {
        properties: new Map(),

        setProperty(name, value) {
          this.properties.set(name, value);
        },

        removeProperty(name) {
          this.properties.delete(name);
        }
      }
    },

    querySelector(selector) {
      return elements[selector] || null;
    },

    createElement(tagName) {
      return new FakeElement(tagName.toUpperCase());
    },

    createRange() {
      return {
        node: null,
        selectNodeContents(node) {
          this.node = node;
        }
      };
    }
  });
}

function pasteOnPage(documentObject, text) {
  return documentObject.dispatchEvent(createPasteEvent({ "text/plain": text }, { target: new FakeElement("BUTTON") }));
}

function clipboardItem(formats) {
  return {
    types: Object.keys(formats),
    async getType(type) {
      const value = formats[type];
      if (value instanceof Error) {
        throw value;
      }
      assert.equal(typeof value, "string");
      return new Blob([value], { type });
    }
  };
}

function outputText(output) {
  return output.children.map((token) => token.textContent).join("");
}

function createPasteEvent(data, extra = {}) {
  return {
    type: "paste",
    defaultPrevented: false,
    clipboardData: {
      getData(format) {
        return data[format] || "";
      }
    },
    preventDefault() {
      this.defaultPrevented = true;
    },
    ...extra
  };
}

function createDragEvent(type, data) {
  return {
    type,
    defaultPrevented: false,
    dataTransfer: {
      types: Object.keys(data),
      dropEffect: "none",
      getData(format) {
        return data[format] || "";
      }
    },
    preventDefault() {
      this.defaultPrevented = true;
    }
  };
}

test("app module can be imported without browser DOM side effects", () => {
  assert.equal(typeof createApp, "function");
  assert.equal(typeof bootApp, "function");
  assert.equal(globalThis.cleanMyLinkTransforms, undefined);
});

test("app keeps saved links loading copy visible until history storage resolves", async () => {
  const documentObject = createAppDocument();
  const historyRead = deferred();
  const errors = [];

  const app = createApp({
    documentObject,
    windowObject: createWindowObject(),
    navigatorObject: {
      onLine: true
    },
    locationObject: {
      hostname: "example.com"
    },
    storage: {
      async readHistoryEntries() {
        return historyRead.promise;
      },

      async writeHistoryEntries() {},

      async readDomainTransformSettings() {
        return {};
      },

      async readResolverSettings() {
        return { endpoint: null, manifest: null };
      }
    },
    consoleObject: {
      error(...args) {
        errors.push(args);
      }
    }
  });

  const initPromise = app.init();
  await Promise.resolve();

  assert.equal(
    documentObject.querySelector("#history-empty").textContent,
    "Loading saved links from this device..."
  );
  assert.equal(documentObject.querySelector("#history-empty").attributes.get("aria-busy"), "true");

  historyRead.resolve([]);
  await initPromise;

  assert.equal(documentObject.querySelector("#history-empty").textContent, "No links cleaned yet.");
  assert.equal(documentObject.querySelector("#history-empty").attributes.has("aria-busy"), false);
  assert.deepEqual(errors, []);
});

test("app drops expired and unsafe history entries during startup", async () => {
  const now = Date.now();
  const freshEntry = {
    url: "https://example.com/fresh",
    timestamp: now - 60_000
  };
  const expiredEntry = {
    url: "https://example.com/expired",
    timestamp: now - (73 * 60 * 60 * 1000)
  };
  const unsafeEntry = {
    url: "javascript:alert(1)",
    timestamp: now
  };
  const { app, historyWrites, errors } = createHarness({
    historyEntries: [expiredEntry, freshEntry, unsafeEntry]
  });

  await app.init();

  assert.deepEqual(app.state.historyEntries, [freshEntry]);
  assert.deepEqual(historyWrites, [[freshEntry]]);
  assert.deepEqual(errors, []);
});

test("app falls back to empty history when saved history cannot be read", async () => {
  const { app, historyWrites, errors } = createHarness({
    storageOverrides: {
      async readHistoryEntries() {
        throw new SyntaxError("malformed history storage");
      }
    }
  });

  await app.init();

  assert.deepEqual(app.state.historyEntries, []);
  assert.deepEqual(historyWrites, []);
  assert.equal(errors.length, 1);
  assert.match(errors[0][0], /History storage read failed/);
});

test("app de-duplicates saved URLs and ignores unsafe history URLs", async () => {
  const existingEntry = {
    url: "https://example.com/path",
    timestamp: Date.now() - 60_000
  };
  const { app, historyWrites } = createHarness();
  app.state.historyEntries = [existingEntry];

  await app.history.save("https://example.com/path");
  await app.history.save("mailto:test@example.com");

  assert.equal(app.state.historyEntries.length, 1);
  assert.equal(app.state.historyEntries[0].url, "https://example.com/path");
  assert.ok(app.state.historyEntries[0].timestamp >= existingEntry.timestamp);
  assert.equal(historyWrites.length, 1);
  assert.deepEqual(historyWrites[0], app.state.historyEntries);
});

test("app caps saved history at the configured limit", async () => {
  const { app, historyWrites } = createHarness();
  app.state.historyEntries = Array.from({ length: 100 }, (_, index) => ({
    url: `https://example.com/${index}`,
    timestamp: Date.now() - index
  }));

  await app.history.save("https://example.com/new");

  assert.equal(app.state.historyEntries.length, 100);
  assert.equal(app.state.historyEntries[0].url, "https://example.com/new");
  assert.equal(
    app.state.historyEntries.some((entry) => entry.url === "https://example.com/99"),
    false
  );
  assert.deepEqual(historyWrites[0], app.state.historyEntries);
});

test("app cleans clipboard URLs with domain settings and saves only URL results", async () => {
  const { app, clipboardWrites, historyWrites } = createHarness({
    clipboardText: "https://www.reddit.com/r/node/comments/abc123/post?utm_source=share&keep=ok",
    domainSettings: {
      "rewrite-reddit-to-redlib": false
    }
  });

  await app.init();
  const result = await app.clipboard.cleanLatest();

  assert.equal(result.output, "https://www.reddit.com/r/node/comments/abc123/post?keep=ok");
  assert.equal(result.isUrl, true);
  assert.deepEqual(clipboardWrites, ["https://www.reddit.com/r/node/comments/abc123/post?keep=ok"]);
  assert.equal(app.state.historyEntries.length, 1);
  assert.equal(app.state.historyEntries[0].url, "https://www.reddit.com/r/node/comments/abc123/post?keep=ok");
  assert.equal(historyWrites.length, 1);
});

test("app reports unchanged valid URLs as successful clipboard cleans", async () => {
  const { app, clipboardWrites, historyWrites, documentObject } = createHarness({
    clipboardText: "https://example.com/path?keep=ok"
  });

  await app.init();
  const result = await app.clipboard.cleanLatest();

  assert.equal(result.changed, false);
  assert.equal(result.output, "https://example.com/path?keep=ok");
  assert.deepEqual(clipboardWrites, ["https://example.com/path?keep=ok"]);
  assert.equal(documentObject.querySelector("#status-message").textContent, "All clear!");
  assert.equal(historyWrites.length, 1);
});

test("app extracts the single URL from share text and saves it to history", async () => {
  const { app, clipboardWrites, historyWrites } = createHarness({
    clipboardText: "Look at this https://example.com/share?utm_source=app&keep=1 via the app"
  });

  await app.init();
  const result = await app.clipboard.cleanLatest();

  assert.equal(result.output, "https://example.com/share?keep=1");
  assert.equal(result.isUrl, true);
  assert.equal(result.changed, true);
  assert.deepEqual(clipboardWrites, ["https://example.com/share?keep=1"]);
  assert.equal(app.state.historyEntries.length, 1);
  assert.equal(app.state.historyEntries[0].url, "https://example.com/share?keep=1");
  assert.equal(historyWrites.length, 1);
});

test("app cleans clipboard text without saving it to URL history", async () => {
  const { app, clipboardWrites, historyWrites } = createHarness({
    clipboardText: "HELLO   WORLD.\nTHIS IS FINE."
  });

  await app.init();
  const result = await app.clipboard.cleanLatest();

  assert.equal(result.output, "Hello world. This is fine.");
  assert.equal(result.isUrl, false);
  assert.deepEqual(clipboardWrites, ["Hello world. This is fine."]);
  assert.deepEqual(app.state.historyEntries, []);
  assert.deepEqual(historyWrites, []);
});

test("app starts clipboard reads from the click before disabling the primary button", async () => {
  let button;
  let readCalls = 0;
  const { app, documentObject } = createHarness({
    navigatorOverrides: {
      clipboard: {
        async readText() {
          readCalls += 1;
          assert.equal(button.disabled, false);
          return "";
        }
      }
    }
  });

  button = documentObject.querySelector("#clean-button");
  await app.init();
  await button.dispatchEvent({ type: "click" });

  assert.equal(readCalls, 1);
  assert.equal(button.disabled, false);
});

test("tapping reads URL-only clipboard items once and cleans the first listed URI", async (t) => {
  const { app, navigatorObject, clipboardWrites } = createHarness();
  await app.init();
  const button = app.elements.button;
  const read = deferred();
  const url = "https://computernewb.com/vncresolver/browse#id/40049231";
  const readText = t.mock.method(navigatorObject.clipboard, "readText");
  let disabledAtRead;
  navigatorObject.clipboard.read = t.mock.fn(() => {
    disabledAtRead = button.disabled;
    return read.promise;
  });

  const tap = button.dispatchEvent({ type: "click" });
  assert.equal(disabledAtRead, false);
  assert.equal(button.disabled, true);
  read.resolve([clipboardItem({
    "text/uri-list": "# Safari share\r\n\r\nhttps://computernewb.com/vncresolver/browse?utm_source=share#id/40049231\r\nhttps://example.com/other"
  })]);
  await tap;

  assert.equal(navigatorObject.clipboard.read.mock.callCount(), 1);
  assert.equal(readText.mock.callCount(), 0);
  assert.deepEqual(clipboardWrites, [url]);
  assert.equal(app.state.historyEntries[0].url, url);
  assert.equal(button.disabled, false);
});

test("tapping prefers nonblank plain text across all items before reading a URI list", async () => {
  const { app, navigatorObject, clipboardWrites } = createHarness();
  delete navigatorObject.clipboard.readText;
  navigatorObject.clipboard.read = async () => [
    clipboardItem({ "text/plain": " \t ", "text/uri-list": new Error("URI list read too soon") }),
    clipboardItem({ "text/plain": "HELLO   WORLD." })
  ];
  await app.init();
  await app.elements.button.dispatchEvent({ type: "click" });

  assert.deepEqual(clipboardWrites, ["Hello world."]);
  assert.deepEqual(app.state.historyEntries, []);
});

test("blank or missing plain text falls back to a later usable URI list", async () => {
  const { app, navigatorObject, clipboardWrites } = createHarness();
  navigatorObject.clipboard.read = async () => [
    clipboardItem({ "text/plain": " \n ", "text/uri-list": "# comment only" }),
    clipboardItem({
      "text/plain": new DOMException("Missing representation", "NotFoundError"),
      "text/uri-list": "https://github.com/QuixiAI/nvdriver"
    })
  ];
  await app.init();
  await app.elements.button.dispatchEvent({ type: "click" });

  assert.deepEqual(clipboardWrites, ["https://github.com/QuixiAI/nvdriver"]);
});

test("an empty or unsupported clipboard reports no text without a second read or write", async (t) => {
  const { app, navigatorObject, clipboardWrites, historyWrites } = createHarness();
  const readText = t.mock.method(navigatorObject.clipboard, "readText");
  await app.init();
  const cases = [
    [],
    [clipboardItem({ "text/html": "<b>Rich only</b>" })],
    [clipboardItem({ "text/plain": "\t", "text/uri-list": "\n# comment" })]
  ];
  for (const items of cases) {
    navigatorObject.clipboard.read = t.mock.fn(async () => items);
    await app.elements.button.dispatchEvent({ type: "click" });
    assert.equal(navigatorObject.clipboard.read.mock.callCount(), 1);
    assert.equal(app.elements.status.textContent, "No text was found in your clipboard.");
  }
  assert.equal(readText.mock.callCount(), 0);
  assert.deepEqual(clipboardWrites, []);
  assert.deepEqual(historyWrites, []);
});

test("a denied clipboard read shows the blocked status without retrying readText", async (t) => {
  const { app, navigatorObject, clipboardWrites } = createHarness();
  const readText = t.mock.method(navigatorObject.clipboard, "readText");
  navigatorObject.clipboard.read = async () => {
    throw new DOMException("Access denied", "NotAllowedError");
  };
  await app.init();
  await app.elements.button.dispatchEvent({ type: "click" });

  assert.equal(app.elements.status.textContent, app.messages.blocked);
  assert.equal(app.elements.button.disabled, false);
  assert.equal(readText.mock.callCount(), 0);
  assert.deepEqual(clipboardWrites, []);
});

test("app reports unexpected clipboard failures and restores the primary button", async () => {
  const { app, documentObject, errors } = createHarness({
    navigatorOverrides: {
      clipboard: {
        async readText() {
          throw new Error("clipboard exploded");
        }
      }
    }
  });

  await app.init();
  await documentObject.querySelector("#clean-button").dispatchEvent({
    type: "click"
  });

  assert.equal(
    documentObject.querySelector("#status-message").textContent,
    "Something went sideways while cleaning your clipboard."
  );
  assert.equal(documentObject.querySelector("#clean-button").disabled, false);
  assert.equal(errors.length, 1);
});

test("app shows the paste target in idle with its label and the paste mode", async () => {
  const { app, documentObject } = createHarness();
  const button = documentObject.querySelector("#clean-button");
  const stage = documentObject.querySelector(".clean-stage");

  await app.init();

  assert.equal(documentObject.querySelector(".clean-button-label").textContent, "Click to paste a link here");
  assert.equal(app.state.buttonMode, "paste");
  assert.equal(stage.dataset.state, "idle");
  assert.equal(stage.dataset.mode, "paste");
  assert.equal(button.classes.has("paste-target"), true);
  assert.equal(button.classes.has("push-button"), false);
  assert.equal(button.focused, false);
  assert.equal(documentObject.querySelector("#clean-output").hidden, true);
});

test("app cleans document pastes outside editable elements and ignores the rest", async () => {
  const { app, documentObject, clipboardWrites, historyWrites } = createHarness();
  const text = { "text/plain": "https://example.com/path?utm_source=newsletter&keep=1" };

  await app.init();

  const pageTarget = createPasteEvent(text, { target: new FakeElement("BUTTON") });
  await documentObject.dispatchEvent(pageTarget);
  assert.equal(pageTarget.defaultPrevented, true);
  assert.deepEqual(clipboardWrites, ["https://example.com/path?keep=1"]);
  assert.equal(app.state.historyEntries[0].url, "https://example.com/path?keep=1");
  assert.equal(historyWrites.length, 1);
  assert.equal(documentObject.querySelector("#status-message").textContent, "All clear!");

  const otherField = createPasteEvent(text, { target: new FakeElement("INPUT") });
  const editableRegion = createPasteEvent(text, { target: { isContentEditable: true } });
  const handled = createPasteEvent(text, { target: new FakeElement("BUTTON"), defaultPrevented: true });
  await documentObject.dispatchEvent(otherField);
  await documentObject.dispatchEvent(editableRegion);
  await documentObject.dispatchEvent(handled);

  assert.equal(otherField.defaultPrevented, false);
  assert.equal(editableRegion.defaultPrevented, false);
  assert.deepEqual(clipboardWrites, ["https://example.com/path?keep=1"]);
});

test("app leaves whitespace-only document pastes to the browser", async () => {
  const { app, documentObject, clipboardWrites } = createHarness();
  const status = documentObject.querySelector("#status-message");
  const stage = documentObject.querySelector(".clean-stage");
  const pagePaste = createPasteEvent({ "text/plain": "  \n\t " }, { target: new FakeElement("BUTTON") });

  await app.init();
  const statusBefore = status.textContent;
  await documentObject.dispatchEvent(pagePaste);

  assert.equal(pagePaste.defaultPrevented, false);
  assert.deepEqual(clipboardWrites, []);
  assert.equal(status.textContent, statusBefore);
  assert.equal(stage.dataset.state, "idle");
});

test("app cleans dropped links, preferring text/uri-list over text/plain", async () => {
  const { app, documentObject, clipboardWrites } = createHarness();
  const panel = documentObject.querySelector(".app-panel-hero");
  const uriData = {
    "text/uri-list": "# dragged from the address bar\r\nhttps://example.com/a?utm_source=x\r\n",
    "text/plain": "https://example.com/b"
  };

  await app.init();

  const enter = createDragEvent("dragenter", uriData);
  await panel.dispatchEvent(enter);
  assert.equal(enter.defaultPrevented, true);
  assert.equal(panel.classes.has("is-dragover"), true);

  const over = createDragEvent("dragover", uriData);
  await panel.dispatchEvent(over);
  assert.equal(over.defaultPrevented, true);
  assert.equal(over.dataTransfer.dropEffect, "copy");

  const drop = createDragEvent("drop", uriData);
  await panel.dispatchEvent(drop);
  assert.equal(drop.defaultPrevented, true);
  assert.equal(panel.classes.has("is-dragover"), false);
  assert.deepEqual(clipboardWrites, ["https://example.com/a"]);

  await panel.dispatchEvent(createDragEvent("drop", { "text/plain": "https://example.com/b?fbclid=1" }));
  assert.deepEqual(clipboardWrites, ["https://example.com/a", "https://example.com/b"]);

  const files = createDragEvent("drop", { Files: "" });
  await panel.dispatchEvent(files);
  assert.equal(files.defaultPrevented, false);
});

test("app hides the target behind the output, holds the clean string, then returns to idle", async () => {
  const { app, documentObject, clipboardWrites, clock } = createHarness({
    clipboardText: "https://example.com/?gclid=1"
  });
  const button = documentObject.querySelector("#clean-button");
  const output = documentObject.querySelector("#clean-output");
  const stage = documentObject.querySelector(".clean-stage");
  const label = documentObject.querySelector(".clean-button-label");

  await app.init();
  await button.dispatchEvent({ type: "click" });

  assert.deepEqual(clipboardWrites, ["https://example.com/"]);
  assert.equal(stage.dataset.state, "cleaning");
  assert.equal(stage.dataset.mode, "paste");
  assert.equal(output.hidden, false);
  assert.equal(button.disabled, false);

  await clock.advance(app.config.revealHoldMs);
  await output.dispatchEvent({ type: "transitionend", propertyName: "color" });
  assert.equal(stage.dataset.state, "cleaning");

  await output.dispatchEvent({ type: "transitionend", propertyName: "font-size" });
  assert.equal(stage.dataset.state, "done");
  assert.equal(stage.dataset.mode, "paste");
  assert.equal(output.hidden, false);
  assert.equal(output.classes.has("is-animating"), false);
  assert.deepEqual(output.children.map((token) => token.textContent), ["https://example.com/"]);
  assert.equal(label.textContent, "Click to paste a link here");

  await clock.advance(app.config.resultHoldMs - 1);
  assert.equal(stage.dataset.state, "done");

  await clock.advance(1);
  assert.equal(output.hidden, true);
  assert.deepEqual(output.children, []);
  assert.equal(label.textContent, "Click to paste a link here");
  assert.equal(stage.dataset.state, "idle");
  assert.equal(stage.dataset.mode, "paste");
  assert.equal(button.classes.has("paste-target"), true);
  assert.equal(button.focused, true);
  assert.equal(clock.pending, 0);
});

test("app leaves focus alone after a clean when another element holds it", async () => {
  const { app, documentObject, clock } = createHarness();
  const button = documentObject.querySelector("#clean-button");
  const elsewhere = new FakeElement("A");

  await app.init();
  await pasteOnPage(documentObject, "https://example.com/?gclid=1");
  documentObject.activeElement = elsewhere;
  await clock.advance(app.config.revealHoldMs + app.config.animationTimeoutMs + app.config.resultHoldMs);

  assert.equal(app.state.stage, "idle");
  assert.equal(button.focused, false);
});

test("app renders the transformation as text spans after the write-back has started", async () => {
  const clipboardWrites = [];
  let documentObject;
  const harness = createHarness({
    navigatorOverrides: {
      clipboard: {
        async writeText(value) {
          const output = documentObject.querySelector("#clean-output");
          assert.equal(output.hidden, true);
          assert.equal(output.children.length, 0);
          clipboardWrites.push(value);
        }
      }
    }
  });
  documentObject = harness.documentObject;
  const { app } = harness;
  const output = documentObject.querySelector("#clean-output");
  const stage = documentObject.querySelector(".clean-stage");
  const historySection = documentObject.querySelector(".history-section");

  await app.init();
  historySection.scrollHeight = 500;
  historySection.clientHeight = 200;
  historySection.scrollTop = 0;
  await pasteOnPage(documentObject, "<b>x</b>   y");

  assert.deepEqual(clipboardWrites, ["<b>x</b> y"]);
  assert.equal(stage.dataset.state, "cleaning");
  assert.equal(output.hidden, false);
  assert.equal(output.classes.has("is-animating"), false);
  assert.equal(output.innerHTML, "");
  assert.deepEqual(
    output.children.map((token) => [token.tagName, token.className, token.textContent]),
    [
      ["SPAN", "tok tok-same", "<b>x</b>"],
      ["SPAN", "tok tok-removed", "   "],
      ["SPAN", "tok tok-added", " "],
      ["SPAN", "tok tok-same", "y"]
    ]
  );
  assert.equal(historySection.scrollTop, 500);

  await harness.clock.advance(app.config.revealHoldMs - 1);
  assert.equal(output.classes.has("is-animating"), false);
  assert.equal(stage.dataset.state, "cleaning");
  await harness.clock.advance(1);
  assert.equal(output.classes.has("is-animating"), true);
  assert.equal(stage.dataset.state, "cleaning");
});

test("app reveals the pasted text for a beat before the animation, and counts the timeout from there", async () => {
  const { app, documentObject, clock } = createHarness();
  const output = documentObject.querySelector("#clean-output");
  const stage = documentObject.querySelector(".clean-stage");

  await app.init();
  await pasteOnPage(documentObject, "https://example.com/?utm_source=x");

  assert.equal(stage.dataset.state, "cleaning");
  assert.equal(output.classes.has("is-animating"), false);
  assert.equal(outputText(output), "https://example.com/?utm_source=x");
  assert.equal(clock.pending, 1);

  await clock.advance(app.config.revealHoldMs);
  assert.equal(output.classes.has("is-animating"), true);
  assert.equal(stage.dataset.state, "cleaning");
  assert.equal(clock.pending, 1);

  await clock.advance(app.config.animationTimeoutMs - 1);
  assert.equal(stage.dataset.state, "cleaning");
  await clock.advance(1);
  assert.equal(stage.dataset.state, "done");
  assert.equal(outputText(output), "https://example.com/");
});

test("app cancels the reveal when a second paste arrives during it", async () => {
  const { app, documentObject, clipboardWrites, clock } = createHarness();
  const output = documentObject.querySelector("#clean-output");
  const stage = documentObject.querySelector(".clean-stage");

  await app.init();
  await pasteOnPage(documentObject, "https://example.com/a?fbclid=1");
  await clock.advance(app.config.revealHoldMs - 50);
  assert.equal(output.classes.has("is-animating"), false);

  await pasteOnPage(documentObject, "https://example.com/b?gclid=2");
  assert.equal(outputText(output), "https://example.com/b?gclid=2");
  assert.equal(output.classes.has("is-animating"), false);
  assert.equal(clock.pending, 1);

  await clock.advance(app.config.revealHoldMs);
  assert.equal(output.classes.has("is-animating"), true);
  assert.equal(outputText(output), "https://example.com/b?gclid=2");

  await clock.advance(app.config.animationTimeoutMs + app.config.resultHoldMs);
  assert.deepEqual(clipboardWrites, ["https://example.com/a", "https://example.com/b"]);
  assert.equal(stage.dataset.state, "idle");
  assert.equal(clock.pending, 0);
});

test("app finishes the stage immediately when the injected matchMedia reports reduced motion", async () => {
  const { app, documentObject, clipboardWrites, clock } = createHarness({ reducedMotion: true });
  const output = documentObject.querySelector("#clean-output");
  const status = documentObject.querySelector("#status-message");

  await app.init();
  await pasteOnPage(documentObject, "https://example.com/?utm_source=x");

  assert.deepEqual(clipboardWrites, ["https://example.com/"]);
  assert.equal(output.hidden, true);
  assert.deepEqual(output.children, []);
  assert.equal(app.state.stage, "idle");
  assert.equal(app.state.buttonMode, "paste");
  assert.equal(documentObject.querySelector(".clean-button-label").textContent, "Click to paste a link here");
  assert.equal(clock.pending, 0);

  await pasteOnPage(documentObject, "https://example.com/path?keep=ok");
  assert.equal(status.textContent, "All clear!");
  assert.equal(status.classes.has("is-pulsing"), false);
  assert.equal(output.hidden, true);
  assert.equal(clock.pending, 0);
});

test("app shows Copy immediately under reduced motion when the write-back is refused", async () => {
  const clipboardWrites = [];
  const { app, documentObject, windowObject, clock } = createHarness({
    reducedMotion: true,
    navigatorOverrides: {
      clipboard: createRefusingClipboard({ clipboardWrites })
    }
  });
  const output = documentObject.querySelector("#clean-output");

  await app.init();
  await pasteOnPage(documentObject, "https://example.com/?utm_source=x&keep=1");

  assert.equal(app.state.buttonMode, "copy");
  assert.equal(app.state.stage, "done");
  assert.equal(output.hidden, false);
  assert.equal(outputText(output), "https://example.com/?keep=1");
  assert.equal(windowObject.selection.ranges.length, 1);
  assert.equal(windowObject.selection.ranges[0].node, output);
  assert.equal(clock.pending, 0);
});

test("app ends the animation after the timeout when transitionend never fires", async () => {
  const { app, documentObject, clock } = createHarness();
  const stage = documentObject.querySelector(".clean-stage");

  await app.init();
  await pasteOnPage(documentObject, "https://example.com/?utm_source=x");
  await clock.advance(app.config.revealHoldMs);

  await clock.advance(app.config.animationTimeoutMs - 1);
  assert.equal(stage.dataset.state, "cleaning");
  assert.equal(clock.pending, 1);

  await clock.advance(1);
  assert.equal(stage.dataset.state, "done");
  assert.equal(clock.pending, 1);

  await clock.advance(app.config.resultHoldMs);
  assert.equal(stage.dataset.state, "idle");
  assert.equal(clock.pending, 0);
});

test("app cancels the pending animation and hold when a second paste arrives", async () => {
  const { app, documentObject, clipboardWrites, clock } = createHarness();
  const output = documentObject.querySelector("#clean-output");
  const stage = documentObject.querySelector(".clean-stage");

  await app.init();
  await pasteOnPage(documentObject, "https://example.com/a?fbclid=1");
  await clock.advance(app.config.revealHoldMs + 100);
  assert.equal(output.classes.has("is-animating"), true);

  await pasteOnPage(documentObject, "https://example.com/b?gclid=2");
  assert.equal(outputText(output), "https://example.com/b?gclid=2");
  assert.equal(stage.dataset.state, "cleaning");
  assert.equal(clock.pending, 1);

  await clock.advance(app.config.revealHoldMs + app.config.animationTimeoutMs - 1);
  assert.equal(stage.dataset.state, "cleaning");
  await clock.advance(1);
  assert.equal(stage.dataset.state, "done");
  assert.equal(outputText(output), "https://example.com/b");

  await pasteOnPage(documentObject, "HELLO   WORLD.");
  assert.equal(stage.dataset.state, "cleaning");
  assert.equal(clock.pending, 1);

  await clock.advance(app.config.revealHoldMs + app.config.animationTimeoutMs + app.config.resultHoldMs);
  assert.deepEqual(clipboardWrites, ["https://example.com/a", "https://example.com/b", "Hello world."]);
  assert.deepEqual(app.state.historyEntries.map((entry) => entry.url), ["https://example.com/b", "https://example.com/a"]);
  assert.equal(stage.dataset.state, "idle");
  assert.equal(output.hidden, true);
  assert.equal(clock.pending, 0);
});

test("app cancels the stage on a switch to update mode and returns to idle afterwards", async () => {
  const { app, documentObject, clock } = createHarness();
  const output = documentObject.querySelector("#clean-output");
  const stage = documentObject.querySelector(".clean-stage");

  await app.init();
  await pasteOnPage(documentObject, "https://example.com/?utm_source=y");
  await clock.advance(app.config.revealHoldMs + app.config.animationTimeoutMs);
  assert.equal(stage.dataset.state, "done");

  app.pwa.bindRegistration(createWaitingRegistration());
  assert.equal(stage.dataset.state, "update");
  assert.equal(stage.dataset.mode, "update");
  assert.equal(output.hidden, true);
  assert.equal(clock.pending, 0);

  app.ui.setPrimaryActionMode("paste");
  assert.equal(stage.dataset.state, "idle");
  assert.equal(stage.dataset.mode, "paste");
});

test("app skips the collapse for unchanged results and pulses the status", async () => {
  const { app, documentObject, clock } = createHarness();
  const output = documentObject.querySelector("#clean-output");
  const status = documentObject.querySelector("#status-message");

  await app.init();
  await pasteOnPage(documentObject, "https://example.com/path?keep=ok");

  assert.equal(output.classes.has("is-animating"), false);
  assert.deepEqual(output.children.map((token) => token.className), ["tok tok-same"]);
  assert.equal(status.textContent, "All clear!");
  assert.equal(status.classes.has("is-pulsing"), true);
  assert.equal(app.state.stage, "done");

  await clock.advance(app.config.resultHoldMs);
  assert.equal(app.state.stage, "idle");
  assert.equal(output.hidden, true);
});

test("app clears the stage when the write-back fails unexpectedly", async () => {
  const { app, documentObject, errors, clock } = createHarness({
    navigatorOverrides: {
      clipboard: {
        async writeText() {
          throw new Error("clipboard exploded");
        }
      }
    }
  });

  await app.init();
  await pasteOnPage(documentObject, "https://example.com/?utm_source=x");

  assert.equal(documentObject.querySelector("#clean-output").hidden, true);
  assert.equal(app.state.stage, "idle");
  assert.equal(app.state.buttonMode, "paste");
  assert.equal(
    documentObject.querySelector("#status-message").textContent,
    "Something went sideways while cleaning your clipboard."
  );
  assert.equal(errors.length, 1);
  assert.equal(clock.pending, 0);
});

test("app shows the keyboard hint when the target cannot read the clipboard", async () => {
  const { app, documentObject, errors, clock } = createHarness({
    navigatorOverrides: {
      clipboard: {}
    }
  });
  const button = documentObject.querySelector("#clean-button");
  const stage = documentObject.querySelector(".clean-stage");

  await app.init();
  await button.dispatchEvent({ type: "click" });

  assert.equal(
    documentObject.querySelector("#status-message").textContent,
    "Press Cmd+V or Ctrl+V to paste a link."
  );
  assert.equal(button.disabled, false);
  assert.equal(stage.dataset.state, "idle");
  assert.equal(app.state.buttonMode, "paste");
  assert.equal(documentObject.querySelector("#clean-output").hidden, true);
  assert.equal(clock.pending, 0);
  assert.deepEqual(errors, []);
});

function createRefusingClipboard({ refusals = 1, clipboardWrites }) {
  let remainingRefusals = refusals;

  return {
    async readText() {
      return "";
    },

    async writeText(value) {
      if (remainingRefusals > 0) {
        remainingRefusals -= 1;
        const error = new Error("Write permission denied.");
        error.name = "NotAllowedError";
        throw error;
      }

      clipboardWrites.push(value);
    }
  };
}

test("app switches the control to Copy beside the selected output when the write-back is refused", async () => {
  const clipboardWrites = [];
  const { app, documentObject, windowObject, errors, clock } = createHarness({
    navigatorOverrides: {
      clipboard: createRefusingClipboard({ clipboardWrites })
    }
  });
  const button = documentObject.querySelector("#clean-button");
  const output = documentObject.querySelector("#clean-output");
  const stage = documentObject.querySelector(".clean-stage");

  await app.init();
  await pasteOnPage(documentObject, "https://example.com/?utm_source=x&keep=1");
  assert.equal(app.state.stage, "cleaning");
  assert.equal(app.state.buttonMode, "paste");

  await clock.advance(app.config.revealHoldMs + app.config.animationTimeoutMs);
  assert.deepEqual(clipboardWrites, []);
  assert.equal(clock.pending, 0);
  assert.equal(app.state.buttonMode, "copy");
  assert.equal(documentObject.querySelector(".clean-button-label").textContent, "Copy");
  assert.equal(documentObject.querySelector("#status-message").textContent, "All clear!");
  assert.equal(stage.dataset.state, "done");
  assert.equal(stage.dataset.mode, "copy");
  assert.equal(button.classes.has("push-button"), true);
  assert.equal(button.classes.has("paste-target"), false);
  assert.equal(output.hidden, false);
  assert.equal(output.classes.has("is-animating"), false);
  assert.equal(outputText(output), "https://example.com/?keep=1");
  assert.equal(windowObject.selection.ranges.length, 1);
  assert.equal(windowObject.selection.ranges[0].node, output);
  assert.equal(app.state.historyEntries[0].url, "https://example.com/?keep=1");
  assert.deepEqual(errors, []);
});

test("app writes the last result when Copy is tapped, then empties the output and returns to the target", async () => {
  const clipboardWrites = [];
  const { app, documentObject, clock } = createHarness({
    navigatorOverrides: {
      clipboard: createRefusingClipboard({ clipboardWrites })
    }
  });
  const button = documentObject.querySelector("#clean-button");
  const output = documentObject.querySelector("#clean-output");
  const stage = documentObject.querySelector(".clean-stage");

  await app.init();
  await pasteOnPage(documentObject, "HELLO   WORLD.");
  await clock.advance(app.config.revealHoldMs + app.config.animationTimeoutMs);
  assert.equal(outputText(output), "Hello world.");

  await button.dispatchEvent({ type: "click" });

  assert.deepEqual(clipboardWrites, ["Hello world."]);
  assert.equal(output.hidden, true);
  assert.deepEqual(output.children, []);
  assert.equal(app.state.buttonMode, "paste");
  assert.equal(documentObject.querySelector(".clean-button-label").textContent, "Click to paste a link here");
  assert.equal(stage.dataset.state, "idle");
  assert.equal(stage.dataset.mode, "paste");
  assert.equal(button.classes.has("paste-target"), true);
  assert.equal(button.classes.has("push-button"), false);
  assert.equal(documentObject.querySelector("#status-message").textContent, "All clear!");
});

test("app keeps the Copy control and reports the block when Copy is refused too", async () => {
  const clipboardWrites = [];
  const { app, documentObject } = createHarness({
    navigatorOverrides: {
      clipboard: createRefusingClipboard({ refusals: 2, clipboardWrites })
    }
  });
  const output = documentObject.querySelector("#clean-output");

  await app.init();
  await pasteOnPage(documentObject, "plain text");
  await documentObject.querySelector("#clean-button").dispatchEvent({ type: "click" });

  assert.deepEqual(clipboardWrites, []);
  assert.equal(app.state.buttonMode, "copy");
  assert.equal(output.hidden, false);
  assert.equal(outputText(output), "plain text");
  assert.equal(
    documentObject.querySelector("#status-message").textContent,
    "Clipboard access is blocked. Try allowing clipboard permissions."
  );
});

test("app leaves Copy mode when a new paste replaces the held result", async () => {
  const clipboardWrites = [];
  const { app, documentObject, clock } = createHarness({
    navigatorOverrides: {
      clipboard: createRefusingClipboard({ clipboardWrites })
    }
  });
  const output = documentObject.querySelector("#clean-output");
  const stage = documentObject.querySelector(".clean-stage");

  await app.init();
  await pasteOnPage(documentObject, "plain text");
  assert.equal(app.state.buttonMode, "copy");

  await pasteOnPage(documentObject, "https://example.com/?utm_source=x");
  assert.equal(app.state.buttonMode, "paste");
  assert.equal(stage.dataset.mode, "paste");
  assert.equal(stage.dataset.state, "cleaning");
  assert.deepEqual(clipboardWrites, ["https://example.com/"]);

  await clock.advance(app.config.revealHoldMs + app.config.animationTimeoutMs + app.config.resultHoldMs);
  assert.equal(stage.dataset.state, "idle");
  assert.equal(output.hidden, true);
  assert.equal(clock.pending, 0);
});

test("app renders history newest-first on desktop and newest-near-action on mobile", async () => {
  const olderEntry = {
    url: "https://example.com/older",
    timestamp: Date.now() - 120_000
  };
  const newerEntry = {
    url: "https://example.com/newer",
    timestamp: Date.now() - 60_000
  };

  const desktopHarness = createHarness({
    historyEntries: [olderEntry, newerEntry],
    innerWidth: 960
  });
  await desktopHarness.app.init();
  assert.deepEqual(
    desktopHarness.documentObject.querySelector("#history-list").children.map((item) => item.children[0].href),
    ["https://example.com/newer", "https://example.com/older"]
  );

  const mobileHarness = createHarness({
    historyEntries: [olderEntry, newerEntry],
    innerWidth: 390
  });
  await mobileHarness.app.init();
  assert.deepEqual(
    mobileHarness.documentObject.querySelector("#history-list").children.map((item) => item.children[0].href),
    ["https://example.com/older", "https://example.com/newer"]
  );
});

test("app shares saved history entries when the Web Share API can share them", async () => {
  const entry = {
    url: "https://example.com/shared",
    timestamp: Date.now()
  };
  const shareCalls = [];
  const canShareCalls = [];
  const { app, documentObject } = createHarness({
    historyEntries: [entry],
    navigatorOverrides: {
      canShare(data) {
        canShareCalls.push(data);
        return true;
      },

      async share(data) {
        shareCalls.push(data);
      }
    }
  });
  let preventedDefault = false;

  await app.init();
  const link = documentObject.querySelector("#history-list").children[0].children[0];
  await link.dispatchEvent({
    type: "click",
    preventDefault() {
      preventedDefault = true;
    }
  });

  assert.equal(preventedDefault, true);
  assert.deepEqual(canShareCalls, [{ url: entry.url }]);
  assert.deepEqual(shareCalls, [{ url: entry.url }]);
  assert.equal(link.href, entry.url);
  assert.equal(link.target, "_blank");
  assert.equal(link.rel, "noopener noreferrer");
});

test("app leaves saved history links as safe external links when sharing is unavailable", async () => {
  const entry = {
    url: "https://example.com/fallback",
    timestamp: Date.now()
  };
  const { app, documentObject } = createHarness({
    historyEntries: [entry]
  });
  let preventedDefault = false;

  await app.init();
  const link = documentObject.querySelector("#history-list").children[0].children[0];
  await link.dispatchEvent({
    type: "click",
    preventDefault() {
      preventedDefault = true;
    }
  });

  assert.equal(preventedDefault, false);
  assert.equal(link.href, entry.url);
  assert.equal(link.target, "_blank");
  assert.equal(link.rel, "noopener noreferrer");
});

test("app falls back to saved history links when Web Share cannot share an entry", async () => {
  const entry = {
    url: "https://example.com/cannot-share",
    timestamp: Date.now()
  };
  const shareCalls = [];
  const { app, documentObject } = createHarness({
    historyEntries: [entry],
    navigatorOverrides: {
      canShare() {
        return false;
      },

      async share(data) {
        shareCalls.push(data);
      }
    }
  });
  let preventedDefault = false;

  await app.init();
  const link = documentObject.querySelector("#history-list").children[0].children[0];
  await link.dispatchEvent({
    type: "click",
    preventDefault() {
      preventedDefault = true;
    }
  });

  assert.equal(preventedDefault, false);
  assert.deepEqual(shareCalls, []);
});

test("app ignores user-cancelled saved history shares", async () => {
  const entry = {
    url: "https://example.com/cancelled-share",
    timestamp: Date.now()
  };
  const abortError = new Error("share cancelled");
  abortError.name = "AbortError";
  const { app, documentObject, errors } = createHarness({
    historyEntries: [entry],
    navigatorOverrides: {
      async share() {
        throw abortError;
      }
    }
  });

  await app.init();
  const link = documentObject.querySelector("#history-list").children[0].children[0];
  await link.dispatchEvent({
    type: "click",
    preventDefault() {}
  });

  assert.deepEqual(errors, []);
});

function createWaitingRegistration() {
  return {
    waiting: {
      postMessage() {}
    },
    addEventListener() {},
    async update() {}
  };
}

test("app ignores pastes and drops in update mode", async () => {
  const { app, documentObject, clipboardWrites } = createHarness();
  const status = documentObject.querySelector("#status-message");

  await app.init();
  app.pwa.bindRegistration(createWaitingRegistration());

  const documentPaste = createPasteEvent(
    { "text/plain": "https://example.com/?utm_source=x" },
    { target: new FakeElement("BUTTON") }
  );
  const drop = createDragEvent("drop", { "text/plain": "https://example.com/?utm_source=x" });
  await documentObject.dispatchEvent(documentPaste);
  await documentObject.querySelector(".app-panel-hero").dispatchEvent(drop);

  assert.equal(documentPaste.defaultPrevented, false);
  assert.equal(drop.defaultPrevented, false);
  assert.deepEqual(clipboardWrites, []);
  assert.equal(app.state.buttonMode, "update");
  assert.equal(status.textContent, "A new version for this app is available online.");
});

test("app turns the target into a full-row button in update mode and restores it afterwards", async () => {
  const { app, documentObject } = createHarness({
    navigatorOverrides: {
      onLine: false
    }
  });
  const button = documentObject.querySelector("#clean-button");
  const output = documentObject.querySelector("#clean-output");
  const stage = documentObject.querySelector(".clean-stage");
  const label = documentObject.querySelector(".clean-button-label");

  await app.init();
  app.pwa.bindRegistration(createWaitingRegistration());

  assert.equal(stage.dataset.state, "update");
  assert.equal(stage.dataset.mode, "retry-update");
  assert.equal(button.classes.has("push-button"), true);
  assert.equal(button.classes.has("paste-target"), false);
  assert.equal(output.hidden, true);
  assert.equal(label.textContent, "Try again");

  app.pwa.setUpdateMode();
  assert.equal(stage.dataset.state, "update");
  assert.equal(stage.dataset.mode, "retry-update");

  app.ui.setPrimaryActionMode("paste");
  assert.equal(stage.dataset.state, "idle");
  assert.equal(stage.dataset.mode, "paste");
  assert.equal(button.classes.has("paste-target"), true);
  assert.equal(button.classes.has("push-button"), false);
  assert.equal(label.textContent, "Click to paste a link here");
  assert.equal(
    documentObject.querySelector("#status-message").textContent,
    "Remove junk parameters from any URL you paste or drop in."
  );

  await app.history.save("https://example.com/cleaned");
  app.ui.setPrimaryActionMode("update");
  app.ui.setPrimaryActionMode("paste");
  assert.equal(documentObject.querySelector("#status-message").textContent, "cleanmylink");
});

test("app shows the first-run status on an empty history and the app name once history holds a link", async () => {
  const empty = createHarness();
  const emptyStatus = empty.documentObject.querySelector("#status-message");
  let pending = empty.app.init();
  assert.equal(emptyStatus.textContent, "");
  await pending;
  assert.equal(emptyStatus.textContent, "Remove junk parameters from any URL you paste or drop in.");
  assert.equal(emptyStatus.classes.has("is-swapping"), false);

  const returning = createHarness({
    historyEntries: [{ url: "https://example.com/kept", timestamp: Date.now() - 1000 }]
  });
  const returningStatus = returning.documentObject.querySelector("#status-message");
  pending = returning.app.init();
  assert.equal(returningStatus.textContent, "");
  await pending;
  assert.equal(returningStatus.textContent, "cleanmylink");
  assert.equal(returningStatus.classes.has("is-swapping"), false);

  const expired = createHarness({
    historyEntries: [{ url: "https://example.com/old", timestamp: Date.now() - 73 * 60 * 60 * 1000 }]
  });
  await expired.app.init();
  assert.equal(
    expired.documentObject.querySelector("#status-message").textContent,
    "Remove junk parameters from any URL you paste or drop in."
  );
});

test("app switches PWA update actions between offline retry and online activation", async () => {
  const postedMessages = [];
  const registration = {
    waiting: {
      postMessage(message) {
        postedMessages.push(message);
      }
    },
    addEventListener() {},
    async update() {}
  };
  const { app, documentObject, navigatorObject } = createHarness({
    navigatorOverrides: {
      onLine: false
    }
  });

  app.pwa.bindRegistration(registration);

  assert.equal(app.state.buttonMode, "retry-update");
  assert.equal(documentObject.querySelector("#status-message").textContent, "Network went offline, can't update.");
  assert.equal(documentObject.querySelector(".clean-button-label").textContent, "Try again");

  navigatorObject.onLine = true;
  app.pwa.setUpdateMode();
  assert.equal(app.state.buttonMode, "update");
  assert.equal(documentObject.querySelector("#status-message").textContent, "A new version for this app is available online.");
  assert.equal(documentObject.querySelector(".clean-button-label").textContent, "Update Now");

  await app.pwa.activateUpdate();

  assert.equal(app.state.isReloadingForUpdate, true);
  assert.deepEqual(postedMessages, [{ type: "SKIP_WAITING" }]);
});

// A double for the Web Animations API on one element: its rect is the height
// on screen, which an easing may be moving, and `natural` is what the
// content needs once it has changed. The test flips `changed` around a
// change to tell the two reads apart.
function easingDouble(element, animations) {
  const double = { rect: 0, natural: 0, changed: false };
  element.getBoundingClientRect = () => ({ height: double.changed ? double.natural : double.rect });
  element.animate = (keyframes, options) => {
    const animation = {
      element,
      keyframes,
      options,
      cancelled: false,
      cancel() {
        this.cancelled = true;
      }
    };
    animations.push(animation);
    return animation;
  };
  return double;
}

test("app eases the hero copy between heights around a status change and keeps the history bottom in view", async () => {
  const { app, documentObject } = createHarness({
    historyEntries: [{ url: "https://example.com/a", timestamp: Date.now() }]
  });
  const copy = documentObject.querySelector(".hero-copy");
  const panel = documentObject.querySelector(".app-panel-hero");
  const section = documentObject.querySelector(".history-section");
  const status = documentObject.querySelector("#status-message");
  const animations = [];
  const heights = easingDouble(copy, animations);
  let text = status.textContent;
  Object.defineProperty(status, "textContent", {
    get: () => text,
    set: (value) => {
      text = value;
      heights.changed = true;
    }
  });
  panel.animate = () => {
    throw new Error("the panel itself is not eased");
  };
  section.scrollHeight = 500;
  section.clientHeight = 200;

  await app.init();
  assert.equal(animations.length, 0);

  Object.assign(heights, { rect: 300, natural: 120, changed: false });
  app.ui.setStatus("success");

  assert.equal(status.textContent, "All clear!");
  assert.equal(status.classes.has("is-swapping"), true);
  assert.equal(animations.length, 1);
  assert.deepEqual(animations[0].keyframes, [{ height: "300px" }, { height: "120px" }]);
  assert.equal(animations[0].options.duration, app.config.heightEaseMs);
  assert.equal(animations[0].options.delay, 0);
  assert.equal(copy.classes.has("is-resizing"), true);
  assert.equal(panel.classes.has("is-resizing"), false);
  assert.equal(app.state.heightAnimations.get(copy), animations[0]);
  assert.equal(section.scrollTop, 500);

  animations[0].onfinish();
  assert.equal(animations[0].cancelled, true);
  assert.equal(copy.classes.has("is-resizing"), false);
  assert.equal(app.state.heightAnimations.size, 0);

  Object.assign(heights, { rect: 120, natural: 120, changed: false });
  app.ui.setStatus("success");
  assert.equal(animations.length, 1);

  Object.assign(heights, { rect: 120, natural: 200, changed: false });
  app.ui.setStatus("empty");
  assert.deepEqual(animations[1].keyframes, [{ height: "120px" }, { height: "200px" }]);

  Object.assign(heights, { rect: 150, natural: 260, changed: false });
  app.ui.setStatus("blocked");
  assert.equal(animations.length, 3);
  assert.equal(animations[1].cancelled, true);
  assert.deepEqual(animations[2].keyframes, [{ height: "150px" }, { height: "260px" }]);
  assert.equal(app.state.heightAnimations.get(copy), animations[2]);
});

test("app eases the output from the box it replaces, through the collapse, and the stage back to the target", async () => {
  const { app, documentObject, clock } = createHarness({
    clipboardText: "https://example.com/path?utm_source=newsletter&keep=1"
  });
  const output = documentObject.querySelector("#clean-output");
  const stage = documentObject.querySelector(".clean-stage");
  const button = documentObject.querySelector("#clean-button");
  const animations = [];
  easingDouble(output, animations);
  easingDouble(stage, animations);
  // The stage row is the target's box while the output is hidden and the
  // output's box otherwise; the output's own height is that of its text,
  // which the end styles of the collapse bring down to the clean line.
  const heights = { target: 60, text: 100, collapsed: 60 };
  output.getBoundingClientRect = () => ({
    height: output.hidden ? 0 : output.classes.has("is-animating") ? heights.collapsed : heights.text
  });
  stage.getBoundingClientRect = () => ({ height: output.hidden ? heights.target : heights.text });
  output.offsetWidth = 320;
  const measuring = [];
  const toggle = output.classList.toggle;
  output.classList.toggle = (name, force) => {
    if (name === "is-animating" && force) {
      measuring.push(output.classes.has("is-measuring"));
    }
    return toggle(name, force);
  };

  await app.init();
  await button.dispatchEvent({ type: "click" });

  // The reveal: the output takes the target's height and grows to its text.
  assert.equal(output.hidden, false);
  assert.equal(stage.dataset.state, "cleaning");
  assert.equal(animations.length, 1);
  assert.equal(animations[0].element, output);
  assert.deepEqual(animations[0].keyframes, [{ height: "60px" }, { height: "100px" }]);
  assert.equal(output.classes.has("is-resizing"), true);
  assert.equal(stage.classes.has("is-resizing"), false);

  // The collapse: the end height is measured with the transitions off and
  // taken back, then the output eases to it on the transition's clock.
  await clock.advance(app.config.revealHoldMs);
  assert.deepEqual(measuring, [true, false]);
  assert.equal(output.classes.has("is-measuring"), false);
  assert.equal(output.classes.has("is-animating"), true);
  assert.equal(animations.length, 2);
  assert.equal(animations[0].cancelled, true);
  assert.equal(animations[1].element, output);
  assert.deepEqual(animations[1].keyframes, [{ height: "100px" }, { height: "60px" }]);
  assert.equal(animations[1].options.delay, app.config.tokenCollapseDelayMs);
  assert.equal(animations[1].options.duration, app.config.tokenCollapseMs);

  // The hold: the clean line renders at the height the collapse reached.
  heights.text = 60;
  await output.dispatchEvent({ type: "transitionend", propertyName: "font-size" });
  assert.equal(stage.dataset.state, "done");
  assert.equal(animations.length, 2);

  // The reset: the target is back before the stage row is measured, so the
  // row eases from the output's height to the target's and no lower.
  heights.text = 90;
  await clock.advance(app.config.resultHoldMs);
  assert.equal(output.hidden, true);
  assert.equal(stage.dataset.state, "idle");
  assert.equal(animations.length, 3);
  assert.equal(animations[2].element, stage);
  assert.deepEqual(animations[2].keyframes, [{ height: "90px" }, { height: "60px" }]);
  assert.equal(stage.classes.has("is-resizing"), true);

  animations[2].onfinish();
  assert.equal(stage.classes.has("is-resizing"), false);
  assert.equal(app.state.heightAnimations.size, 0);
});

test("app changes the hero copy without easing under reduced motion", async () => {
  const { app, documentObject } = createHarness({ reducedMotion: true });
  const copy = documentObject.querySelector(".hero-copy");
  const status = documentObject.querySelector("#status-message");
  let calls = 0;

  copy.getBoundingClientRect = () => ({ height: calls ? 120 : 300 });
  copy.animate = () => {
    calls += 1;
    return {};
  };

  await app.init();
  app.ui.setStatus("success");

  assert.equal(calls, 0);
  assert.equal(status.textContent, "All clear!");
  assert.equal(status.classes.has("is-swapping"), false);
  assert.equal(copy.classes.has("is-resizing"), false);
});

test("app marks the first history render as entering and only the newest entry after a clean", async () => {
  const { app, documentObject, windowObject } = createHarness({
    historyEntries: [{ url: "https://example.com/old", timestamp: Date.now() }]
  });
  const list = documentObject.querySelector("#history-list");

  await app.init();
  assert.equal(list.classes.has("is-entering"), true);
  assert.deepEqual(list.children.map((item) => item.className), ["history-item"]);

  await pasteOnPage(documentObject, "https://example.com/new?utm_source=x");
  assert.equal(list.classes.has("is-entering"), false);
  assert.deepEqual(
    list.children.map((item) => item.className),
    ["history-item", "history-item is-new"]
  );

  windowObject.innerWidth = 1280;
  app.layout.apply();
  assert.equal(list.classes.has("is-entering"), false);
  assert.deepEqual(
    list.children.map((item) => item.className),
    ["history-item", "history-item"]
  );
});

// A resolver answer that arrives after the clean, with a title.
function lateTitle(app, url, title) {
  return app.resolving.attachLate(url, { promise: Promise.resolve({ meta: { title } }) }, undefined);
}

// A link the test can tell was focused again, and how.
function trackFocus(documentObject, element) {
  const calls = [];
  element.focus = (options) => {
    calls.push(options);
    documentObject.activeElement = element;
  };
  documentObject.activeElement = element;
  return calls;
}

test("app keeps the item and its link through a late title and changes only what the title changes", async () => {
  const older = { url: "https://example.com/older", timestamp: Date.now() - 60_000 };
  const { app, documentObject } = createHarness({ historyEntries: [older] });
  const list = documentObject.querySelector("#history-list");

  await app.init();
  await pasteOnPage(documentObject, "https://www.example.com/article?utm_source=x");
  const [olderItem, item] = list.children;
  const link = item.children[0];
  const focusCalls = trackFocus(documentObject, link);
  assert.deepEqual(link.children.map((child) => child.className), ["history-url", "history-meta"]);

  assert.equal(await lateTitle(app, "https://www.example.com/article", "An article"), true);

  assert.deepEqual(list.children, [olderItem, item]);
  assert.equal(item.children[0], link);
  assert.deepEqual(
    link.children.map((child) => [child.className, child.textContent]),
    [
      ["history-domain", "example.com"],
      ["history-title", "An article"],
      ["history-meta", "Saved 1 min ago"]
    ]
  );
  assert.equal(link.attributes.get("aria-label"), "An article");
  assert.equal(item.classes.has("has-title"), true);
  assert.equal(item.className, "history-item is-new");
  assert.deepEqual(focusCalls, [], "focus that stayed put is left alone");
});

test("app keeps every item that was there through a merge that adds an entry", async () => {
  const now = Date.now();
  const { app, documentObject } = createHarness({ historyEntries: [
    { url: "https://example.com/a", timestamp: now - 60_000, meta: { title: "A" } },
    { url: "https://example.com/b", timestamp: now - 180_000 }
  ] });
  const list = documentObject.querySelector("#history-list");

  await app.init();
  const [itemB, itemA] = list.children;

  assert.equal(await app.syncing.apply([{ url: "https://example.com/c", timestamp: now - 120_000 }], undefined), true);

  assert.equal(list.children.length, 3);
  assert.equal(list.children[0], itemB);
  assert.equal(list.children[2], itemA);
  assert.equal(list.children[1].children[0].href, "https://example.com/c");
  assert.ok(list.children.every((item) => item.className === "history-item"));
});

test("app gives a link cleaned again a new item, marked new, in place of the old one", async () => {
  const now = Date.now();
  const { app, documentObject } = createHarness({ historyEntries: [
    { url: "https://example.com/again", timestamp: now - 60_000 },
    { url: "https://example.com/other", timestamp: now - 120_000 }
  ] });
  const list = documentObject.querySelector("#history-list");

  await app.init();
  const [otherItem, oldItem] = list.children;

  await pasteOnPage(documentObject, "https://example.com/again");

  assert.equal(list.children.length, 2);
  assert.equal(list.children[0], otherItem);
  assert.notEqual(list.children[1], oldItem);
  assert.equal(list.children[1].className, "history-item is-new");
  assert.equal(list.children[1].children[0].href, "https://example.com/again");
  assert.equal(oldItem.parentNode, null);
});

test("app leaves the arrival running through a late title, and a second clean or a layout change ends it", async () => {
  const { app, documentObject, windowObject } = createHarness({ historyEntries: [
    { url: "https://example.com/old", timestamp: Date.now() - 60_000 }
  ] });
  const list = documentObject.querySelector("#history-list");

  await app.init();
  await pasteOnPage(documentObject, "https://example.com/first?utm_source=x");
  await lateTitle(app, "https://example.com/first", "First");
  assert.deepEqual(list.children.map((item) => item.className), ["history-item", "history-item is-new"]);
  const first = list.children[1];

  await pasteOnPage(documentObject, "https://example.com/second?utm_source=x");
  assert.equal(list.children[1], first);
  assert.deepEqual(
    list.children.map((item) => item.className),
    ["history-item", "history-item", "history-item is-new"]
  );
  assert.equal(first.classes.has("has-title"), true, "has-title is put back after className");

  windowObject.innerWidth = 1280;
  app.layout.apply();
  assert.deepEqual(
    list.children.map((item) => item.children[0].href),
    ["https://example.com/second", "https://example.com/first", "https://example.com/old"]
  );
  assert.deepEqual(list.children.map((item) => item.className), ["history-item", "history-item", "history-item"]);
  assert.equal(first.classes.has("has-title"), true);
});

test("app takes out the element of an entry that expires and keeps the others", async () => {
  const now = Date.now();
  const { app, documentObject } = createHarness({ historyEntries: [
    { url: "https://example.com/a", timestamp: now - 60_000 },
    { url: "https://example.com/b", timestamp: now - 120_000 },
    { url: "https://example.com/c", timestamp: now - 180_000 }
  ] });
  const list = documentObject.querySelector("#history-list");

  await app.init();
  const [itemC, itemB, itemA] = list.children;
  const focusCalls = trackFocus(documentObject, itemB.children[0]);

  app.state.historyEntries[1].timestamp = now - app.config.historyTtlMs;
  assert.equal(await app.syncing.apply([], undefined), true);

  assert.deepEqual(list.children, [itemC, itemA]);
  assert.equal(itemB.parentNode, null);
  assert.deepEqual(focusCalls, [], "a link that left the list is not focused again");
});

test("app focuses a link again once after a move took its focus", async () => {
  const now = Date.now();
  const { app, documentObject, windowObject } = createHarness({ historyEntries: [
    { url: "https://example.com/a", timestamp: now - 60_000 },
    { url: "https://example.com/b", timestamp: now - 120_000 },
    { url: "https://example.com/c", timestamp: now - 180_000 }
  ] });
  const list = documentObject.querySelector("#history-list");
  const { body } = documentObject;

  await app.init();
  const link = list.children[1].children[0];
  const focusCalls = trackFocus(documentObject, link);
  // A browser moves focus to body when it moves the focused element.
  const insertBefore = list.insertBefore.bind(list);
  list.insertBefore = (node, reference) => {
    documentObject.activeElement = body;
    return insertBefore(node, reference);
  };

  windowObject.innerWidth = 1280;
  app.layout.apply();

  assert.deepEqual(
    list.children.map((item) => item.children[0].href),
    ["https://example.com/a", "https://example.com/b", "https://example.com/c"]
  );
  assert.deepEqual(focusCalls, [{ preventScroll: true }]);
  assert.equal(documentObject.activeElement, link);
});

function groupParts(item) {
  const [details] = item.children;
  const [summary, inner] = details.children;
  return { details, summary, inner };
}

// The list as the user reads it: a URL for an item, and for a group its
// summary, whether it is open, and the URLs inside.
function describeList(list) {
  return list.children.map((item) => {
    if (!item.className.includes("history-group")) {
      return item.children[0].href;
    }

    const { details, summary, inner } = groupParts(item);
    return [summary.textContent, details.open, inner.children.map((member) => member.children[0].href)];
  });
}

function titledEntry(url, minutesAgo, title) {
  return { url, timestamp: Date.now() - minutesAgo * 60_000, meta: { title } };
}

// A toggle as the browser reports it after the user opens or closes a group.
async function toggleGroup(item, open) {
  const { details } = groupParts(item);
  details.open = open;
  await details.dispatchEvent({ type: "toggle" });
}

test("app renders three titled entries of one domain as one group row with items under its summary", async () => {
  const { app, documentObject } = createHarness({
    innerWidth: 1280,
    historyEntries: [
      titledEntry("https://example.com/a1", 1, "A1"),
      { url: "https://example.com/plain", timestamp: Date.now() - 2 * 60_000 },
      titledEntry("https://www.example.com/a2", 3, "A2"),
      titledEntry("https://other.example/x", 4, "Other"),
      titledEntry("https://example.com/a3", 5, "A3")
    ]
  });
  const list = documentObject.querySelector("#history-list");

  await app.init();

  assert.deepEqual(describeList(list), [
    ["example.com", false, ["https://example.com/a1", "https://www.example.com/a2", "https://example.com/a3"]],
    "https://example.com/plain",
    "https://other.example/x"
  ]);
  const [group] = list.children;
  const { details, summary, inner } = groupParts(group);
  assert.equal(group.className, "history-item history-group");
  assert.equal(details.tagName, "DETAILS");
  assert.equal(summary.tagName, "SUMMARY");
  assert.equal(summary.className, "history-group-summary");
  assert.equal(inner.tagName, "UL");
  assert.equal(inner.className, "history-group-list");
  for (const item of inner.children) {
    assert.equal(item.className, "history-item");
    assert.equal(item.classes.has("has-title"), true);
    assert.deepEqual(item.children[0].children.map((child) => child.className), ["history-title", "history-meta"]);
  }
  assert.deepEqual(
    inner.children.map((item) => item.children[0].attributes.get("aria-label")),
    ["A1", "A2", "A3"]
  );
  assert.deepEqual(
    list.children[2].children[0].children.map((child) => child.className),
    ["history-domain", "history-title", "history-meta"]
  );
});

test("app opens the group a cleaned link lands in and marks only that item new", async () => {
  const { app, documentObject } = createHarness({
    historyEntries: [
      titledEntry("https://example.com/a1", 1, "A1"),
      titledEntry("https://example.com/a2", 2, "A2"),
      titledEntry("https://other.example/x", 3, "Other"),
      titledEntry("https://example.com/a3", 4, "A3")
    ]
  });
  const list = documentObject.querySelector("#history-list");

  await app.init();
  const group = list.children[1];
  const { details, inner } = groupParts(group);
  const oldItem = inner.children[1];
  assert.equal(details.open, false);

  // Saved again, the link keeps its title and so stays in the group.
  await pasteOnPage(documentObject, "https://example.com/a2");

  assert.deepEqual(describeList(list), [
    "https://other.example/x",
    ["example.com", true, ["https://example.com/a3", "https://example.com/a1", "https://example.com/a2"]]
  ]);
  assert.equal(list.children[1], group, "the group moved to the end and is the same element");
  assert.notEqual(inner.children[2], oldItem);
  assert.deepEqual(inner.children.map((item) => item.className), ["history-item", "history-item", "history-item is-new"]);
  assert.equal(group.className, "history-item history-group");
  assert.deepEqual([...app.state.openDomains], ["example.com"]);
});

test("app opens a group a late title forms, with no item marked new and the same links inside", async () => {
  const { app, documentObject } = createHarness({
    historyEntries: [
      titledEntry("https://example.com/a1", 1, "A1"),
      { url: "https://plain.example/p", timestamp: Date.now() - 2 * 60_000 },
      titledEntry("https://example.com/a2", 3, "A2")
    ]
  });
  const list = documentObject.querySelector("#history-list");

  await app.init();
  await pasteOnPage(documentObject, "https://example.com/new?utm_source=x");
  const links = new Map(list.children.map((item) => [item.children[0].href, item.children[0]]));

  await lateTitle(app, "https://example.com/new", "New");

  assert.deepEqual(describeList(list), [
    "https://plain.example/p",
    ["example.com", true, ["https://example.com/a2", "https://example.com/a1", "https://example.com/new"]]
  ]);
  const { inner } = groupParts(list.children[1]);
  assert.deepEqual(inner.children.map((item) => item.className), ["history-item", "history-item", "history-item"]);
  assert.deepEqual(
    inner.children.map((item) => item.children[0]),
    ["https://example.com/a2", "https://example.com/a1", "https://example.com/new"].map((url) => links.get(url))
  );
});

test("app keeps a group the user opened open, and the same element, through a merge and a layout change", async () => {
  const { app, documentObject, windowObject } = createHarness({
    historyEntries: [
      titledEntry("https://example.com/a1", 1, "A1"),
      titledEntry("https://example.com/a2", 2, "A2"),
      titledEntry("https://example.com/a3", 3, "A3"),
      titledEntry("https://other.example/x", 4, "Other")
    ]
  });
  const list = documentObject.querySelector("#history-list");

  await app.init();
  const group = list.children[1];
  await toggleGroup(group, true);
  assert.deepEqual([...app.state.openDomains], ["example.com"]);

  assert.equal(await app.syncing.apply([titledEntry("https://merged.example/m", 2.5, "Merged")], undefined), true);
  assert.equal(list.children[2], group);
  assert.equal(groupParts(group).details.open, true);

  windowObject.innerWidth = 1280;
  app.layout.apply();
  assert.deepEqual(describeList(list), [
    ["example.com", true, ["https://example.com/a1", "https://example.com/a2", "https://example.com/a3"]],
    "https://merged.example/m",
    "https://other.example/x"
  ]);
  assert.equal(list.children[0], group);
});

test("app keeps a group the user closed closed through the next render", async () => {
  const { app, documentObject } = createHarness({
    historyEntries: [
      titledEntry("https://example.com/a1", 1, "A1"),
      titledEntry("https://example.com/a2", 2, "A2"),
      titledEntry("https://example.com/a3", 3, "A3")
    ]
  });
  const list = documentObject.querySelector("#history-list");

  await app.init();
  await pasteOnPage(documentObject, "https://example.com/a3");
  const group = list.children[0];
  assert.equal(groupParts(group).details.open, true);

  await toggleGroup(group, false);
  assert.deepEqual([...app.state.openDomains], []);

  await pasteOnPage(documentObject, "https://other.example/x");
  assert.deepEqual(describeList(list), [
    ["example.com", false, ["https://example.com/a2", "https://example.com/a1", "https://example.com/a3"]],
    "https://other.example/x"
  ]);
  assert.equal(list.children[0], group);
});

test("app focuses the summary of a group that a merge forms closed around the focused link", async () => {
  const { app, documentObject, windowObject } = createHarness({ historyEntries: [
    titledEntry("https://example.com/a1", 1, "A1"),
    { url: "https://plain.example/p", timestamp: Date.now() - 2 * 60_000 },
    titledEntry("https://example.com/a2", 3, "A2")
  ] });
  const list = documentObject.querySelector("#history-list");
  const { body } = documentObject;

  await app.init();
  const link = list.children[2].children[0];
  const linkFocus = trackFocus(documentObject, link);
  // A browser moves focus to body when the focused element moves, and a link
  // inside a closed details cannot take it back.
  const insertBefore = list.insertBefore.bind(list);
  list.insertBefore = (node, reference) => {
    documentObject.activeElement = body;
    return insertBefore(node, reference);
  };

  await app.syncing.apply([titledEntry("https://example.com/a3", 4, "A3")], undefined);

  const group = list.children[1];
  const { details, summary, inner } = groupParts(group);
  assert.equal(details.open, false);
  assert.ok(inner.children.some((item) => item.children[0] === link), "the link moved into the group");
  assert.deepEqual(linkFocus, []);
  assert.equal(summary.focused, true);

  // Inside an open group the link itself takes focus back, and a link outside
  // a closed group does too.
  await toggleGroup(group, true);
  const insideFocus = trackFocus(documentObject, link);
  windowObject.innerWidth = 1280;
  app.layout.apply();
  assert.deepEqual(insideFocus, [{ preventScroll: true }]);

  await toggleGroup(group, false);
  const plainLink = list.children[1].children[0];
  assert.equal(plainLink.href, "https://plain.example/p");
  const plainFocus = trackFocus(documentObject, plainLink);
  windowObject.innerWidth = 390;
  app.layout.apply();
  assert.deepEqual(plainFocus, [{ preventScroll: true }]);
});

test("app renders a group a sync merge forms closed", async () => {
  const { app, documentObject } = createHarness({
    historyEntries: [
      titledEntry("https://example.com/a1", 1, "A1"),
      titledEntry("https://example.com/a2", 2, "A2")
    ]
  });
  const list = documentObject.querySelector("#history-list");

  await app.init();
  assert.equal(await app.syncing.apply([titledEntry("https://example.com/a3", 3, "A3")], undefined), true);

  assert.deepEqual(describeList(list), [
    ["example.com", false, ["https://example.com/a3", "https://example.com/a2", "https://example.com/a1"]]
  ]);
  assert.deepEqual([...app.state.openDomains], []);
});

test("app gives a group's two remaining items back to the list on expiry, and forms it again closed", async () => {
  const now = Date.now();
  const { app, documentObject } = createHarness({
    innerWidth: 1280,
    historyEntries: [
      titledEntry("https://example.com/a1", 1, "A1"),
      titledEntry("https://example.com/a2", 2, "A2"),
      titledEntry("https://example.com/a3", 3, "A3")
    ]
  });
  const list = documentObject.querySelector("#history-list");

  await app.init();
  const group = list.children[0];
  const [item1, item2] = groupParts(group).inner.children;
  await toggleGroup(group, true);

  app.state.historyEntries[2].timestamp = now - app.config.historyTtlMs;
  assert.equal(await app.syncing.apply([], undefined), true);

  assert.deepEqual(list.children, [item1, item2]);
  assert.deepEqual(
    item1.children[0].children.map((child) => [child.className, child.textContent]),
    [["history-domain", "example.com"], ["history-title", "A1"], ["history-meta", "Saved 1 min ago"]]
  );
  assert.deepEqual([...app.state.openDomains], [], "a group that is gone is forgotten");

  assert.equal(await app.syncing.apply([titledEntry("https://example.com/a4", 4, "A4")], undefined), true);
  assert.deepEqual(describeList(list), [
    ["example.com", false, ["https://example.com/a1", "https://example.com/a2", "https://example.com/a4"]]
  ]);
  assert.notEqual(list.children[0], group, "a group that formed again is a new element");
});

test("app shares only the URL of an item inside a group, and leaves it a safe link without sharing", async () => {
  const historyEntries = [
    titledEntry("https://example.com/a1", 1, "A1"),
    titledEntry("https://example.com/a2", 2, "A2"),
    titledEntry("https://example.com/a3", 3, "A3")
  ];
  const shareCalls = [];
  const sharing = createHarness({
    historyEntries,
    navigatorOverrides: {
      async share(data) {
        shareCalls.push(data);
      }
    }
  });
  const plain = createHarness({ historyEntries });

  for (const { app } of [sharing, plain]) {
    await app.init();
  }

  const shared = groupParts(sharing.documentObject.querySelector("#history-list").children[0]).inner.children[0].children[0];
  let prevented = false;
  await shared.dispatchEvent({ type: "click", preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.deepEqual(shareCalls, [{ url: "https://example.com/a3" }]);

  const link = groupParts(plain.documentObject.querySelector("#history-list").children[0]).inner.children[0].children[0];
  prevented = false;
  await link.dispatchEvent({ type: "click", preventDefault() { prevented = true; } });
  assert.equal(prevented, false);
  assert.equal(link.href, "https://example.com/a3");
  assert.equal(link.target, "_blank");
  assert.equal(link.rel, "noopener noreferrer");
});

test("app reverses the rows and the entries inside a group on mobile", async () => {
  const historyEntries = [
    titledEntry("https://a.example/1", 1, "A1"),
    { url: "https://plain.example/p", timestamp: Date.now() - 2 * 60_000 },
    titledEntry("https://a.example/2", 3, "A2"),
    titledEntry("https://solo.example/s", 4, "Solo"),
    titledEntry("https://a.example/3", 5, "A3")
  ];
  const mobile = createHarness({ historyEntries, innerWidth: 390 });
  const desktop = createHarness({ historyEntries, innerWidth: 1280 });
  await mobile.app.init();
  await desktop.app.init();

  assert.deepEqual(describeList(mobile.documentObject.querySelector("#history-list")), [
    "https://solo.example/s",
    "https://plain.example/p",
    ["a.example", false, ["https://a.example/3", "https://a.example/2", "https://a.example/1"]]
  ]);
  assert.deepEqual(describeList(desktop.documentObject.querySelector("#history-list")), [
    ["a.example", false, ["https://a.example/1", "https://a.example/2", "https://a.example/3"]],
    "https://plain.example/p",
    "https://solo.example/s"
  ]);
});

// A mobile list taller than its section, scrolled to scrollTop.
function scrollSection(documentObject, scrollTop) {
  return Object.assign(documentObject.querySelector(".history-section"), {
    scrollHeight: 1000,
    clientHeight: 400,
    scrollTop
  });
}

test("app leaves a scrolled-up list alone on a late title or a merge, and pins one at its bottom", async () => {
  const now = Date.now();
  const { app, documentObject } = createHarness({ historyEntries: [
    { url: "https://example.com/a", timestamp: now - 60_000 },
    { url: "https://example.com/b", timestamp: now - 120_000 }
  ] });

  await app.init();
  const section = scrollSection(documentObject, 100);

  await lateTitle(app, "https://example.com/a", "A");
  assert.equal(section.scrollTop, 100);
  await app.syncing.apply([{ url: "https://example.com/c", timestamp: now - 90_000 }], undefined);
  assert.equal(section.scrollTop, 100);

  section.scrollTop = 600;
  await lateTitle(app, "https://example.com/b", "B");
  assert.equal(section.scrollTop, 1000);

  section.scrollTop = 598;
  await app.syncing.apply([{ url: "https://example.com/d", timestamp: now - 30_000 }], undefined);
  assert.equal(section.scrollTop, 1000, "two pixels short of the bottom count as the bottom");
});

test("app pins the list after a clean and a layout change wherever it was", async () => {
  const { app, documentObject, windowObject } = createHarness({ historyEntries: [
    { url: "https://example.com/a", timestamp: Date.now() - 60_000 }
  ] });

  await app.init();
  const section = scrollSection(documentObject, 100);

  await pasteOnPage(documentObject, "https://example.com/new?utm_source=x");
  assert.equal(section.scrollTop, 1000);

  section.scrollTop = 100;
  windowObject.innerWidth = 1280;
  app.layout.apply();
  assert.equal(section.scrollTop, 0, "desktop pins to the top");

  section.scrollTop = 100;
  windowObject.innerWidth = 390;
  app.layout.apply();
  assert.equal(section.scrollTop, 1000);
});

test("app scrolls a group opened by hand on mobile into view, and not one opened by a clean or on desktop", async () => {
  const historyEntries = [
    titledEntry("https://example.com/a1", 1, "A1"),
    titledEntry("https://example.com/a2", 2, "A2"),
    titledEntry("https://example.com/a3", 3, "A3")
  ];
  const { app, documentObject } = createHarness({ historyEntries });

  await app.init();
  scrollSection(documentObject, 0);
  const group = documentObject.querySelector("#history-list").children[0];

  group.offsetHeight = 300;
  await toggleGroup(group, true);
  assert.deepEqual(group.scrolledIntoView, [{ block: "nearest" }]);

  await toggleGroup(group, false);
  group.offsetHeight = 500;
  await toggleGroup(group, true);
  assert.deepEqual(group.scrolledIntoView, [{ block: "nearest" }, { block: "start" }], "a group taller than the list shows its summary");

  // A clean opens the group, and the browser then reports the toggle.
  await toggleGroup(group, false);
  await pasteOnPage(documentObject, "https://example.com/a1");
  const { details } = groupParts(group);
  assert.equal(details.open, true);
  await details.dispatchEvent({ type: "toggle" });
  assert.equal(group.scrolledIntoView.length, 2);

  const desktop = createHarness({ historyEntries, innerWidth: 1280 });
  await desktop.app.init();
  const desktopGroup = desktop.documentObject.querySelector("#history-list").children[0];
  await toggleGroup(desktopGroup, true);
  assert.equal(desktopGroup.scrolledIntoView, undefined);
  assert.deepEqual([...desktop.app.state.openDomains], ["example.com"]);
});

test("app loads history entries with and without meta and re-validates every meta field", async () => {
  const now = Date.now();
  const plainEntry = { url: "https://example.com/plain", timestamp: now - 1000 };
  const titledEntry = {
    url: "https://example.com/titled",
    timestamp: now - 2000,
    meta: {
      title: "  A   titled\nlink\u0007 ",
      description: "d".repeat(1200),
      siteName: 42,
      canonical: "not a url",
      extra: "dropped"
    }
  };
  const badMetaEntry = { url: "https://example.com/bad-meta", timestamp: now - 3000, meta: "title" };
  const arrayMetaEntry = { url: "https://example.com/array-meta", timestamp: now - 4000, meta: ["t"] };
  const emptyMetaEntry = { url: "https://example.com/empty-meta", timestamp: now - 5000, meta: { title: "" } };
  const { app, historyWrites } = createHarness({
    historyEntries: [plainEntry, titledEntry, badMetaEntry, arrayMetaEntry, emptyMetaEntry]
  });

  await app.init();

  assert.deepEqual(app.state.historyEntries, [
    plainEntry,
    {
      url: "https://example.com/titled",
      timestamp: now - 2000,
      meta: {
        title: "A titled link",
        description: "d".repeat(1000)
      }
    },
    { url: "https://example.com/bad-meta", timestamp: now - 3000 },
    { url: "https://example.com/array-meta", timestamp: now - 4000 },
    { url: "https://example.com/empty-meta", timestamp: now - 5000 }
  ]);
  assert.deepEqual(historyWrites, []);
});

test("app de-duplication inherits meta and a new meta replaces it", async () => {
  const { app, historyWrites } = createHarness();
  const meta = { title: "First title", canonical: "https://example.com/canonical" };
  app.state.historyEntries = [
    { url: "https://example.com/other", timestamp: Date.now() - 2000 },
    { url: "https://example.com/path", timestamp: Date.now() - 1000, meta }
  ];

  await app.history.save("https://example.com/path");

  assert.deepEqual(
    app.state.historyEntries.map((entry) => entry.url),
    ["https://example.com/path", "https://example.com/other"]
  );
  assert.deepEqual(app.state.historyEntries[0].meta, meta);

  await app.history.save("https://example.com/path", { title: "Second title", siteName: "" });

  assert.deepEqual(app.state.historyEntries[0].meta, { title: "Second title" });
  assert.equal(app.state.historyEntries.length, 2);

  await app.history.save("https://example.com/fresh", { title: 42 });

  assert.equal("meta" in app.state.historyEntries[0], false);
  assert.equal(historyWrites.length, 3);
  assert.deepEqual(historyWrites[2], app.state.historyEntries);
});

test("app attaches a late meta to the matching history entry and drops the rest", async () => {
  const { app, historyWrites } = createHarness();
  app.state.historyEntries = [
    { url: "https://example.com/a", timestamp: Date.now() },
    { url: "https://example.com/b", timestamp: Date.now() - 1000, meta: { title: "Old b" } }
  ];

  assert.equal(await app.history.attachMeta("https://example.com/a", { title: "Title a", description: "" }), true);
  assert.deepEqual(app.state.historyEntries[0].meta, { title: "Title a" });

  assert.equal(await app.history.attachMeta("https://example.com/b", { siteName: "Site b" }), true);
  assert.deepEqual(app.state.historyEntries[1].meta, { siteName: "Site b" });

  assert.equal(await app.history.attachMeta("https://example.com/pruned", { title: "Nobody" }), false);
  assert.equal(await app.history.attachMeta("https://example.com/a", { title: 42 }), false);
  assert.equal(await app.history.attachMeta("https://example.com/a", null), false);
  assert.deepEqual(app.state.historyEntries[0].meta, { title: "Title a" });
  assert.equal(historyWrites.length, 2);
  assert.deepEqual(historyWrites[1], app.state.historyEntries);
});

test("app renders a title with only the domain above it and the URL alone without one", async () => {
  const titled = {
    url: "https://www.example.com/titled?id=42",
    timestamp: Date.now(),
    meta: { title: "A titled link", description: "ignored on screen" }
  };
  const plain = { url: "https://example.com/plain", timestamp: Date.now() - 1000 };
  const { app, documentObject } = createHarness({
    historyEntries: [titled, plain],
    innerWidth: 1280
  });

  await app.init();

  const [titledItem, plainItem] = documentObject.querySelector("#history-list").children;
  const titledLink = titledItem.children[0];
  const plainLink = plainItem.children[0];

  assert.equal(titledItem.classes.has("has-title"), true);
  assert.equal(titledLink.href, titled.url);
  assert.equal(titledLink.attributes.get("aria-label"), "A titled link");
  assert.deepEqual(
    titledLink.children.map((child) => [child.className, child.textContent]),
    [
      ["history-domain", "example.com"],
      ["history-title", "A titled link"],
      ["history-meta", "Saved 1 min ago"]
    ]
  );

  assert.equal(plainItem.classes.has("has-title"), false);
  assert.equal(plainLink.attributes.has("aria-label"), false);
  assert.deepEqual(
    plainLink.children.map((child) => [child.className, child.textContent]),
    [
      ["history-url", plain.url],
      ["history-meta", "Saved 1 min ago"]
    ]
  );

  app.state.historyEntries[1].meta = { description: "no title" };
  app.ui.renderHistory();
  const relinked = documentObject.querySelector("#history-list").children[1].children[0];
  assert.deepEqual(
    relinked.children.map((child) => child.className),
    ["history-url", "history-meta"]
  );
});

test("app shares only the URL of a history entry that carries meta", async () => {
  const entry = {
    url: "https://example.com/shared-with-title",
    timestamp: Date.now(),
    meta: { title: "Shared title", description: "Shared description" }
  };
  const shareCalls = [];
  const canShareCalls = [];
  const { app, documentObject } = createHarness({
    historyEntries: [entry],
    navigatorOverrides: {
      canShare(data) {
        canShareCalls.push(data);
        return true;
      },

      async share(data) {
        shareCalls.push(data);
      }
    }
  });

  await app.init();
  const link = documentObject.querySelector("#history-list").children[0].children[0];
  await link.dispatchEvent({
    type: "click",
    preventDefault() {}
  });

  assert.deepEqual(app.sharing.buildShareData(app.state.historyEntries[0]), { url: entry.url });
  assert.deepEqual(canShareCalls, [{ url: entry.url }]);
  assert.deepEqual(shareCalls, [{ url: entry.url }]);
});

test("app refreshes the resolver manifest on start and writes it through", async () => {
  const endpoint = "https://resolver.example.net/?token=abc";
  const { app, fetchCalls, resolverWrites, errors } = createHarness({
    resolverSettings: { endpoint, manifest: { fetchedAt: 1, hosts: ["t.co"], features: ["meta"] } },
    fetch: async () =>
      jsonResponse(200, {
        service: "cleanmylink-resolver",
        version: 1,
        features: ["redirects", "meta"],
        hosts: ["t.co", "bit.ly"]
      })
  });

  await app.init();
  assert.equal(await app.state.manifestRefresh, true);

  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0][0], endpoint);
  assert.equal(fetchCalls[0][1].credentials, "omit");
  assert.equal(app.state.resolverSettings.endpoint, endpoint);
  assert.deepEqual(app.state.resolverSettings.manifest.hosts, ["t.co", "bit.ly"]);
  assert.ok(app.state.resolverSettings.manifest.fetchedAt > 1);
  assert.deepEqual(resolverWrites, [app.state.resolverSettings]);
  assert.equal(app.resolver.isConfigured(), true);
  assert.equal(app.resolver.isListedHost("https://bit.ly/3abc"), true);
  assert.deepEqual(errors, []);
});

test("app keeps the cached manifest when the refresh fails and shows nothing", async () => {
  const endpoint = "https://resolver.example.net/?token=abc";
  const cached = { endpoint, manifest: { fetchedAt: 1, hosts: ["t.co"], features: ["meta"] } };
  const { app, resolverWrites, errors, documentObject } = createHarness({
    resolverSettings: cached,
    fetch: async () => jsonResponse(401, { error: "bad-token", message: "token missing or wrong" })
  });

  await app.init();
  assert.equal(await app.state.manifestRefresh, false);

  assert.deepEqual(app.state.resolverSettings, cached);
  assert.deepEqual(resolverWrites, []);
  assert.deepEqual(errors, []);
  assert.equal(documentObject.querySelector("#status-message").textContent, app.config.defaultStatus);
  assert.equal(app.resolver.isListedHost("https://t.co/x"), true);

});

test("a slow startup manifest cannot restore a resolver replaced in another tab", async () => {
  const resolver = createResolverFetch();
  const original = { endpoint: "https://resolver.example.net/?token=old", manifest: listedManifest };
  const replacement = { endpoint: "https://new.example.net/", manifest: listedManifest };
  const { app, storage, resolverWrites } = createHarness({ resolverSettings: original, fetch: resolver.fetch });

  await app.init();
  assert.equal(resolver.calls[0].url, original.endpoint);
  await storage.writeResolverSettings(replacement);
  answerManifest(resolver.calls[0]);

  assert.equal(await app.state.manifestRefresh, false);
  assert.equal(await app.state.startSync, false);
  assert.deepEqual(resolverWrites, [replacement]);
  assert.deepEqual(app.state.resolverSettings, replacement);
});

test("app skips the manifest refresh without a resolver or while offline", async () => {
  const unset = createHarness();
  await unset.app.init();
  assert.equal(await unset.app.state.manifestRefresh, false);
  assert.deepEqual(unset.fetchCalls, []);
  assert.equal(unset.app.resolver.isConfigured(), false);

  const offline = createHarness({
    resolverSettings: {
      endpoint: "https://resolver.example.net/?token=abc",
      manifest: { fetchedAt: 1, hosts: ["t.co"], features: ["meta"] }
    },
    navigatorOverrides: { onLine: false }
  });
  await offline.app.init();
  assert.equal(await offline.app.state.manifestRefresh, false);
  assert.deepEqual(offline.fetchCalls, []);
  assert.deepEqual(offline.app.state.resolverSettings.manifest.hosts, ["t.co"]);
});

test("app falls back to an unset resolver when its settings cannot be read", async () => {
  const { app, errors, fetchCalls } = createHarness({
    storageOverrides: {
      async readResolverSettings() {
        throw new Error("storage unavailable");
      }
    }
  });

  await app.init();
  await app.state.manifestRefresh;

  assert.deepEqual(app.state.resolverSettings, { endpoint: null, manifest: null });
  assert.deepEqual(fetchCalls, []);
  assert.equal(errors.length, 1);
});

// Resolver flow doubles. The fetch answers nothing until the test resolves a
// call, and rejects it when its signal is aborted, like a browser fetch.
function flush(times = 3) {
  return (async () => {
    for (let index = 0; index < times; index += 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  })();
}

function createResolverFetch() {
  const calls = [];

  return {
    calls,
    fetch(input, init = {}) {
      return new Promise((resolve, reject) => {
        const call = {
          url: String(input),
          target: new URL(String(input)).searchParams.get("url"),
          init,
          answer(status, body) {
            resolve(jsonResponse(status, body));
          },
          fail() {
            reject(new TypeError("Failed to fetch"));
          }
        };
        init.signal?.addEventListener("abort", () => {
          reject(new DOMException("aborted", "AbortError"));
        });
        calls.push(call);
      });
    }
  };
}

class FakeClipboardItem {
  constructor(data) {
    this.data = data;
  }
}

// A clipboard with write() and ClipboardItem support. With supersede, a new
// write rejects the one still pending, as WebKit documents.
function createItemClipboard({ clipboardWrites, items, writeTextCalls = [], supersede = false, refuse = () => false } = {}) {
  let pending = null;

  function startWrite() {
    if (supersede && pending) {
      const supersededWrite = pending;
      pending = null;
      supersededWrite(new Error("A later write superseded this one."));
    }
  }

  return {
    async readText() {
      return "";
    },

    async writeText(value) {
      startWrite();
      writeTextCalls.push(value);
      if (refuse(value)) {
        const error = new Error("Write permission denied.");
        error.name = "NotAllowedError";
        throw error;
      }

      clipboardWrites.push(value);
    },

    write(list) {
      startWrite();
      items.push(list[0]);

      return new Promise((resolve, reject) => {
        let done = false;
        pending = (error) => {
          done = true;
          reject(error);
        };
        Promise.resolve(list[0].data["text/plain"])
          .then((blob) => blob.text())
          .then((text) => {
            if (done) {
              return;
            }

            done = true;
            pending = null;

            if (refuse(text)) {
              const error = new Error("Write permission denied.");
              error.name = "NotAllowedError";
              reject(error);
              return;
            }

            clipboardWrites.push(text);
            resolve();
          });
      });
    }
  };
}

const listedManifest = { fetchedAt: 1, hosts: ["bit.ly", "t.co"], features: ["redirects", "meta"] };
const resolverEndpoint = "https://resolver.example.net/?token=abc";
const expandedAnswer = {
  version: 1,
  url: "https://www.example.com/article?utm_source=bitly&id=42",
  expanded: true,
  hops: [],
  meta: { title: "An article about links", siteName: "Example" }
};

// With clipboard "item" the navigator has write() and the window has
// ClipboardItem and Blob; with "text" only writeText exists, as in the
// default harness, so the two-write fallback runs.
function createResolverHarness({ clipboard = "item", reducedMotion = false, historyEntries = [], navigatorOverrides = {} } = {}) {
  const resolver = createResolverFetch();
  const clipboardWrites = [];
  const items = [];
  const writeTextCalls = [];
  const harness = createHarness({
    reducedMotion,
    historyEntries,
    resolverSettings: { endpoint: resolverEndpoint, manifest: listedManifest },
    fetch: resolver.fetch,
    navigatorOverrides: {
      ...(clipboard === "item"
        ? { clipboard: createItemClipboard({ clipboardWrites, items, writeTextCalls, supersede: true }) }
        : {}),
      ...navigatorOverrides
    },
    windowOverrides: clipboard === "item" ? { ClipboardItem: FakeClipboardItem, Blob } : {}
  });

  return {
    ...harness,
    resolver,
    clipboardWrites: clipboard === "item" ? clipboardWrites : harness.clipboardWrites,
    items,
    writeTextCalls
  };
}

// A document paste whose clean result the test can await.
function pasteForResult(app, text) {
  return app.input.handleDocumentPaste(
    createPasteEvent({ "text/plain": text }, { target: new FakeElement("BUTTON") })
  );
}

// The manifest refresh on start is the first fetch call; the tests answer it
// with the same manifest so it never interferes.
async function initWithManifest(harness) {
  await harness.app.init();
  harness.resolver.calls[0].answer(200, {
    service: "cleanmylink-resolver",
    version: 1,
    hosts: listedManifest.hosts,
    features: listedManifest.features
  });
  await harness.app.state.manifestRefresh;
  harness.resolver.calls.length = 0;
}

test("app waits for a listed short link, writes once with a promise-valued item, and diffs the pasted text to the expanded URL", async () => {
  const harness = createResolverHarness();
  const { app, documentObject, resolver, clipboardWrites, items, writeTextCalls, clock, errors } = harness;
  const status = documentObject.querySelector("#status-message");
  const output = documentObject.querySelector("#clean-output");
  const stage = documentObject.querySelector(".clean-stage");
  const pasted = "https://l.facebook.com/l.php?u=https%3A%2F%2Fbit.ly%2F3abc%3Futm_source%3Dfb&h=AT0x";

  await initWithManifest(harness);
  const pasting = pasteForResult(app, pasted);
  await flush();

  // The resolver sees the offline-cleaned URL, never the pasted wrapper.
  assert.equal(resolver.calls.length, 1);
  assert.equal(resolver.calls[0].target, "https://bit.ly/3abc");
  assert.equal(resolver.calls[0].init.credentials, "omit");
  assert.equal(app.state.pendingResolves.size, 1);
  assert.equal(status.textContent, "Expanding short link...");
  assert.equal(items.length, 1);
  assert.equal(typeof items[0].data["text/plain"].then, "function");
  assert.deepEqual(clipboardWrites, []);
  assert.deepEqual(writeTextCalls, []);
  assert.equal(stage.dataset.state, "cleaning");
  assert.equal(app.state.stageResult.pending, true);
  assert.deepEqual(output.children.map((token) => [token.className, token.textContent]), [["tok tok-same", pasted]]);
  assert.equal(clock.pending, 1);

  resolver.calls[0].answer(200, expandedAnswer);
  const result = await pasting;

  assert.equal(result.output, "https://www.example.com/article?id=42");
  assert.equal(result.expanded, true);
  assert.equal(result.written, true);
  assert.deepEqual(clipboardWrites, ["https://www.example.com/article?id=42"]);
  assert.deepEqual(writeTextCalls, []);
  assert.equal(items.length, 1);
  assert.equal(status.textContent, "All clear!");
  assert.equal(app.state.pendingResolves.size, 0);
  assert.equal(app.state.lastResult.output, "https://www.example.com/article?id=42");

  // One diff, from the pasted text to the outcome, with the reveal timer armed.
  assert.equal(stage.dataset.state, "cleaning");
  const segmentText = (kinds) =>
    output.children.filter((token) => kinds.includes(token.className)).map((token) => token.textContent).join("");
  assert.equal(segmentText(["tok tok-same", "tok tok-removed"]), pasted);
  assert.equal(segmentText(["tok tok-same", "tok tok-added"]), "https://www.example.com/article?id=42");
  assert.equal(clock.pending, 1);

  assert.deepEqual(app.state.historyEntries.map((entry) => entry.url), ["https://www.example.com/article?id=42"]);
  assert.deepEqual(app.state.historyEntries[0].meta, { title: "An article about links", siteName: "Example" });
  assert.equal(documentObject.querySelector("#history-list").children[0].children[0].children[1].textContent, "An article about links");

  await clock.advance(app.config.revealHoldMs + app.config.animationTimeoutMs);
  assert.equal(stage.dataset.state, "done");
  assert.equal(outputText(output), "https://www.example.com/article?id=42");
  await clock.advance(app.config.resultHoldMs);
  assert.equal(stage.dataset.state, "idle");
  assert.equal(clock.pending, 0);
  assert.deepEqual(errors, []);
});

test("app falls back to the offline result after the decision window and attaches the late meta to that entry", async () => {
  const harness = createResolverHarness();
  const { app, documentObject, resolver, clipboardWrites, clock, errors } = harness;
  const status = documentObject.querySelector("#status-message");
  const output = documentObject.querySelector("#clean-output");
  const list = documentObject.querySelector("#history-list");

  await initWithManifest(harness);
  const pasting = pasteForResult(app, "https://bit.ly/3abc?utm_source=x");
  await flush();
  assert.equal(status.textContent, "Expanding short link...");

  await clock.advance(app.config.resolveDecisionMs - 1);
  assert.deepEqual(clipboardWrites, []);
  await clock.advance(1);
  const result = await pasting;

  assert.equal(result.output, "https://bit.ly/3abc");
  assert.equal(result.expanded, false);
  assert.deepEqual(clipboardWrites, ["https://bit.ly/3abc"]);
  assert.equal(status.textContent, "All clear!");
  assert.equal(outputText(output), "https://bit.ly/3abc?utm_source=x");
  assert.equal(output.children.some((token) => token.className === "tok tok-removed"), true);
  assert.deepEqual(app.state.historyEntries.map((entry) => entry.url), ["https://bit.ly/3abc"]);
  assert.equal("meta" in app.state.historyEntries[0], false);
  // The request is not aborted at the decision: it runs on for the meta.
  assert.equal(resolver.calls[0].init.signal.aborted, false);
  assert.equal(app.state.pendingResolves.size, 1);

  resolver.calls[0].answer(200, expandedAnswer);
  await flush();

  assert.deepEqual(clipboardWrites, ["https://bit.ly/3abc"]);
  assert.deepEqual(app.state.historyEntries.map((entry) => entry.url), ["https://bit.ly/3abc"]);
  assert.deepEqual(app.state.historyEntries[0].meta, { title: "An article about links", siteName: "Example" });
  assert.equal(list.children[0].classes.has("has-title"), true);
  assert.equal(list.children[0].classes.has("is-new"), false);
  assert.equal(app.state.pendingResolves.size, 0);
  assert.deepEqual(errors, []);

  await clock.advance(app.config.revealHoldMs + app.config.animationTimeoutMs + app.config.resultHoldMs);
  assert.equal(clock.pending, 0);
});

test("app resolves to the offline result at once on a null answer and clears the decision timer", async () => {
  const harness = createResolverHarness();
  const { app, documentObject, resolver, clipboardWrites, clock, errors } = harness;
  const status = documentObject.querySelector("#status-message");

  await initWithManifest(harness);

  const pasting = pasteForResult(app, "https://t.co/AbC123");
  await flush();
  assert.equal(status.textContent, "Expanding short link...");
  resolver.calls[0].answer(502, { error: "upstream", message: "target answered 503" });
  const result = await pasting;

  assert.equal(result.output, "https://t.co/AbC123");
  assert.equal(result.changed, false);
  assert.deepEqual(clipboardWrites, ["https://t.co/AbC123"]);
  assert.equal(status.textContent, "All clear!");
  assert.equal(status.classes.has("is-pulsing"), true);
  assert.equal(app.state.stage, "done");
  assert.equal(clock.pending, 1);
  assert.equal("meta" in app.state.historyEntries[0], false);

  await clock.advance(app.config.resultHoldMs);
  assert.equal(clock.pending, 0);

  // An answer that is listed but not expanded keeps the offline result and its meta.
  const second = pasteForResult(app, "https://bit.ly/3abc");
  await flush();
  resolver.calls[1].answer(200, { version: 1, url: "https://bit.ly/3abc", expanded: false, meta: { title: "Verify you are human" } });
  await second;
  assert.deepEqual(clipboardWrites, ["https://t.co/AbC123", "https://bit.ly/3abc"]);
  assert.deepEqual(app.state.historyEntries[0], {
    ...app.state.historyEntries[0],
    url: "https://bit.ly/3abc",
    meta: { title: "Verify you are human" }
  });
  assert.deepEqual(errors, []);
});

test("app writes twice without ClipboardItem and shows Copy with the expanded result when the second write is refused", async () => {
  const harness = createResolverHarness({ clipboard: "text" });
  const { app, documentObject, resolver, clipboardWrites, clock, errors } = harness;
  const status = documentObject.querySelector("#status-message");

  await initWithManifest(harness);
  const pasting = pasteForResult(app, "https://bit.ly/3abc");
  await flush();

  assert.deepEqual(clipboardWrites, ["https://bit.ly/3abc"]);
  assert.equal(status.textContent, "Expanding short link...");
  resolver.calls[0].answer(200, expandedAnswer);
  const result = await pasting;

  assert.deepEqual(clipboardWrites, ["https://bit.ly/3abc", "https://www.example.com/article?id=42"]);
  assert.equal(result.written, true);
  assert.equal(status.textContent, "All clear!");
  assert.equal(app.state.historyEntries[0].url, "https://www.example.com/article?id=42");
  assert.deepEqual(app.state.historyEntries[0].meta, { title: "An article about links", siteName: "Example" });
  await clock.advance(app.config.revealHoldMs + app.config.animationTimeoutMs + app.config.resultHoldMs);

  // A constructor that rejects a promise value falls back to the two writes too.
  harness.windowObject.ClipboardItem = class {
    constructor(data) {
      if (typeof data["text/plain"]?.then === "function") {
        throw new TypeError("Promise values are not supported.");
      }
    }
  };
  harness.windowObject.Blob = Blob;
  harness.navigatorObject.clipboard.write = async () => {
    throw new Error("write must not be reached");
  };
  const second = pasteForResult(app, "https://t.co/AbC123");
  await flush();
  assert.deepEqual(clipboardWrites.slice(2), ["https://t.co/AbC123"]);
  resolver.calls[1].answer(200, { version: 1, url: "https://t.co/AbC123", expanded: false });
  await second;
  assert.deepEqual(clipboardWrites.slice(2), ["https://t.co/AbC123"]);
  await clock.advance(app.config.resultHoldMs);
  assert.deepEqual(errors, []);

  // A refused second write shows Copy with the expanded result.
  const refusedWrites = [];
  let writes = 0;
  harness.navigatorObject.clipboard = {
    async readText() {
      return "";
    },
    async writeText(value) {
      writes += 1;
      if (writes === 2) {
        const error = new Error("Write permission denied.");
        error.name = "NotAllowedError";
        throw error;
      }

      refusedWrites.push(value);
    }
  };
  delete harness.windowObject.ClipboardItem;
  const third = pasteForResult(app, "https://bit.ly/3abc");
  await flush();
  resolver.calls[2].answer(200, expandedAnswer);
  const thirdResult = await third;

  assert.equal(thirdResult.written, false);
  assert.deepEqual(refusedWrites, ["https://bit.ly/3abc"]);
  assert.equal(status.textContent, "All clear!");
  await clock.advance(app.config.revealHoldMs + app.config.animationTimeoutMs);
  assert.equal(app.state.buttonMode, "copy");
  assert.equal(outputText(documentObject.querySelector("#clean-output")), "https://www.example.com/article?id=42");
  assert.equal(app.state.lastResult.output, "https://www.example.com/article?id=42");
  assert.deepEqual(errors, []);
});

test("app writes an unlisted host at once, sends the offline URL, and attaches the late meta in place", async () => {
  const older = { url: "https://example.com/older", timestamp: Date.now() - 60_000 };
  const harness = createResolverHarness({ historyEntries: [older], clipboard: "text" });
  const { app, documentObject, resolver, clipboardWrites, clock, errors } = harness;
  const status = documentObject.querySelector("#status-message");
  const list = documentObject.querySelector("#history-list");

  await initWithManifest(harness);
  const statuses = [];
  const originalSetStatusText = app.ui.setStatusText;
  app.ui.setStatusText = (text) => {
    statuses.push(text);
    originalSetStatusText(text);
  };

  await pasteOnPage(documentObject, "https://www.example.com/article?utm_source=x");

  assert.deepEqual(clipboardWrites, ["https://www.example.com/article"]);
  assert.deepEqual(statuses, ["All clear!"]);
  assert.equal(resolver.calls.length, 1);
  assert.equal(resolver.calls[0].target, "https://www.example.com/article");
  assert.equal(app.state.pendingResolves.size, 1);
  assert.deepEqual(app.state.historyEntries.map((entry) => entry.url), ["https://www.example.com/article", older.url]);
  assert.equal("meta" in app.state.historyEntries[0], false);
  // Mobile order: older above, newest nearest the panel.
  assert.deepEqual(list.children.map((item) => item.className), ["history-item", "history-item is-new"]);
  const cleanedItem = list.children[1];

  resolver.calls[0].answer(200, {
    version: 1,
    url: "https://www.example.com/article",
    expanded: false,
    meta: { title: "An article about links", description: "How short links hide where they go." }
  });
  await flush();

  assert.deepEqual(statuses, ["All clear!"]);
  assert.deepEqual(clipboardWrites, ["https://www.example.com/article"]);
  assert.deepEqual(app.state.historyEntries.map((entry) => entry.url), ["https://www.example.com/article", older.url]);
  assert.deepEqual(app.state.historyEntries[0].meta, {
    title: "An article about links",
    description: "How short links hide where they go."
  });
  // The late title leaves the arrival running on the same item.
  assert.deepEqual(list.children.map((item) => item.className), ["history-item", "history-item is-new"]);
  assert.equal(list.children[1], cleanedItem);
  assert.deepEqual(list.children.map((item) => item.classes.has("has-title")), [false, true]);
  assert.equal(list.children[1].children[0].children[1].textContent, "An article about links");
  assert.equal(app.state.pendingResolves.size, 0);
  assert.equal(harness.historyWrites.length, 2);
  await clock.advance(app.config.revealHoldMs + app.config.animationTimeoutMs + app.config.resultHoldMs);
  assert.deepEqual(errors, []);
});

test("app attaches a title that arrives while the clean's history entry is being written", async () => {
  const harness = createResolverHarness({ clipboard: "text" });
  const { app, documentObject, resolver, storage, errors } = harness;
  const list = documentObject.querySelector("#history-list");

  await initWithManifest(harness);
  // The answer lands during the write of the entry saved without it.
  const writeHistoryEntries = storage.writeHistoryEntries;
  let answered = false;
  storage.writeHistoryEntries = async (entries) => {
    if (!answered) {
      answered = true;
      resolver.calls[0].answer(200, {
        version: 1,
        url: "https://www.example.com/article",
        expanded: false,
        meta: { title: "An article about links" }
      });
      await flush();
    }
    return writeHistoryEntries(entries);
  };

  await pasteOnPage(documentObject, "https://www.example.com/article?utm_source=x");
  await flush();

  assert.equal(answered, true);
  assert.deepEqual(app.state.historyEntries[0].meta, { title: "An article about links" });
  assert.deepEqual(harness.historyWrites.at(-1)[0].meta, { title: "An article about links" });
  assert.equal(list.children[0].children[0].children[1].textContent, "An article about links");
  assert.deepEqual(errors, []);
});

test("app drops a background answer for a pruned entry and aborts the pending resolve on a re-clean or page hide", async () => {
  const harness = createResolverHarness({ clipboard: "text" });
  const { app, documentObject, windowObject, resolver, clock, errors } = harness;

  await initWithManifest(harness);
  await pasteOnPage(documentObject, "https://www.example.com/gone?fbclid=1");
  const writesBefore = harness.historyWrites.length;
  app.state.historyEntries = [];
  app.ui.renderHistory();
  resolver.calls[0].answer(200, { version: 1, url: "https://www.example.com/gone", expanded: false, meta: { title: "Nobody" } });
  await flush();

  assert.deepEqual(app.state.historyEntries, []);
  assert.equal(harness.historyWrites.length, writesBefore);
  assert.equal(documentObject.querySelector("#history-list").children.length, 0);

  await pasteOnPage(documentObject, "https://www.example.com/again");
  assert.equal(resolver.calls[1].init.signal.aborted, false);
  await pasteOnPage(documentObject, "https://www.example.com/again?utm_source=x");
  assert.equal(resolver.calls[1].init.signal.aborted, true);
  assert.equal(resolver.calls[2].init.signal.aborted, false);
  assert.equal(app.state.pendingResolves.size, 1);
  await flush();
  assert.equal(app.state.pendingResolves.size, 1);

  resolver.calls[2].answer(200, { version: 1, url: "https://www.example.com/again", expanded: false, meta: { title: "Again" } });
  await flush();
  assert.deepEqual(app.state.historyEntries[0].meta, { title: "Again" });

  await pasteOnPage(documentObject, "https://www.example.com/other");
  assert.equal(app.state.pendingResolves.size, 1);
  await windowObject.dispatchEvent({ type: "pagehide" });
  assert.equal(app.state.pendingResolves.size, 0);
  assert.equal(resolver.calls[3].init.signal.aborted, true);
  await flush();
  assert.equal("meta" in app.state.historyEntries[0], false);

  await clock.advance(app.config.revealHoldMs + app.config.animationTimeoutMs + app.config.resultHoldMs);
  assert.deepEqual(errors, []);
});

test("app skips the resolver without an endpoint and while offline", async () => {
  const unset = createHarness({ clipboardText: "https://bit.ly/3abc?utm_source=x" });
  await unset.app.init();
  const statuses = [];
  const originalSetStatusText = unset.app.ui.setStatusText;
  unset.app.ui.setStatusText = (text) => {
    statuses.push(text);
    originalSetStatusText(text);
  };
  await unset.app.clipboard.cleanLatest();

  assert.deepEqual(unset.fetchCalls, []);
  assert.deepEqual(unset.clipboardWrites, ["https://bit.ly/3abc"]);
  assert.deepEqual(statuses, ["All clear!"]);
  assert.equal(unset.app.state.pendingResolves.size, 0);
  assert.equal(unset.app.state.historyEntries[0].url, "https://bit.ly/3abc");

  const offline = createResolverHarness({ navigatorOverrides: { onLine: false } });
  await offline.app.init();
  assert.deepEqual(offline.resolver.calls, []);
  const offlineStatuses = [];
  const offlineSetStatusText = offline.app.ui.setStatusText;
  offline.app.ui.setStatusText = (text) => {
    offlineStatuses.push(text);
    offlineSetStatusText(text);
  };
  await pasteOnPage(offline.documentObject, "https://bit.ly/3abc?utm_source=x");

  assert.deepEqual(offline.resolver.calls, []);
  assert.deepEqual(offline.items, []);
  assert.deepEqual(offline.clipboardWrites, ["https://bit.ly/3abc"]);
  assert.deepEqual(offlineStatuses, ["All clear!"]);
  assert.equal(offline.app.state.pendingResolves.size, 0);
  assert.deepEqual(offline.errors, []);
});

test("app lets a newer clean supersede a pending awaited write silently", async () => {
  const harness = createResolverHarness();
  const { app, documentObject, resolver, clipboardWrites, clock, errors } = harness;
  const status = documentObject.querySelector("#status-message");
  const output = documentObject.querySelector("#clean-output");

  await initWithManifest(harness);
  const first = pasteForResult(app, "https://bit.ly/3abc");
  await flush();
  assert.equal(status.textContent, "Expanding short link...");

  // The second paste starts a new write, which rejects the pending one.
  await pasteOnPage(documentObject, "https://example.com/?utm_source=x");
  assert.deepEqual(clipboardWrites, ["https://example.com/"]);
  assert.equal(status.textContent, "All clear!");
  assert.equal(outputText(output), "https://example.com/?utm_source=x");

  await clock.advance(app.config.resolveDecisionMs);
  const firstResult = await first;

  // The first clean changed nothing on screen: the second one's display ran
  // its course and the stage is back in idle.
  assert.equal(firstResult.written, false);
  assert.equal(status.textContent, "All clear!");
  assert.equal(app.state.buttonMode, "paste");
  assert.equal(app.state.stage, "idle");
  assert.equal(output.hidden, true);
  assert.deepEqual(clipboardWrites, ["https://example.com/"]);
  assert.deepEqual(
    app.state.historyEntries.map((entry) => entry.url),
    ["https://bit.ly/3abc", "https://example.com/"]
  );
  assert.deepEqual(errors, []);

  resolver.calls[0].answer(200, expandedAnswer);
  resolver.calls[1].answer(200, { version: 1, url: "https://example.com/", expanded: false, meta: { title: "Example" } });
  await flush();
  assert.deepEqual(app.state.historyEntries.map((entry) => entry.meta?.title), ["An article about links", "Example"]);
  await clock.advance(app.config.revealHoldMs + app.config.animationTimeoutMs + app.config.resultHoldMs);
  assert.equal(clock.pending, 0);
});

test("app shows the expanding status under reduced motion and finishes at once when the outcome lands", async () => {
  const harness = createResolverHarness({ reducedMotion: true });
  const { app, documentObject, resolver, clipboardWrites, clock, errors } = harness;
  const status = documentObject.querySelector("#status-message");
  const output = documentObject.querySelector("#clean-output");

  await initWithManifest(harness);
  const pasting = pasteForResult(app, "https://bit.ly/3abc");
  await flush();

  assert.equal(status.textContent, "Expanding short link...");
  assert.equal(output.hidden, true);
  assert.equal(app.state.stage, "idle");

  resolver.calls[0].answer(200, expandedAnswer);
  await pasting;

  assert.deepEqual(clipboardWrites, ["https://www.example.com/article?id=42"]);
  assert.equal(status.textContent, "All clear!");
  assert.equal(output.hidden, true);
  assert.equal(app.state.stage, "idle");
  assert.equal(app.state.buttonMode, "paste");
  assert.equal(clock.pending, 0);
  assert.deepEqual(errors, []);
});

// History sync doubles. The manifest lists the history feature, as a
// personal address's does; the fetch double is the resolver flow's, answered
// by hand.
const syncManifest = { fetchedAt: 1, hosts: ["bit.ly", "t.co"], features: ["redirects", "meta", "history"] };

function createSyncHarness({ features = syncManifest.features, ...options } = {}) {
  const resolver = createResolverFetch();
  const harness = createHarness({
    resolverSettings: { endpoint: resolverEndpoint, manifest: { ...syncManifest, features } },
    fetch: resolver.fetch,
    ...options
  });

  return { ...harness, resolver };
}

function isHistoryCall(call) {
  return new URL(call.url).searchParams.has("history");
}

function historyCalls(resolver) {
  return resolver.calls.filter(isHistoryCall);
}

function sentEntries(call) {
  return JSON.parse(call.init.body).entries;
}

function answerManifest(call, features = syncManifest.features) {
  call.answer(200, {
    service: "cleanmylink-resolver",
    version: 1,
    hosts: syncManifest.hosts,
    features
  });
}

// Starts the app, answers the manifest refresh, and answers the sync that
// follows it: with the given list, or by default with what was sent, as a
// resolver whose saved list already equals the device's. The calls are then
// cleared, so a test counts only its own.
async function initWithSync(harness, answer) {
  await harness.app.init();
  answerManifest(harness.resolver.calls[0]);
  await harness.app.state.manifestRefresh;
  await flush();
  const [first] = historyCalls(harness.resolver);
  first.answer(200, { version: 1, entries: answer ?? sentEntries(first) });
  await harness.app.state.startSync;
  harness.resolver.calls.length = 0;
  return first;
}

function trackStatuses(app) {
  const statuses = [];
  const original = app.ui.setStatusText;
  app.ui.setStatusText = (text) => {
    statuses.push(text);
    original(text);
  };
  return statuses;
}

test("app syncs history scoped to the current address after refreshing the manifest", async () => {
  const now = Date.now();
  const resolverId = await resolverHistoryId(resolverEndpoint);
  const otherId = await resolverHistoryId(resolverEndpoint.replace("token=abc", "token=other"));
  // Titled entries on distinct domains, so the list shows no group.
  const local = { url: "https://local.example.com/local", timestamp: now - 60_000, meta: { title: "Local" } };
  const both = { url: "https://example.com/both", timestamp: now - 120_000 };
  const fragment = { url: "https://example.com/docs#install", timestamp: now - 180_000, resolverId };
  const credentials = { url: "https://user:pass@example.com/private", timestamp: now - 240_000, resolverId };
  const legacy = { url: "https://example.com/legacy", timestamp: now - 300_000 };
  const other = { url: "https://example.com/other", timestamp: now - 360_000, resolverId: otherId };
  const remote = { url: "https://remote.example.com/remote", timestamp: now - 90_000, meta: { title: "From the phone" } };
  const harness = createSyncHarness({ historyEntries: [
    { ...local, resolverId }, { ...both, resolverId }, fragment, credentials, legacy, other
  ] });
  const { app, documentObject, resolver, historyWrites, errors } = harness;
  const list = documentObject.querySelector("#history-list");
  const statuses = trackStatuses(app);

  await app.init();
  assert.equal(resolver.calls.length, 1, "only the manifest refresh until it settles");
  assert.equal(isHistoryCall(resolver.calls[0]), false);
  assert.equal(list.children.length, 6);

  answerManifest(resolver.calls[0]);
  await app.state.manifestRefresh;
  await flush();

  assert.equal(resolver.calls.length, 2);
  const call = resolver.calls[1];
  const requested = new URL(call.url);
  assert.deepEqual([...requested.searchParams.entries()], [["token", "abc"], ["history", "1"]]);
  assert.equal(call.init.method, "POST");
  assert.equal(call.init.headers, undefined);
  assert.equal(call.init.credentials, "omit");
  assert.equal(call.init.keepalive, false);
  assert.deepEqual(JSON.parse(call.init.body), { version: 1, entries: [local, both] });
  assert.equal(app.syncing.push(legacy.url), null);
  assert.equal(app.syncing.push(other.url), null);

  const writesBefore = historyWrites.length;
  call.answer(200, { version: 1, entries: [
    { ...remote, resolverId: otherId },
    { ...both, meta: { title: "A late title" } }
  ] });
  assert.equal(await app.state.startSync, true);

  // Merged, not replaced: the entries the resolver does not have stay.
  assert.deepEqual(app.state.historyEntries, [
    { ...local, resolverId },
    { ...remote, resolverId },
    { ...both, resolverId, meta: { title: "A late title" } },
    fragment,
    credentials,
    legacy,
    other
  ]);
  assert.equal(historyWrites.length, writesBefore + 1);
  assert.deepEqual(historyWrites.at(-1), app.state.historyEntries);
  assert.equal(list.children.length, 7);
  assert.ok(list.children.every((item) => item.className === "history-item"), "nothing is marked new");
  assert.equal(list.classes.has("is-entering"), false);
  assert.deepEqual(statuses, []);
  assert.equal(app.state.syncRun, null);
  assert.deepEqual(errors, []);
});

test("switching resolver addresses keeps earlier history local without carrying its metadata over", async () => {
  const first = createSyncHarness();
  const earlier = {
    url: "https://example.com/article",
    timestamp: Date.now() - 60_000,
    meta: { title: "From the first resolver" }
  };
  await initWithSync(first, [earlier]);

  const secondEndpoint = resolverEndpoint.replace("token=abc", "token=other");
  const second = createSyncHarness({
    historyEntries: first.historyWrites.at(-1),
    resolverSettings: { endpoint: secondEndpoint, manifest: syncManifest }
  });
  const firstCall = await initWithSync(second, [{ url: earlier.url, timestamp: earlier.timestamp }]);
  assert.deepEqual(sentEntries(firstCall), []);
  assert.deepEqual(second.app.state.historyEntries, first.historyWrites.at(-1));

  await pasteOnPage(second.documentObject, earlier.url);
  const [resolve, push] = second.resolver.calls;
  const [saved] = second.app.state.historyEntries;
  assert.deepEqual(saved, {
    url: earlier.url,
    timestamp: saved.timestamp,
    resolverId: await resolverHistoryId(secondEndpoint)
  });
  assert.deepEqual(sentEntries(push), [{ url: earlier.url, timestamp: saved.timestamp }]);
  assert.equal(new URL(push.url).searchParams.get("token"), "other");

  resolve.answer(200, { url: earlier.url, expanded: false });
  push.answer(200, { version: 1, entries: sentEntries(push) });
  await flush();
  await second.clock.advance(2000);
  assert.deepEqual(second.errors, []);
});

test("app leaves the history alone when the answer changes nothing, and shows nothing when the sync fails", async () => {
  const now = Date.now();
  const resolverId = await resolverHistoryId(resolverEndpoint);
  const local = [
    { url: "https://example.com/a", timestamp: now - 60_000, meta: { title: "A" }, resolverId },
    { url: "https://example.com/b", timestamp: now - 120_000, resolverId }
  ];
  const harness = createSyncHarness({ historyEntries: local });
  const { app, documentObject, windowObject, resolver, historyWrites, errors } = harness;
  const list = documentObject.querySelector("#history-list");
  const statuses = trackStatuses(app);

  await initWithSync(harness);
  const rendered = list.children.slice();
  assert.deepEqual(historyWrites, []);
  assert.deepEqual(list.children, rendered);

  const outcomes = [
    (call) => call.answer(200, { version: 1, entries: [local[1]] }),
    (call) => call.answer(403, { error: "no-history", message: "this token may not use history" }),
    (call) => call.answer(429, { error: "rate-limited", message: "too many requests for this token" }),
    (call) => call.answer(502, { error: "upstream", message: "unexpected failure" }),
    (call) => call.answer(200, { version: 1 }),
    (call) => call.fail()
  ];

  for (const settle of outcomes) {
    await windowObject.dispatchEvent({ type: "focus" });
    const running = app.state.syncRun;
    settle(resolver.calls.at(-1));
    assert.equal(await running, false);
    assert.equal(app.state.syncRun, null);
  }

  assert.equal(resolver.calls.length, outcomes.length);
  assert.deepEqual(app.state.historyEntries, local);
  assert.deepEqual(historyWrites, []);
  assert.equal(list.children.length, 2);
  assert.deepEqual(list.children, rendered, "no re-render");
  assert.deepEqual(statuses, []);
  assert.deepEqual(errors, []);
});

test("app runs a full sync on focus, on becoming visible, and on coming back online, one at a time", async () => {
  const now = Date.now();
  const resolverId = await resolverHistoryId(resolverEndpoint);
  const harness = createSyncHarness({
    historyEntries: [{ url: "https://example.com/a", timestamp: now - 60_000, resolverId }]
  });
  const { app, documentObject, windowObject, resolver, errors } = harness;

  await initWithSync(harness);

  await windowObject.dispatchEvent({ type: "focus" });
  assert.equal(resolver.calls.length, 1);
  const running = app.state.syncRun;
  assert.ok(running);

  // The events that come together when the app returns to the front ask
  // again while the first is in flight. Nothing changed on the device
  // meanwhile, so they are the one request.
  documentObject.visibilityState = "visible";
  await documentObject.dispatchEvent({ type: "visibilitychange" });
  await windowObject.dispatchEvent({ type: "online" });
  assert.equal(resolver.calls.length, 1);
  assert.equal(app.state.syncRun, running);
  assert.equal(app.state.syncAgain, true);
  resolver.calls[0].answer(200, { version: 1, entries: sentEntries(resolver.calls[0]) });
  await running;
  assert.equal(resolver.calls.length, 1);
  assert.equal(app.state.syncRun, null);
  assert.equal(app.state.syncAgain, false);

  // The same again, with a link saved while the request is in flight: one
  // more runs after it, not two, and the link is in it.
  resolver.calls.length = 0;
  await windowObject.dispatchEvent({ type: "focus" });
  await documentObject.dispatchEvent({ type: "visibilitychange" });
  await windowObject.dispatchEvent({ type: "online" });
  assert.equal(resolver.calls.length, 1);
  assert.equal(app.state.syncAgain, true);
  const second = app.state.syncRun;

  const added = { url: "https://example.com/added", timestamp: now, resolverId };
  app.state.historyEntries = [added, ...app.state.historyEntries];
  resolver.calls[0].answer(200, { version: 1, entries: sentEntries(resolver.calls[0]) });
  await flush();
  assert.equal(resolver.calls.length, 2);
  assert.deepEqual(sentEntries(resolver.calls[1]).map((entry) => entry.url), [added.url, "https://example.com/a"]);
  resolver.calls[1].answer(200, { version: 1, entries: sentEntries(resolver.calls[1]) });
  await second;
  assert.equal(app.state.syncRun, null);
  assert.equal(app.state.syncAgain, false);
  assert.equal(resolver.calls.length, 2);

  // Each event on its own starts one, and going hidden starts none.
  for (const trigger of [
    () => windowObject.dispatchEvent({ type: "focus" }),
    () => documentObject.dispatchEvent({ type: "visibilitychange" }),
    () => windowObject.dispatchEvent({ type: "online" })
  ]) {
    const before = resolver.calls.length;
    await trigger();
    assert.equal(resolver.calls.length, before + 1);
    resolver.calls.at(-1).answer(200, { version: 1, entries: sentEntries(resolver.calls.at(-1)) });
    await app.state.syncRun;
  }

  documentObject.visibilityState = "hidden";
  const before = resolver.calls.length;
  await documentObject.dispatchEvent({ type: "visibilitychange" });
  assert.equal(resolver.calls.length, before);
  assert.ok(resolver.calls.every(isHistoryCall));
  assert.deepEqual(errors, []);
});

test("other-tab resolver changes stop old requests and resume history with the saved address", async () => {
  let onMessage;
  const harness = createSyncHarness({
    windowOverrides: {
      BroadcastChannel: class {
        addEventListener(type, handler) {
          assert.equal(type, "message");
          onMessage = handler;
        }
      }
    }
  });
  const { app, documentObject, windowObject, storage, resolver, clock, errors } = harness;
  await initWithSync(harness);
  await pasteOnPage(documentObject, "https://example.com/first");
  const [resolve, push] = resolver.calls;

  await windowObject.dispatchEvent({ type: "focus" });
  const previous = resolver.calls.at(-1);
  const endpoint = "https://other-resolver.example/?token=new";
  await storage.writeResolverSettings({ endpoint, manifest: syncManifest });
  await onMessage();

  assert.equal(resolve.init.signal.aborted, true);
  assert.equal(previous.init.signal.aborted, true);
  assert.equal(push.init.signal.aborted, false, "an already-sent keepalive push is left alone");
  const next = resolver.calls.at(-1);
  assert.equal(next.url, `${endpoint}&history=1`);
  assert.deepEqual(sentEntries(next), []);

  const late = { url: "https://example.com/late", timestamp: Date.now() };
  push.answer(200, { version: 1, entries: [late] });
  next.answer(200, { version: 1, entries: [] });
  await app.state.syncRun;
  assert.deepEqual(app.state.historyEntries.map(({ url }) => url), ["https://example.com/first"]);

  await storage.writeResolverSettings({ endpoint: null, manifest: null });
  const total = resolver.calls.length;
  await windowObject.dispatchEvent({ type: "focus" });
  assert.equal(resolver.calls.length, total);
  assert.equal(app.resolver.isConfigured(), false);
  await clock.advance(2000);
  assert.deepEqual(errors, []);
});

test("app pushes the one entry a clean saved with keepalive, without the clean waiting, and again when its title arrives", async () => {
  const now = Date.now();
  const older = { url: "https://example.com/older", timestamp: now - 60_000 };
  const harness = createSyncHarness({ historyEntries: [older] });
  const { app, documentObject, resolver, clipboardWrites, historyWrites, clock, errors } = harness;
  const list = documentObject.querySelector("#history-list");

  await initWithSync(harness);
  const statuses = trackStatuses(app);

  await pasteOnPage(documentObject, "https://www.example.com/article?utm_source=x");

  // The clean is over before any answer: clipboard, status, history, render.
  assert.deepEqual(clipboardWrites, ["https://www.example.com/article"]);
  assert.deepEqual(statuses, ["All clear!"]);
  assert.deepEqual(list.children.map((item) => item.className), ["history-item", "history-item is-new"]);
  const cleanedItem = list.children[1];
  assert.equal(historyWrites.length, 1);

  assert.equal(resolver.calls.length, 2);
  const [resolve, push] = resolver.calls;
  assert.equal(resolve.target, "https://www.example.com/article");
  assert.equal(isHistoryCall(push), true);
  assert.equal(push.init.method, "POST");
  assert.equal(push.init.keepalive, true);
  const saved = app.state.historyEntries[0];
  assert.deepEqual(sentEntries(push), [{ url: "https://www.example.com/article", timestamp: saved.timestamp }]);
  assert.ok(push.init.body.length < 64 * 1024);

  // The answer brings a link from another device; it is merged in place.
  const remote = { url: "https://example.com/remote", timestamp: now - 30_000, meta: { title: "From the phone" } };
  push.answer(200, { version: 1, entries: [sentEntries(push)[0], remote] });
  await flush();
  assert.deepEqual(app.state.historyEntries.map((entry) => entry.url), [saved.url, remote.url, older.url]);
  // Mobile order, oldest first. The merge marks nothing new: the item it
  // brings is plain, and the cleaned item is the same one, still arriving.
  assert.deepEqual(list.children.map((item) => item.className), ["history-item", "history-item", "history-item is-new"]);
  assert.equal(list.children[2], cleanedItem);
  assert.deepEqual(list.children.map((item) => item.classes.has("has-title")), [false, true, false]);
  assert.equal(historyWrites.length, 2);

  // The title arrives late: it attaches, and the entry is pushed once more,
  // with the same timestamp, so the resolver takes the title it lacked.
  resolve.answer(200, {
    version: 1,
    url: "https://www.example.com/article",
    expanded: false,
    meta: { title: "An article about links" }
  });
  await flush();
  assert.equal(resolver.calls.length, 3);
  const titled = resolver.calls[2];
  assert.equal(titled.init.keepalive, true);
  assert.deepEqual(sentEntries(titled), [
    { url: saved.url, timestamp: saved.timestamp, meta: { title: "An article about links" } }
  ]);
  titled.answer(200, { version: 1, entries: [sentEntries(titled)[0], remote] });
  await flush();

  assert.equal(historyWrites.length, 3, "the title was written once and the last answer changed nothing");
  assert.deepEqual(statuses, ["All clear!"]);
  assert.deepEqual(clipboardWrites, ["https://www.example.com/article"]);
  await clock.advance(app.config.revealHoldMs + app.config.animationTimeoutMs + app.config.resultHoldMs);
  assert.deepEqual(errors, []);
});

test("app keeps the title when the answer to the first push arrives after it", async () => {
  const harness = createSyncHarness();
  const { app, documentObject, resolver, clock, errors } = harness;

  await initWithSync(harness);
  await pasteOnPage(documentObject, "https://www.example.com/article");
  const [resolve, push] = resolver.calls;
  const untitled = sentEntries(push)[0];

  resolve.answer(200, { version: 1, url: untitled.url, expanded: false, meta: { title: "Late" } });
  await flush();
  push.answer(200, { version: 1, entries: [untitled] });
  await flush();

  assert.deepEqual(app.state.historyEntries, [
    { ...untitled, resolverId: await resolverHistoryId(resolverEndpoint), meta: { title: "Late" } }
  ]);
  await clock.advance(app.config.revealHoldMs + app.config.animationTimeoutMs + app.config.resultHoldMs);
  assert.deepEqual(errors, []);
});

test("app keeps a link with a fragment or credentials off the resolver's history and plain text out of it", async () => {
  const harness = createSyncHarness({ features: ["meta", "history"] });
  const { app, documentObject, resolver, clock, errors } = harness;

  await initWithSync(harness);
  await pasteOnPage(documentObject, "https://example.com/docs?utm_source=x#install");
  await pasteOnPage(documentObject, "https://user:pass@example.com/private");
  await pasteOnPage(documentObject, "JUST SOME TEXT");

  assert.deepEqual(app.state.historyEntries.map((entry) => entry.url), [
    "https://user:pass@example.com/private",
    "https://example.com/docs#install"
  ]);
  assert.deepEqual(historyCalls(resolver), []);
  assert.equal(app.syncing.push("https://example.com/docs#install"), null);
  assert.equal(app.syncing.push("https://example.com/not-saved"), null);

  await harness.windowObject.dispatchEvent({ type: "focus" });
  assert.deepEqual(sentEntries(historyCalls(resolver)[0]), []);
  historyCalls(resolver)[0].answer(200, { version: 1, entries: [] });
  await app.state.syncRun;
  assert.equal(app.state.historyEntries.length, 2);
  await clock.advance(app.config.revealHoldMs + app.config.animationTimeoutMs + app.config.resultHoldMs);
  assert.deepEqual(errors, []);
});

test("app treats a sync answer as untrusted, prunes what expired, and keeps the newest 100", async () => {
  const now = Date.now();
  const local = Array.from({ length: 100 }, (_, index) => ({
    url: `https://example.com/local/${index}`,
    timestamp: now - (index + 1) * 60_000
  }));
  const harness = createSyncHarness({ historyEntries: local });
  const { app, errors } = harness;

  await initWithSync(harness, [
    { url: "https://example.com/remote", timestamp: now - 30_000, meta: { title: "  Remote\ntitle ", siteName: 42, extra: "x" }, device: "phone" },
    { url: "javascript:alert(1)", timestamp: now },
    { url: "ftp://example.com/file", timestamp: now },
    { url: "https://example.com/expired", timestamp: now - app.config.historyTtlMs - 1000 },
    { url: "https://example.com/no-timestamp" },
    "https://example.com/string",
    null
  ]);

  assert.equal(app.state.historyEntries.length, 100);
  assert.deepEqual(app.state.historyEntries[0], {
    url: "https://example.com/remote",
    timestamp: now - 30_000,
    resolverId: await resolverHistoryId(resolverEndpoint),
    meta: { title: "Remote title" }
  });
  assert.deepEqual(app.state.historyEntries.slice(1), local.slice(0, 99));
  assert.deepEqual(errors, []);
});

test("app does not sync without the history feature, offline, or without a resolver", async () => {
  const entry = { url: "https://example.com/a", timestamp: Date.now() - 60_000 };

  // A shared address: its manifest never lists the feature.
  const shared = createSyncHarness({ features: ["redirects", "meta"], historyEntries: [entry] });
  await shared.app.init();
  answerManifest(shared.resolver.calls[0], ["redirects", "meta"]);
  await shared.app.state.manifestRefresh;
  assert.equal(await shared.app.state.startSync, false);
  await shared.windowObject.dispatchEvent({ type: "focus" });
  await shared.windowObject.dispatchEvent({ type: "online" });
  await pasteOnPage(shared.documentObject, "https://www.example.com/article");
  assert.deepEqual(historyCalls(shared.resolver), []);
  assert.equal(shared.app.syncing.push("https://www.example.com/article"), null);

  // The stored manifest had the feature and the refreshed one lost it.
  const lost = createSyncHarness({ historyEntries: [entry] });
  await lost.app.init();
  answerManifest(lost.resolver.calls[0], ["redirects", "meta"]);
  assert.equal(await lost.app.state.startSync, false);
  assert.deepEqual(historyCalls(lost.resolver), []);

  // The stored manifest lacked it and the refreshed one has it.
  const gained = createSyncHarness({ features: ["meta"], historyEntries: [entry] });
  await gained.app.init();
  answerManifest(gained.resolver.calls[0]);
  await gained.app.state.manifestRefresh;
  await flush();
  assert.equal(historyCalls(gained.resolver).length, 1);
  assert.deepEqual(sentEntries(historyCalls(gained.resolver)[0]), []);
  historyCalls(gained.resolver)[0].answer(200, { version: 1, entries: [] });
  assert.equal(await gained.app.state.startSync, false);

  const offline = createSyncHarness({ historyEntries: [entry], navigatorOverrides: { onLine: false } });
  await offline.app.init();
  assert.equal(await offline.app.state.startSync, false);
  await offline.windowObject.dispatchEvent({ type: "focus" });
  await pasteOnPage(offline.documentObject, "https://www.example.com/article");
  assert.deepEqual(offline.resolver.calls, []);
  offline.navigatorObject.onLine = true;
  await offline.windowObject.dispatchEvent({ type: "online" });
  const [reconnect] = historyCalls(offline.resolver);
  assert.deepEqual(sentEntries(reconnect).map(({ url }) => url), ["https://www.example.com/article"]);
  reconnect.answer(200, { version: 1, entries: sentEntries(reconnect) });
  await offline.app.state.syncRun;

  const unset = createHarness({ historyEntries: [entry] });
  await unset.app.init();
  assert.equal(await unset.app.state.startSync, false);
  await unset.windowObject.dispatchEvent({ type: "focus" });
  assert.deepEqual(unset.fetchCalls, []);

  for (const harness of [shared, lost, gained, offline, unset]) {
    await harness.clock.advance(2000);
    assert.deepEqual(harness.errors, []);
  }
});

test("app aborts the full sync on page hide and leaves the keepalive push alone", async () => {
  const harness = createSyncHarness({
    historyEntries: [{ url: "https://example.com/a", timestamp: Date.now() - 60_000 }]
  });
  const { app, documentObject, windowObject, resolver, historyWrites, clock, errors } = harness;

  await initWithSync(harness);
  await pasteOnPage(documentObject, "https://www.example.com/article");
  const push = historyCalls(resolver)[0];
  const writes = historyWrites.length;

  await windowObject.dispatchEvent({ type: "focus" });
  await windowObject.dispatchEvent({ type: "online" });
  const full = historyCalls(resolver)[1];
  const running = app.state.syncRun;
  assert.equal(full.init.keepalive, false);
  assert.equal(app.state.syncAgain, true);

  await windowObject.dispatchEvent({ type: "pagehide" });
  assert.equal(full.init.signal.aborted, true);
  assert.equal(push.init.signal.aborted, false);
  assert.equal(await running, false);
  assert.equal(app.state.syncRun, null);
  assert.equal(app.state.syncAgain, false);
  assert.equal(historyCalls(resolver).length, 2, "the queued run does not start after the page is hidden");
  assert.equal(historyWrites.length, writes);

  // Restoring from the page cache reloads settings and resumes sync.
  await windowObject.dispatchEvent({ type: "pageshow", persisted: true });
  assert.equal(historyCalls(resolver).length, 3);
  historyCalls(resolver)[2].answer(200, { version: 1, entries: [] });
  await app.state.syncRun;
  await clock.advance(app.config.revealHoldMs + app.config.animationTimeoutMs + app.config.resultHoldMs);
  assert.deepEqual(errors, []);
});
