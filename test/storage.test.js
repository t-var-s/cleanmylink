import test from "node:test";
import assert from "node:assert/strict";

import { createStorageAdapter, historyStorageKey } from "../src/storage.js";
import {
  composeEnabledTransforms,
  getDefaultResolverSettings,
  normalizeDomainTransformSettings,
  normalizeResolverSettings,
  parseResolverEndpoint,
  resolverEndpointsEqual,
  resolverSettingsStorageKey,
  transformSettingsStorageKey
} from "../src/settings-storage.js";

import { siteRules } from "../src/transforms.js";

function createMemoryStorage() {
  const data = new Map();

  return {
    getItem(key) {
      return data.has(key) ? data.get(key) : null;
    },

    setItem(key, value) {
      data.set(key, String(value));
    },

    removeItem(key) {
      data.delete(key);
    }
  };
}

function createFakeDatabase(seed = {}) {
  const data = new Map(Object.entries(seed));
  const writes = [];

  const database = {
    writes,

    async get(storeName, key) {
      return data.get(key);
    },

    async put(storeName, value, key) {
      data.set(key, value);
      writes.push({ storeName, key, value });
    },

    async add(storeName, value, key) {
      if (data.has(key)) {
        throw new DOMException("Key already exists", "ConstraintError");
      }
      await database.put(storeName, value, key);
    },

    transaction(storeName, mode) {
      assert.equal(mode, "readwrite");
      return {
        store: {
          get: (key) => database.get(storeName, key),
          put: (value, key) => database.put(storeName, value, key)
        },
        done: Promise.resolve()
      };
    }
  };
  return database;
}

test("storage adapter persists only domain transform settings", async () => {
  const memoryStorage = createMemoryStorage();
  const storage = createStorageAdapter({ storageObject: memoryStorage });

  await storage.writeDomainTransformSettings({
    "strip-tracking-params": false,
    "rewrite-reddit-to-redlib": false
  });

  const saved = JSON.parse(memoryStorage.getItem(transformSettingsStorageKey));

  assert.deepEqual(
    Object.keys(saved.enabledTransforms).sort(),
    siteRules.map(({ id }) => id).sort()
  );
  assert.equal(saved.enabledTransforms["rewrite-reddit-to-redlib"], false);
  assert.equal(saved.enabledTransforms["strip-tracking-params"], undefined);
});

test("domain settings keep global cleanup transforms enabled", async () => {
  const memoryStorage = createMemoryStorage();
  const storage = createStorageAdapter({ storageObject: memoryStorage });

  await storage.writeDomainTransformSettings({
    "strip-tracking-params": false,
    "keep-youtube-video-id": false
  });

  const enabledTransforms = composeEnabledTransforms(
    await storage.readDomainTransformSettings()
  );

  assert.equal(enabledTransforms["strip-tracking-params"], true);
  assert.equal(enabledTransforms["keep-youtube-video-id"], false);
});

test("domain settings recover from malformed storage", async () => {
  const memoryStorage = createMemoryStorage();
  const storage = createStorageAdapter({ storageObject: memoryStorage });

  memoryStorage.setItem(transformSettingsStorageKey, "{nope");

  assert.deepEqual(
    await storage.readDomainTransformSettings(),
    Object.fromEntries(siteRules.map((definition) => [definition.id, definition.defaultEnabled]))
  );
});

test("domain settings fill missing and invalid transform ids with defaults", () => {
  assert.deepEqual(
    normalizeDomainTransformSettings({
      enabledTransforms: {
        "rewrite-x-to-fxtwitter": false,
        "rewrite-reddit-to-redlib": "nope"
      }
    }),
    {
      "rewrite-x-to-fxtwitter": false,
      "rewrite-reddit-to-redlib": true,
      "keep-youtube-video-id": true
    }
  );
});

test("indexeddb adapter persists history entries", async () => {
  const database = createFakeDatabase();
  const storage = createStorageAdapter({
    openDatabase: async () => database
  });
  const entries = [
    {
      url: "https://example.com/one",
      timestamp: 1
    }
  ];

  await storage.writeHistoryEntries(entries);

  assert.deepEqual(
    database.writes,
    [
      {
        storeName: "keyval",
        key: historyStorageKey,
        value: JSON.stringify(entries)
      }
    ]
  );
  assert.deepEqual(await storage.readHistoryEntries(), entries);
});

