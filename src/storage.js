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
      return parseResolverSettings(storageObject.getItem(resolverKey));
    },

    async writeResolverSettings(resolverSettings) {
      storageObject.setItem(
        resolverKey,
        JSON.stringify(toStoredResolverSettings(resolverSettings))
      );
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

    return fallbackStorageObject.getItem(key);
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
          await database.put(storeName, fallbackValue, key);
        } catch {
          // A failed copy should not prevent the old local value from being used.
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
