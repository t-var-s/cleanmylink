import { defaultEnabledTransforms, siteRules } from "./transforms.js";

export const transformSettingsStorageKey = "clean-my-link-transform-settings";
export const transformSettingsVersion = 1;

function isRecord(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function getDefaultDomainTransformSettings() {
  return Object.fromEntries(
    siteRules.map((definition) => [definition.id, definition.defaultEnabled])
  );
}

export function normalizeDomainTransformSettings(value = {}) {
  const source = isRecord(value) && isRecord(value.enabledTransforms)
    ? value.enabledTransforms
    : isRecord(value)
      ? value
      : {};

  return Object.fromEntries(
    siteRules.map((definition) => [
      definition.id,
      typeof source[definition.id] === "boolean"
        ? source[definition.id]
        : definition.defaultEnabled
    ])
  );
}

export function composeEnabledTransforms(domainSettings = {}) {
  return {
    ...defaultEnabledTransforms,
    ...normalizeDomainTransformSettings(domainSettings)
  };
}

export function toStoredTransformSettings(domainSettings = {}) {
  return {
    version: transformSettingsVersion,
    enabledTransforms: normalizeDomainTransformSettings(domainSettings)
  };
}

export function domainTransformSettingsEqual(left, right) {
  const normalizedLeft = normalizeDomainTransformSettings(left);
  const normalizedRight = normalizeDomainTransformSettings(right);

  return siteRules.every((definition) => normalizedLeft[definition.id] === normalizedRight[definition.id]);
}

// Link resolver settings. The endpoint is one opaque URL with its token in
// the query; the manifest is what the resolver answered when it was saved.
export const resolverSettingsStorageKey = "clean-my-link-resolver";
export const resolverSettingsVersion = 1;

export function openResolverSettingsChannel(windowObject) {
  try {
    return new windowObject.BroadcastChannel(resolverSettingsStorageKey);
  } catch {
    return null;
  }
}

const localHostnames = new Set(["localhost", "127.0.0.1", "[::1]"]);

function stringArray(value) {
  return Array.isArray(value) && value.every((item) => typeof item === "string")
    ? value.slice()
    : [];
}

// https anywhere; http only on this machine, for a fake resolver in
// development. Returns the parsed URL or null.
export function parseResolverEndpoint(value) {
  if (typeof value !== "string" || !value.trim()) {
    return null;
  }

  let url;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }

  if (url.protocol === "https:") {
    return url;
  }

  return url.protocol === "http:" && localHostnames.has(url.hostname) ? url : null;
}

export function getDefaultResolverSettings() {
  return { endpoint: null, manifest: null };
}

export function normalizeResolverManifest(value = {}) {
  const source = isRecord(value) ? value : {};

  return {
    fetchedAt: typeof source.fetchedAt === "number" && Number.isFinite(source.fetchedAt)
      ? source.fetchedAt
      : 0,
    hosts: stringArray(source.hosts),
    features: stringArray(source.features)
  };
}

export function normalizeResolverSettings(value = {}) {
  if (!isRecord(value) || !parseResolverEndpoint(value.endpoint)) {
    return getDefaultResolverSettings();
  }

  return {
    endpoint: value.endpoint.trim(),
    manifest: normalizeResolverManifest(value.manifest)
  };
}

export function toStoredResolverSettings(settings = {}) {
  return {
    version: resolverSettingsVersion,
    ...normalizeResolverSettings(settings)
  };
}

// Compares what the user typed with what is saved: an empty field and no
// endpoint are the same thing.
export function resolverEndpointsEqual(left, right) {
  const normalize = (value) => (typeof value === "string" ? value.trim() : "");
  return normalize(left) === normalize(right);
}
