import test from "node:test";
import assert from "node:assert/strict";

import { createSettingsApp } from "../src/settings.js";
import {
  getDefaultDomainTransformSettings,
  getDefaultResolverSettings
} from "../src/settings-storage.js";
import { siteRules } from "../src/transforms.js";

function deferred() {
  let resolve;
  const promise = new Promise((settle) => {
    resolve = settle;
  });

  return { promise, resolve };
}

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" }
  });
}

const manifestBody = {
  service: "cleanmylink-resolver",
  version: 1,
  features: ["redirects", "meta"],
  hosts: ["t.co", "bit.ly"]
};

class FakeElement {
  constructor(tagName) {
    this.tagName = tagName;
    this.children = [];
    this.listeners = new Map();
    this.attributes = new Map();
    this.className = "";
    this.textContent = "";
  }

  append(...children) {
    this.children.push(...children);
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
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

  set innerHTML(value) {
    this._innerHTML = value;
    this.children = [];
  }

  get innerHTML() {
    return this._innerHTML || "";
  }
}

class FakeInput extends FakeElement {
  constructor() {
    super("input");
    this.checked = false;
    this.disabled = false;
    this.name = "";
    this.type = "";
    this.value = "";
  }
}

function createSettingsDocument() {
  const elements = {
    "#settings-form": new FakeElement("form"),
    "#settings-list": new FakeElement("ul"),
    ".settings-save-button": new FakeElement("button"),
    "#settings-save-label": new FakeElement("span"),
    "#settings-status": new FakeElement("p"),
    "#settings-resolver-endpoint": new FakeInput(),
    "#settings-resolver-status": new FakeElement("p")
  };
  const inputs = [];

  return {
    elements,
    inputs,

    querySelector(selector) {
      return elements[selector] || null;
    },

    createElement(tagName) {
      if (tagName === "input") {
        const input = new FakeInput();
        inputs.push(input);
        return input;
      }

      return new FakeElement(tagName);
    }
  };
}

function createHarness({
  savedSettings = getDefaultDomainTransformSettings(),
  writeError,
  savedResolver = getDefaultResolverSettings(),
  resolverWriteError,
  fetch = async () => jsonResponse(200, manifestBody),
  windowOverrides = {},
  now = () => 1760140800000
} = {}) {
  const documentObject = createSettingsDocument();
  const writes = [];
  const resolverWrites = [];
  const fetchCalls = [];
  const assignedUrls = [];
  const errors = [];

  const storage = {
    async readDomainTransformSettings() {
      return savedSettings;
    },

    async writeDomainTransformSettings(settings) {
      writes.push({ ...settings });
      if (writeError) {
        throw writeError;
      }
    },

    async readResolverSettings() {
      return savedResolver;
    },

    async writeResolverSettings(settings) {
      resolverWrites.push(structuredClone(settings));
      if (resolverWriteError) {
        throw resolverWriteError;
      }
    }
  };

  const windowObject = {
    HTMLInputElement: FakeInput,
    location: {
      assign(url) {
        assignedUrls.push(url);
      }
    },
    ...windowOverrides
  };

  const app = createSettingsApp({
    documentObject,
    windowObject,
    storage,
    consoleObject: {
      error(...args) {
        errors.push(args);
      }
    },
    fetchObject(...args) {
      fetchCalls.push(args);
      return fetch(...args);
    },
    now
  });

  return {
    app,
    documentObject,
    writes,
    resolverWrites,
    fetchCalls,
    assignedUrls,
    errors,
    resolverInput: documentObject.elements["#settings-resolver-endpoint"],
    resolverStatus: documentObject.elements["#settings-resolver-status"],
    saveLabel: documentObject.elements["#settings-save-label"],
    saveButton: documentObject.elements[".settings-save-button"],
    async typeEndpoint(value) {
      documentObject.elements["#settings-resolver-endpoint"].value = value;
      await documentObject.elements["#settings-resolver-endpoint"].dispatchEvent({ type: "input" });
    },
    submit() {
      return documentObject.elements["#settings-form"].dispatchEvent({
        type: "submit",
        preventDefault() {}
      });
    }
  };
}

test("settings app stages domain transform changes and writes only on submit", async () => {
  const savedSettings = {
    ...getDefaultDomainTransformSettings(),
    "rewrite-reddit-to-redlib": true
  };
  const harness = createHarness({ savedSettings });
  const { app, documentObject, writes, assignedUrls } = harness;

  await app.init();

  assert.equal(documentObject.elements["#settings-list"].children.length, siteRules.length);
  assert.deepEqual(
    documentObject.inputs.map((input) => input.name),
    siteRules.map((rule) => rule.id)
  );
  assert.equal(documentObject.inputs.every((input) => input.checked), true);
  assert.equal(
    documentObject.elements["#settings-save-label"].textContent,
    "Confirm and go back to cleaning"
  );
  assert.equal(documentObject.elements["#settings-form"].attributes.get("aria-busy"), "false");
  assert.equal(documentObject.elements[".settings-save-button"].disabled, false);
  assert.deepEqual(writes, []);

  const redditInput = documentObject.inputs.find((input) => input.name === "rewrite-reddit-to-redlib");
  redditInput.checked = false;

  await documentObject.elements["#settings-form"].dispatchEvent({
    type: "change",
    target: redditInput
  });

  assert.deepEqual(writes, []);
  assert.equal(app.state.draftSettings["rewrite-reddit-to-redlib"], false);
  assert.equal(
    documentObject.elements["#settings-save-label"].textContent,
    "Save changes and go back to cleaning"
  );

  await documentObject.elements["#settings-form"].dispatchEvent({
    type: "submit",
    preventDefault() {}
  });

  assert.deepEqual(writes, [
    {
      "rewrite-x-to-fxtwitter": true,
      "rewrite-reddit-to-redlib": false,
      "keep-youtube-video-id": true
    }
  ]);
  assert.deepEqual(assignedUrls, ["/"]);
});

test("settings app reports storage write failures without navigating", async () => {
  const writeError = new Error("quota exceeded");
  const harness = createHarness({ writeError });
  const { app, documentObject, writes, assignedUrls, errors } = harness;

  await app.init();
  await documentObject.elements["#settings-form"].dispatchEvent({
    type: "submit",
    preventDefault() {}
  });

  assert.equal(writes.length, 1);
  assert.deepEqual(assignedUrls, []);
  assert.equal(
    documentObject.elements["#settings-status"].textContent,
    "Settings could not be saved on this device."
  );
  assert.equal(errors.length, 1);
});

test("settings app falls back to defaults when storage cannot be read", async () => {
  const documentObject = createSettingsDocument();
  const errors = [];

  const app = createSettingsApp({
    documentObject,
    windowObject: {
      HTMLInputElement: FakeInput,
      location: {
        assign() {}
      }
    },
    storage: {
      async readDomainTransformSettings() {
        throw new Error("storage unavailable");
      },

      async writeDomainTransformSettings() {},

      async readResolverSettings() {
        return getDefaultResolverSettings();
      },

      async writeResolverSettings() {}
    },

    consoleObject: {
      error(...args) {
        errors.push(args);
      }
    }
  });

  await app.init();

  assert.deepEqual(app.state.savedSettings, getDefaultDomainTransformSettings());
  assert.equal(documentObject.elements["#settings-list"].children.length, siteRules.length);
  assert.equal(
    documentObject.elements["#settings-status"].textContent,
    "Settings could not be loaded. Defaults are shown."
  );
  assert.equal(documentObject.elements["#settings-form"].attributes.get("aria-busy"), "false");
  assert.equal(documentObject.elements[".settings-save-button"].disabled, false);
  assert.equal(errors.length, 1);
});

test("settings app renders the toggles before the saved settings arrive and applies them in place", async () => {
  const savedSettings = {
    ...getDefaultDomainTransformSettings(),
    "rewrite-reddit-to-redlib": false
  };
  const { app, documentObject } = createHarness({ savedSettings });
  const list = documentObject.elements["#settings-list"];

  const initialising = app.init();

  assert.equal(list.children.length, siteRules.length);
  assert.equal(documentObject.elements["#settings-form"].attributes.get("aria-busy"), "true");
  assert.equal(documentObject.inputs.every((input) => input.disabled), true);
  assert.equal(documentObject.inputs.every((input) => input.checked), true);

  await initialising;

  assert.equal(list.children.length, siteRules.length);
  assert.equal(documentObject.inputs.length, siteRules.length);
  assert.equal(documentObject.inputs.every((input) => input.disabled), false);
  assert.equal(
    documentObject.inputs.find((input) => input.name === "rewrite-reddit-to-redlib").checked,
    false
  );
  assert.equal(documentObject.elements["#settings-form"].attributes.get("aria-busy"), "false");
  assert.equal(
    documentObject.elements["#settings-save-label"].textContent,
    "Confirm and go back to cleaning"
  );
});

test("settings app loads the saved endpoint into the field and the save label follows it", async () => {
  const endpoint = "https://resolver.example.net/?token=abc";
  const harness = createHarness({
    savedResolver: { endpoint, manifest: { fetchedAt: 1, hosts: ["t.co"], features: ["meta"] } }
  });
  const { app, resolverInput, saveLabel } = harness;

  const initialising = app.init();
  assert.equal(resolverInput.disabled, true);
  await initialising;

  assert.equal(resolverInput.disabled, false);
  assert.equal(resolverInput.value, endpoint);
  assert.equal(saveLabel.textContent, "Confirm and go back to cleaning");

  await harness.typeEndpoint("https://other.example.net/?token=abc");
  assert.equal(saveLabel.textContent, "Save changes and go back to cleaning");

  await harness.typeEndpoint(`  ${endpoint}  `);
  assert.equal(saveLabel.textContent, "Confirm and go back to cleaning");

  await harness.typeEndpoint("");
  assert.equal(saveLabel.textContent, "Save changes and go back to cleaning");
});

test("settings app clears the resolver on an empty save without a request", async () => {
  const notifications = [];
  const harness = createHarness({
    savedResolver: {
      endpoint: "https://resolver.example.net/?token=abc",
      manifest: { fetchedAt: 1, hosts: ["t.co"], features: ["meta"] }
    },
    windowOverrides: {
      BroadcastChannel: class {
        constructor(name) {
          assert.equal(name, "clean-my-link-resolver");
        }

        postMessage(message) {
          assert.equal(harness.resolverWrites.length, 1);
          notifications.push(message);
        }

        close() {}
      }
    }
  });
  const { app, writes, resolverWrites, fetchCalls, assignedUrls } = harness;

  await app.init();
  await harness.typeEndpoint("");
  await harness.submit();

  assert.equal(writes.length, 1);
  assert.deepEqual(resolverWrites, [{ endpoint: null, manifest: null }]);
  assert.deepEqual(notifications, [null]);
  assert.deepEqual(fetchCalls, []);
  assert.deepEqual(assignedUrls, ["/"]);
});

test("settings app rejects an address that is not https, or http off this machine, without a request", async () => {
  for (const attempt of ["not a url", "http://resolver.example.net/?token=abc", "ftp://resolver.example.net/"]) {
    const harness = createHarness();
    const { app, writes, resolverWrites, fetchCalls, assignedUrls, resolverInput, resolverStatus, saveLabel, saveButton } = harness;

    await app.init();
    await harness.typeEndpoint(attempt);
    await harness.submit();

    assert.equal(writes.length, 1, attempt);
    assert.deepEqual(resolverWrites, [], attempt);
    assert.deepEqual(fetchCalls, [], attempt);
    assert.deepEqual(assignedUrls, [], attempt);
    assert.equal(resolverInput.value, attempt);
    assert.equal(resolverStatus.textContent, "That address is not a Clean My Link resolver.");
    assert.equal(saveLabel.textContent, "Save changes and go back to cleaning");
    assert.equal(saveButton.disabled, false);
    assert.deepEqual(app.state.savedResolver, getDefaultResolverSettings());
  }
});

test("settings app accepts an http endpoint on localhost for a fake resolver", async () => {
  const endpoint = "http://localhost:8787/?token=dev";
  const harness = createHarness();
  const { app, resolverWrites, fetchCalls, assignedUrls } = harness;

  await app.init();
  await harness.typeEndpoint(endpoint);
  await harness.submit();

  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0][0], endpoint);
  assert.equal(resolverWrites.length, 1);
  assert.equal(resolverWrites[0].endpoint, endpoint);
  assert.deepEqual(assignedUrls, ["/"]);
});