test("indexeddb adapter persists only domain transform settings", async () => {
  const database = createFakeDatabase();
  const storage = createStorageAdapter({
    openDatabase: async () => database
  });

  await storage.writeDomainTransformSettings({
    "strip-tracking-params": false,
    "rewrite-x-to-fxtwitter": false
  });

  const saved = JSON.parse(database.writes[0].value);

  assert.equal(database.writes[0].storeName, "keyval");
  assert.equal(database.writes[0].key, transformSettingsStorageKey);
  assert.deepEqual(
    Object.keys(saved.enabledTransforms).sort(),
    siteRules.map(({ id }) => id).sort()
  );
  assert.equal(saved.enabledTransforms["rewrite-x-to-fxtwitter"], false);
  assert.equal(saved.enabledTransforms["strip-tracking-params"], undefined);
});

test("indexeddb adapter migrates missing history from local storage", async () => {
  const localStorage = createMemoryStorage();
  const database = createFakeDatabase();
  const entries = [
    {
      url: "https://example.com/migrated",
      timestamp: 2
    }
  ];
  localStorage.setItem(historyStorageKey, JSON.stringify(entries));

  const storage = createStorageAdapter({
    openDatabase: async () => database,
    fallbackStorageObject: localStorage
  });

  assert.deepEqual(await storage.readHistoryEntries(), entries);
  assert.deepEqual(database.writes, [
    {
      storeName: "keyval",
      key: historyStorageKey,
      value: JSON.stringify(entries)
    }
  ]);
  assert.equal(localStorage.getItem(historyStorageKey), JSON.stringify(entries));
});

test("indexeddb adapter migrates missing domain settings from local storage", async () => {
  const localStorage = createMemoryStorage();
  const database = createFakeDatabase();
  const savedSettings = {
    version: 1,
    enabledTransforms: {
      "rewrite-x-to-fxtwitter": false,
      "rewrite-reddit-to-redlib": true,
      "keep-youtube-video-id": true
    }
  };
  localStorage.setItem(transformSettingsStorageKey, JSON.stringify(savedSettings));

  const storage = createStorageAdapter({
    openDatabase: async () => database,
    fallbackStorageObject: localStorage
  });

  assert.deepEqual(await storage.readDomainTransformSettings(), savedSettings.enabledTransforms);
  assert.deepEqual(database.writes, [
    {
      storeName: "keyval",
      key: transformSettingsStorageKey,
      value: JSON.stringify(savedSettings)
    }
  ]);
  assert.equal(localStorage.getItem(transformSettingsStorageKey), JSON.stringify(savedSettings));
});

test("indexeddb adapter prefers indexeddb values over local storage migration values", async () => {
  const localStorage = createMemoryStorage();
  localStorage.setItem(
    historyStorageKey,
    JSON.stringify([
      {
        url: "https://example.com/local",
        timestamp: 1
      }
    ])
  );

  const indexedEntries = [
    {
      url: "https://example.com/indexed",
      timestamp: 3
    }
  ];
  const database = createFakeDatabase({
    [historyStorageKey]: JSON.stringify(indexedEntries)
  });
  const storage = createStorageAdapter({
    openDatabase: async () => database,
    fallbackStorageObject: localStorage
  });

  assert.deepEqual(await storage.readHistoryEntries(), indexedEntries);
  assert.deepEqual(database.writes, []);
});

test("storage adapter falls back to local storage when indexeddb cannot open", async () => {
  const localStorage = createMemoryStorage();
  const entries = [
    {
      url: "https://example.com/fallback",
      timestamp: 4
    }
  ];
  const storage = createStorageAdapter({
    openDatabase: async () => {
      throw new Error("indexeddb unavailable");
    },
    fallbackStorageObject: localStorage
  });

  await storage.writeHistoryEntries(entries);

  assert.equal(localStorage.getItem(historyStorageKey), JSON.stringify(entries));
  assert.deepEqual(await storage.readHistoryEntries(), entries);
});

