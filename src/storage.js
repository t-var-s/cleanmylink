import { openDB } from "idb";

import {
  getDefaultDomainTransformSettings,
  getDefaultResolverSettings,
  normalizeDomainTransformSettings,
  normalizeResolverSettings,
  resolverSettingsStorageKey,
  toStoredResolverSettings,
  toStoredTransformSettings,
  transformSettingsStorageKey
} from "./settings-storage.js";

export const historyStorageKey = "clean-my-link-history";
const databaseName = "clean-my-link-storage";
const databaseVersion = 1;
const storeName = "keyval";

function parseHistoryEntries(rawEntries) {
  const entries = JSON.parse(rawEntries || "[]");
  return Array.isArray(entries) ? entries : [];
}

function parseDomainTransformSettings(rawSettings) {
  if (!rawSettings) {
    return getDefaultDomainTransformSettings();
  }

  try {
    return normalizeDomainTransformSettings(JSON.parse(rawSettings));
  } catch {
    return getDefaultDomainTransformSettings();
  }
}

function parseResolverSettings(rawSettings) {
  if (!rawSettings) {
    return getDefaultResolverSettings();
  }

  try {
    return normalizeResolverSettings(JSON.parse(rawSettings));
  } catch {
    return getDefaultResolverSettings();
  }
}

function readLocalResolverRaw(storageObject, key) {
  const raw = storageObject.getItem(key);
  const current = parseResolverSettings(raw);
  const cachedRaw = storageObject.getItem(`${key}-manifest`);
  const cached = parseResolverSettings(cachedRaw);
  return current.endpoint && cached.endpoint === current.endpoint &&
    cached.manifest.fetchedAt >= current.manifest.fetchedAt
    ? cachedRaw
    : raw;
}

function openCleanMyLinkDatabase() {
  return openDB(databaseName, databaseVersion, {
    upgrade(database) {
      if (!database.objectStoreNames.contains(storeName)) {
        database.createObjectStore(storeName);
      }
    }
  });
}