test("settings app maps each resolver failure to its message and keeps the previous value", async () => {
  const previous = {
    endpoint: "https://resolver.example.net/?token=abc",
    manifest: { fetchedAt: 1, hosts: ["t.co"], features: ["meta"] }
  };
  const attempt = "https://other.example.net/?token=wrong";
  const failures = [
    {
      fetch: async () => {
        throw new TypeError("Failed to fetch");
      },
      message: "Could not reach the resolver."
    },
    {
      fetch: async () => jsonResponse(401, { error: "bad-token", message: "token missing or wrong" }),
      message: "The resolver rejected the token."
    },
    {
      fetch: async () => jsonResponse(200, { ...manifestBody, service: "something-else" }),
      message: "That address is not a Clean My Link resolver."
    },
    {
      fetch: async () => jsonResponse(200, { ...manifestBody, version: 2 }),
      message: "That address is not a Clean My Link resolver."
    },
    {
      fetch: async () => new Response("<!doctype html>", { status: 200 }),
      message: "That address is not a Clean My Link resolver."
    },
    {
      fetch: async () => jsonResponse(500, { error: "boom" }),
      message: "That address is not a Clean My Link resolver."
    }
  ];

  for (const failure of failures) {
    const harness = createHarness({ savedResolver: structuredClone(previous), fetch: failure.fetch });
    const { app, writes, resolverWrites, fetchCalls, assignedUrls, resolverInput, resolverStatus, saveLabel, saveButton } = harness;

    await app.init();
    await harness.typeEndpoint(attempt);
    await harness.submit();

    assert.equal(fetchCalls.length, 1, failure.message);
    assert.equal(fetchCalls[0][0], attempt);
    assert.equal(fetchCalls[0][1].method, "GET");
    assert.equal(fetchCalls[0][1].headers, undefined);
    assert.equal(fetchCalls[0][1].credentials, "omit");
    assert.equal(writes.length, 1);
    assert.deepEqual(resolverWrites, []);
    assert.deepEqual(assignedUrls, []);
    assert.equal(resolverStatus.textContent, failure.message);
    assert.equal(resolverInput.value, attempt);
    assert.deepEqual(app.state.savedResolver, previous);
    assert.equal(saveLabel.textContent, "Save changes and go back to cleaning");
    assert.equal(saveButton.disabled, false);

    await harness.typeEndpoint(`${attempt}2`);
    assert.equal(resolverStatus.textContent, "");
  }
});

