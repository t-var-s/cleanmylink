// Client for the optional link resolver, a service the user runs and pastes
// into settings. Pure module with injected fetch, like transforms.js. The
// contract is version 1 of the resolver's manifest and resolve responses;
// the fixtures under contract/ are the reference.

export const resolverServiceName = "cleanmylink-resolver";
export const resolverContractVersion = 1;
export const manifestTimeoutMs = 5000;
export const resolveTimeoutMs = 10000;

export const metaFieldCaps = {
  title: 300,
  description: 1000,
  siteName: 100,
  canonical: 2048
};

export const resolverErrorKinds = ["network", "unauthorized", "invalid"];

export class ResolverError extends Error {
  constructor(kind, message, options) {
    super(message, options);
    this.name = "ResolverError";
    this.kind = kind;
  }
}

// C0 and C1 control characters, after the whitespace among them has been
// collapsed to spaces.
const controlCharacters = /[\u0000-\u001F\u007F-\u009F]/g;

function isRecord(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function parseHttpUrl(value) {
  if (value instanceof URL) {
    return value.protocol === "http:" || value.protocol === "https:" ? new URL(value.href) : null;
  }

  if (typeof value !== "string" || !value) {
    return null;
  }

  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

function stringArray(value) {
  return Array.isArray(value) && value.every((item) => typeof item === "string")
    ? value.slice()
    : [];
}

// Whitespace collapsed, control characters stripped, trimmed, then capped by
// code point so a surrogate pair is never cut in half. Empty becomes null.
export function cleanMetaText(value, cap) {
  if (typeof value !== "string") {
    return null;
  }

  const cleaned = value
    .replace(/\s+/g, " ")
    .replace(controlCharacters, "")
    .trim();

  if (!cleaned) {
    return null;
  }

  const characters = Array.from(cleaned);
  const capped = characters.length > cap
    ? characters.slice(0, cap).join("").trim()
    : cleaned;

  return capped || null;
}

// Stored history is untrusted and so is anything that reaches it, so the
// same caps and cleaning run on a resolver answer and on a loaded entry.
export function normalizeMeta(value) {
  if (!isRecord(value)) {
    return null;
  }

  const meta = {};

  for (const [field, cap] of Object.entries(metaFieldCaps)) {
    const text = cleanMetaText(value[field], cap);
    if (text === null) {
      continue;
    }

    if (field === "canonical" && !parseHttpUrl(text)) {
      continue;
    }

    meta[field] = text;
  }

  return Object.keys(meta).length > 0 ? meta : null;
}

export function normalizeManifest(value) {
  if (
    !isRecord(value) ||
    value.service !== resolverServiceName ||
    value.version !== resolverContractVersion
  ) {
    return null;
  }

  return {
    hosts: stringArray(value.hosts),
    features: stringArray(value.features)
  };
}

// Puts the fragment held back from the resolver onto its answer, the way a
// browser carries a fragment across a redirect whose target has none.
function withFragment(result, fragment) {
  if (!result || !fragment) {
    return result;
  }

  const url = new URL(result.url);
  if (url.hash) {
    return result;
  }

  url.hash = fragment;
  return { ...result, url: url.href };
}

export function normalizeResolveResponse(value) {
  if (!isRecord(value)) {
    return null;
  }

  const url = typeof value.url === "string" ? parseHttpUrl(value.url) : null;
  if (!url) {
    return null;
  }

  return {
    url: url.href,
    expanded: Boolean(value.expanded),
    meta: normalizeMeta(value.meta)
  };
}

// Exact hostname match against the manifest's lower-case list. Version 1 of
// the manifest has no suffix or path entries.
export function isHostListed(url, hosts) {
  const target = parseHttpUrl(url);
  if (!target || !Array.isArray(hosts)) {
    return false;
  }

  const hostname = target.hostname.toLowerCase();
  return hosts.some((host) => typeof host === "string" && host.toLowerCase() === hostname);
}

function requestInit(signal) {
  // A GET with no custom headers is a CORS simple request: no preflight.
  return {
    method: "GET",
    credentials: "omit",
    cache: "no-store",
    redirect: "error",
    signal
  };
}

function combineSignals(signal, timeoutMs) {
  const signals = [];

  if (signal) {
    signals.push(signal);
  }

  if (timeoutMs > 0 && typeof AbortSignal.timeout === "function") {
    signals.push(AbortSignal.timeout(timeoutMs));
  }

  if (signals.length === 0) {
    return undefined;
  }

  if (signals.length === 1) {
    return signals[0];
  }

  if (typeof AbortSignal.any === "function") {
    return AbortSignal.any(signals);
  }

  const controller = new AbortController();
  for (const source of signals) {
    if (source.aborted) {
      controller.abort(source.reason);
      break;
    }

    source.addEventListener("abort", () => controller.abort(source.reason), { once: true });
  }

  return controller.signal;
}

function isAbort(error) {
  return error?.name === "AbortError" || error?.name === "TimeoutError";
}

export function createResolver({ fetch: fetchFn, settings = null, now = Date.now } = {}) {
  if (typeof fetchFn !== "function") {
    throw new Error("Clean My Link resolver requires a fetch function.");
  }

  const getSettings = typeof settings === "function" ? settings : () => settings;

  const resolver = {
    isConfigured() {
      return parseHttpUrl(getSettings()?.endpoint) !== null;
    },

    isListedHost(url) {
      return isHostListed(url, getSettings()?.manifest?.hosts);
    },

    // Resolves to { fetchedAt, hosts, features } or throws a ResolverError
    // whose kind is network, unauthorized, or invalid.
    async fetchManifest(endpoint, { signal, timeoutMs = manifestTimeoutMs } = {}) {
      const target = parseHttpUrl(endpoint);
      if (!target) {
        throw new ResolverError("invalid", "The endpoint is not an http or https URL.");
      }

      let response;
      try {
        response = await fetchFn(target.href, requestInit(combineSignals(signal, timeoutMs)));
      } catch (error) {
        throw new ResolverError("network", "The resolver could not be reached.", { cause: error });
      }

      if (response.status === 401) {
        throw new ResolverError("unauthorized", "The resolver rejected the token.");
      }

      if (response.status !== 200) {
        throw new ResolverError("invalid", `The resolver answered ${response.status}.`);
      }

      let body;
      try {
        body = await response.json();
      } catch (error) {
        if (isAbort(error)) {
          throw new ResolverError("network", "The resolver could not be reached.", { cause: error });
        }

        throw new ResolverError("invalid", "The manifest is not JSON.", { cause: error });
      }

      const manifest = normalizeManifest(body);
      if (!manifest) {
        throw new ResolverError("invalid", "The manifest is not a Clean My Link resolver manifest.");
      }

      return { fetchedAt: now(), ...manifest };
    },

    // Resolves to the normalised response or null. Never throws: every error
    // status, thrown fetch, and timeout is one outcome, no result.
    async resolve(url, { signal, timeoutMs = resolveTimeoutMs } = {}) {
      const endpoint = parseHttpUrl(getSettings()?.endpoint);
      const target = parseHttpUrl(url);
      // A link carrying a username or password never leaves the device.
      if (!endpoint || !target || target.username || target.password) {
        return null;
      }

      // The fragment stays on the device too: HTTP never sends it to the
      // link's own server, so no redirect depends on it, and it can hold a
      // secret such as a decryption key. It goes back on the answer below.
      const fragment = target.hash;
      target.hash = "";
      endpoint.searchParams.set("url", target.href);

      try {
        const response = await fetchFn(endpoint.href, requestInit(combineSignals(signal, timeoutMs)));
        if (response.status !== 200) {
          return null;
        }

        return withFragment(normalizeResolveResponse(await response.json()), fragment);
      } catch {
        return null;
      }
    }
  };

  return resolver;
}
