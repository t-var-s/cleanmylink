// In-memory result cache keyed by the exact request URL. A Map keeps insertion
// order, so the oldest entry is the first key. The memory belongs to one
// isolate, which Cloudflare recycles freely: a hit is a bonus, not a promise.

export interface CacheLimits {
  ttlS: number;
  maxEntries: number;
}

interface Entry<T> {
  value: T;
  expires: number;
}

export class ResultCache<T> {
  readonly #entries = new Map<string, Entry<T>>();
  readonly #now: () => number;

  constructor(now: () => number) {
    this.#now = now;
  }

  get size(): number {
    return this.#entries.size;
  }

  get(key: string, limits: CacheLimits): T | undefined {
    if (!enabled(limits)) return undefined;
    const entry = this.#entries.get(key);
    if (entry === undefined) return undefined;
    if (entry.expires <= this.#now()) {
      this.#entries.delete(key);
      return undefined;
    }
    return entry.value;
  }

  set(key: string, value: T, limits: CacheLimits): void {
    if (!enabled(limits)) return;
    // Re-setting a key makes it the newest.
    this.#entries.delete(key);
    this.#entries.set(key, { value, expires: this.#now() + limits.ttlS * 1000 });
    while (this.#entries.size > limits.maxEntries) {
      const oldest = this.#entries.keys().next().value as string;
      this.#entries.delete(oldest);
    }
  }
}

function enabled(limits: CacheLimits): boolean {
  return limits.ttlS > 0 && limits.maxEntries > 0;
}