test("settings app disables the save button and shows the checking label while the manifest is fetched", async () => {
  const pendingFetch = deferred();
  const harness = createHarness({ fetch: () => pendingFetch.promise });
  const { app, resolverInput, saveLabel, saveButton, assignedUrls, resolverWrites } = harness;
  const endpoint = "https://resolver.example.net/?token=abc";

  await app.init();
  await harness.typeEndpoint(endpoint);

  const submitting = harness.submit();
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(saveLabel.textContent, "Checking the resolver...");
  assert.equal(saveButton.disabled, true);
  assert.equal(resolverInput.disabled, false);
  assert.deepEqual(assignedUrls, []);

  const secondSubmit = harness.submit();
  await secondSubmit;
  assert.deepEqual(resolverWrites, []);

  pendingFetch.resolve(jsonResponse(200, manifestBody));
  await submitting;

  assert.equal(saveButton.disabled, false);
  assert.equal(saveLabel.textContent, "Confirm and go back to cleaning");
  assert.deepEqual(assignedUrls, ["/"]);
});

test("settings app writes the endpoint with its manifest on success and navigates", async () => {
  const endpoint = "https://resolver.example.net/?token=abc";
  const harness = createHarness({ now: () => 1760140800000 });
  const { app, writes, resolverWrites, assignedUrls, resolverStatus } = harness;

  await app.init();
  const redditInput = harness.documentObject.inputs.find((input) => input.name === "rewrite-reddit-to-redlib");
  redditInput.checked = false;
  await harness.documentObject.elements["#settings-form"].dispatchEvent({ type: "change", target: redditInput });
  await harness.typeEndpoint(`  ${endpoint}  `);
  await harness.submit();

  assert.equal(writes.length, 1);
  assert.equal(writes[0]["rewrite-reddit-to-redlib"], false);
  assert.deepEqual(resolverWrites, [
    {
      endpoint,
      manifest: {
        fetchedAt: 1760140800000,
        hosts: ["t.co", "bit.ly"],
        features: ["redirects", "meta"]
      }
    }
  ]);
  assert.equal(resolverStatus.textContent, "");
  assert.deepEqual(assignedUrls, ["/"]);
  assert.equal(app.state.savedResolver.endpoint, endpoint);
});