function getGlobalLocalStorage() {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

export function createLocalStorageAdapter({
  storageObject = getGlobalLocalStorage(),
  historyKey = historyStorageKey,
  settingsKey = transformSettingsStorageKey,
  resolverKey = resolverSettingsStorageKey
} = {}) {
  if (!storageObject) {
    throw new Error("Clean My Link storage requires an injected storage object.");
  }

  return {
    async readHistoryEntries() {
      return parseHistoryEntries(storageObject.getItem(historyKey));
    },

    async writeHistoryEntries(entries) {
      storageObject.setItem(historyKey, JSON.stringify(entries));
    },

    async readDomainTransformSettings() {
      return parseDomainTransformSettings(storageObject.getItem(settingsKey));
    },

    async writeDomainTransformSettings(domainSettings) {
      storageObject.setItem(
        settingsKey,
        JSON.stringify(toStoredTransformSettings(domainSettings))
      );
    },

    async readResolverSettings() {
      return parseResolverSettings(readLocalResolverRaw(storageObject, resolverKey));
    },

    async writeResolverSettings(resolverSettings) {
      storageObject.setItem(
        resolverKey,
        JSON.stringify(toStoredResolverSettings(resolverSettings))
      );
      storageObject.removeItem(`${resolverKey}-manifest`);
    },

    async cacheResolverManifest(endpoint, manifest) {
      const current = parseResolverSettings(storageObject.getItem(resolverKey));
      if (current.endpoint !== endpoint) {
        return false;
      }

      // Separate keys keep a background cache write from replacing a
      // settings save in another tab, even without IndexedDB transactions.
      storageObject.setItem(`${resolverKey}-manifest`, JSON.stringify(toStoredResolverSettings({ endpoint, manifest })));
      return true;
    }
  };
}

function createIndexedDbStorageAdapter({
  openDatabase,
  fallbackStorageObject,
  historyKey = historyStorageKey,
  settingsKey = transformSettingsStorageKey,
  resolverKey = resolverSettingsStorageKey
} = {}) {
  let databasePromise;
  let fallbackAdapter;

  function getDatabase() {
    databasePromise ||= Promise.resolve().then(openDatabase);
    return databasePromise;
  }

  function getFallbackAdapter() {
    fallbackAdapter ||= createLocalStorageAdapter({
      storageObject: fallbackStorageObject,
      historyKey,
      settingsKey,
      resolverKey
    });
    return fallbackAdapter;
  }

  function readFallbackRaw(key) {
    if (!fallbackStorageObject) {
      return null;
    }

    return key === resolverKey
      ? readLocalResolverRaw(fallbackStorageObject, key)
      : fallbackStorageObject.getItem(key);
  }

  // Reads the raw string for any key: IndexedDB first, then the local
  // storage value, which is copied in when IndexedDB has none. Every caller
  // parses the string itself, so this path knows nothing about the keys.
  async function readRaw(key) {
    let database;

    try {
      database = await getDatabase();
    } catch {
      return readFallbackRaw(key);
    }

    try {
      const indexedValue = await database.get(storeName, key);
      if (indexedValue !== undefined) {
        return indexedValue;
      }

      const fallbackValue = readFallbackRaw(key);
      if (fallbackValue !== null && fallbackValue !== undefined) {
        try {
          await database.add(storeName, fallbackValue, key);
        } catch {
          // Another tab may have saved the setting since the first read.
          const current = await database.get(storeName, key);
          if (current !== undefined) {
            return current;
          }
        }

        return fallbackValue;
      }
    } catch {
      return readFallbackRaw(key);
    }

    return null;
  }

  return {
    async readHistoryEntries() {
      return parseHistoryEntries(await readRaw(historyKey));
    },

    async writeHistoryEntries(entries) {
      const value = JSON.stringify(entries);

      try {
        const database = await getDatabase();
        await database.put(storeName, value, historyKey);
      } catch {
        await getFallbackAdapter().writeHistoryEntries(entries);
      }
    },

    async readDomainTransformSettings() {
      return parseDomainTransformSettings(await readRaw(settingsKey));
    },

    async writeDomainTransformSettings(domainSettings) {
      const storedSettings = toStoredTransformSettings(domainSettings);
      const value = JSON.stringify(storedSettings);

      try {
        const database = await getDatabase();
        await database.put(storeName, value, settingsKey);
      } catch {
        await getFallbackAdapter().writeDomainTransformSettings(domainSettings);
      }
    },

    async readResolverSettings() {
      return parseResolverSettings(await readRaw(resolverKey));
    },

    async writeResolverSettings(resolverSettings) {
      const value = JSON.stringify(toStoredResolverSettings(resolverSettings));

      try {
        const database = await getDatabase();
        await database.put(storeName, value, resolverKey);
      } catch {
        await getFallbackAdapter().writeResolverSettings(resolverSettings);
      }
    },

    async cacheResolverManifest(endpoint, manifest) {
      let database;
      try {
        database = await getDatabase();
      } catch {
        return getFallbackAdapter().cacheResolverManifest(endpoint, manifest);
      }

      // Check and write in the same transaction so a settings save from
      // another tab cannot be overwritten by this background refresh.
      const transaction = database.transaction(storeName, "readwrite");
      const updated = transaction.store.get(resolverKey).then(async (raw) => {
        if (parseResolverSettings(raw).endpoint !== endpoint) {
          return false;
        }

        const value = JSON.stringify(toStoredResolverSettings({ endpoint, manifest }));
        await transaction.store.put(value, resolverKey);
        return true;
      });
      const [saved] = await Promise.all([updated, transaction.done]);
      return saved;
    }
  };
}

export function createStorageAdapter(options = {}) {
  const {
    storageObject,
    fallbackStorageObject = storageObject ?? getGlobalLocalStorage(),
    openDatabase = openCleanMyLinkDatabase,
    historyKey = historyStorageKey,
    settingsKey = transformSettingsStorageKey,
    resolverKey = resolverSettingsStorageKey
  } = options;

  if (storageObject !== undefined && !options.openDatabase) {
    return createLocalStorageAdapter({
      storageObject,
      historyKey,
      settingsKey,
      resolverKey
    });
  }

  return createIndexedDbStorageAdapter({
    openDatabase,
    fallbackStorageObject,
    historyKey,
    settingsKey,
    resolverKey
  });

}