test("resolver settings round-trip through the local storage adapter", async () => {
  const memoryStorage = createMemoryStorage();
  const storage = createStorageAdapter({ storageObject: memoryStorage });
  const settings = {
    endpoint: "https://resolver.example.net/?token=abc",
    manifest: { fetchedAt: 1760140800000, hosts: ["t.co", "bit.ly"], features: ["redirects", "meta"] }
  };

  assert.deepEqual(await storage.readResolverSettings(), getDefaultResolverSettings());

  await storage.writeResolverSettings(settings);

  assert.deepEqual(JSON.parse(memoryStorage.getItem(resolverSettingsStorageKey)), {
    version: 1,
    ...settings
  });
  assert.deepEqual(await storage.readResolverSettings(), settings);

  await storage.writeResolverSettings(getDefaultResolverSettings());

  assert.deepEqual(JSON.parse(memoryStorage.getItem(resolverSettingsStorageKey)), {
    version: 1,
    endpoint: null,
    manifest: null
  });
  assert.deepEqual(await storage.readResolverSettings(), getDefaultResolverSettings());
});

test("manifest caching updates the saved address only while that address is current", async () => {
  const original = { endpoint: "https://original.example/", manifest: { fetchedAt: 1, hosts: [], features: [] } };
  const replacement = { ...original, endpoint: "https://replacement.example/" };
  const fresh = { fetchedAt: 2, hosts: ["bit.ly"], features: ["meta"] };
  const localStorage = createMemoryStorage();
  const database = createFakeDatabase();
  const adapters = [
    createStorageAdapter({ openDatabase: async () => database }),
    createStorageAdapter({
      openDatabase: async () => { throw new Error("IndexedDB unavailable"); },
      fallbackStorageObject: localStorage
    })
  ];

  for (const storage of adapters) {
    await storage.writeResolverSettings(original);
    assert.equal(await storage.cacheResolverManifest(original.endpoint, fresh), true);
    assert.deepEqual(await storage.readResolverSettings(), { ...original, manifest: fresh });

    await storage.writeResolverSettings(replacement);
    assert.equal(await storage.cacheResolverManifest(original.endpoint, fresh), false);
    assert.deepEqual(await storage.readResolverSettings(), replacement);

    await storage.writeResolverSettings(getDefaultResolverSettings());
    assert.equal(await storage.cacheResolverManifest(replacement.endpoint, fresh), false);
    assert.deepEqual(await storage.readResolverSettings(), getDefaultResolverSettings());
  }
});

test("malformed resolver settings fall back to unset", async () => {
  const memoryStorage = createMemoryStorage();
  const storage = createStorageAdapter({ storageObject: memoryStorage });
  const malformed = [
    "{nope",
    "[]",
    "42",
    JSON.stringify({ version: 1, endpoint: 42, manifest: null }),
    JSON.stringify({ version: 1, endpoint: "", manifest: null }),
    JSON.stringify({ version: 1, endpoint: "ftp://resolver.example.net/", manifest: null }),
    JSON.stringify({ version: 1, endpoint: "http://resolver.example.net/?token=abc", manifest: null }),
    JSON.stringify({ version: 1, endpoint: "not a url", manifest: { hosts: ["t.co"] } })
  ];

  for (const raw of malformed) {
    memoryStorage.setItem(resolverSettingsStorageKey, raw);
    assert.deepEqual(await storage.readResolverSettings(), getDefaultResolverSettings(), raw);
  }
});

test("resolver endpoints accept https anywhere and http only on this machine", () => {
  const accepted = [
    "https://resolver.example.net/?token=abc",
    "https://resolver.example.net",
    "http://localhost:8787/?token=dev",
    "http://127.0.0.1:8787/?token=dev",
    "http://[::1]:8787/?token=dev",
    "  https://resolver.example.net/?token=abc  "
  ];
  const rejected = [
    "http://resolver.example.net/?token=abc",
    "http://localhost.example.net/",
    "http://10.0.0.1/",
    "ftp://localhost/",
    "resolver.example.net",
    "",
    "   ",
    null,
    42
  ];

  for (const value of accepted) {
    assert.ok(parseResolverEndpoint(value) instanceof URL, String(value));
  }

  for (const value of rejected) {
    assert.equal(parseResolverEndpoint(value), null, String(value));
  }

  assert.equal(
    normalizeResolverSettings({ endpoint: " https://resolver.example.net/?token=abc " }).endpoint,
    "https://resolver.example.net/?token=abc"
  );
  assert.equal(resolverEndpointsEqual(" https://a/ ", "https://a/"), true);
  assert.equal(resolverEndpointsEqual("", null), true);
  assert.equal(resolverEndpointsEqual(undefined, ""), true);
  assert.equal(resolverEndpointsEqual("https://a/", "https://b/"), false);
});