test("settings app does not touch the resolver when only the toggles changed", async () => {
  const previous = {
    endpoint: "https://resolver.example.net/?token=abc",
    manifest: { fetchedAt: 1, hosts: ["t.co"], features: ["meta"] }
  };
  const harness = createHarness({ savedResolver: previous });
  const { app, resolverWrites, fetchCalls, assignedUrls } = harness;

  await app.init();
  await harness.submit();

  assert.deepEqual(resolverWrites, []);
  assert.deepEqual(fetchCalls, []);
  assert.deepEqual(assignedUrls, ["/"]);
});

test("settings app reports a resolver storage write failure without navigating", async () => {
  const harness = createHarness({ resolverWriteError: new Error("quota exceeded") });
  const { app, assignedUrls, errors, documentObject } = harness;

  await app.init();
  await harness.typeEndpoint("https://resolver.example.net/?token=abc");
  await harness.submit();

  assert.deepEqual(assignedUrls, []);
  assert.equal(
    documentObject.elements["#settings-status"].textContent,
    "Settings could not be saved on this device."
  );
  assert.equal(errors.length, 1);
});

test("settings app falls back to an unset resolver when its settings cannot be read", async () => {
  const documentObject = createSettingsDocument();
  const errors = [];
  const app = createSettingsApp({
    documentObject,
    windowObject: {
      HTMLInputElement: FakeInput,
      location: {
        assign() {}
      }
    },
    storage: {
      async readDomainTransformSettings() {
        return getDefaultDomainTransformSettings();
      },

      async writeDomainTransformSettings() {},

      async readResolverSettings() {
        throw new Error("storage unavailable");
      },

      async writeResolverSettings() {}
    },
    consoleObject: {
      error(...args) {
        errors.push(args);
      }
    },
    fetchObject: async () => jsonResponse(200, manifestBody)
  });

  await app.init();

  assert.deepEqual(app.state.savedResolver, getDefaultResolverSettings());
  assert.equal(documentObject.elements["#settings-resolver-endpoint"].value, "");
  assert.equal(
    documentObject.elements["#settings-status"].textContent,
    "Settings could not be loaded. Defaults are shown."
  );
  assert.equal(errors.length, 1);
});