test("resolver manifest fields default when missing or malformed", () => {
  const endpoint = "https://resolver.example.net/?token=abc";
  const emptyManifest = { fetchedAt: 0, hosts: [], features: [] };

  assert.deepEqual(normalizeResolverSettings({ endpoint }), { endpoint, manifest: emptyManifest });
  assert.deepEqual(normalizeResolverSettings({ endpoint, manifest: null }), { endpoint, manifest: emptyManifest });
  assert.deepEqual(normalizeResolverSettings({ endpoint, manifest: "soon" }), { endpoint, manifest: emptyManifest });
  assert.deepEqual(
    normalizeResolverSettings({
      endpoint,
      manifest: { fetchedAt: "5", hosts: ["t.co", 42], features: "meta" }
    }),
    { endpoint, manifest: emptyManifest }
  );
  assert.deepEqual(
    normalizeResolverSettings({
      endpoint,
      manifest: { fetchedAt: Number.POSITIVE_INFINITY, hosts: ["t.co"], features: ["meta"], extra: 1 }
    }),
    { endpoint, manifest: { fetchedAt: 0, hosts: ["t.co"], features: ["meta"] } }
  );
  assert.deepEqual(normalizeResolverSettings({ endpoint: null, manifest: { hosts: ["t.co"] } }), getDefaultResolverSettings());
});

test("indexeddb adapter persists, migrates, and falls back for resolver settings", async () => {
  const settings = {
    endpoint: "https://resolver.example.net/?token=abc",
    manifest: { fetchedAt: 9, hosts: ["t.co"], features: ["meta"] }
  };

  const database = createFakeDatabase();
  const storage = createStorageAdapter({ openDatabase: async () => database });
  await storage.writeResolverSettings(settings);
  assert.deepEqual(database.writes, [
    { storeName: "keyval", key: resolverSettingsStorageKey, value: JSON.stringify({ version: 1, ...settings }) }
  ]);
  assert.deepEqual(await storage.readResolverSettings(), settings);

  const localStorage = createMemoryStorage();
  localStorage.setItem(resolverSettingsStorageKey, JSON.stringify({ version: 1, ...settings }));
  const migratingDatabase = createFakeDatabase();
  const migrating = createStorageAdapter({
    openDatabase: async () => migratingDatabase,
    fallbackStorageObject: localStorage
  });
  assert.deepEqual(await migrating.readResolverSettings(), settings);
  assert.deepEqual(migratingDatabase.writes, [
    { storeName: "keyval", key: resolverSettingsStorageKey, value: JSON.stringify({ version: 1, ...settings }) }
  ]);

  const fallbackStorage = createMemoryStorage();
  const fallback = createStorageAdapter({
    openDatabase: async () => {
      throw new Error("indexeddb unavailable");
    },
    fallbackStorageObject: fallbackStorage
  });
  await fallback.writeResolverSettings(settings);
  assert.deepEqual(JSON.parse(fallbackStorage.getItem(resolverSettingsStorageKey)), { version: 1, ...settings });
  assert.deepEqual(await fallback.readResolverSettings(), settings);
  fallbackStorage.setItem(transformSettingsStorageKey, "{nope");
  assert.deepEqual(await fallback.readDomainTransformSettings(), normalizeDomainTransformSettings({}));
});

test("indexeddb adapter reads defaults when it cannot open and there is no local storage", async () => {
  const storage = createStorageAdapter({
    openDatabase: async () => {
      throw new Error("indexeddb unavailable");
    },
    fallbackStorageObject: undefined
  });

  assert.deepEqual(await storage.readHistoryEntries(), []);
  assert.deepEqual(await storage.readDomainTransformSettings(), normalizeDomainTransformSettings({}));
  assert.deepEqual(await storage.readResolverSettings(), getDefaultResolverSettings());
});
