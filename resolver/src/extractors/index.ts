// Per-host extractors: for hosts that serve an interstitial page instead of a
// redirect, a function from the buffered page to the destination, or null.
// One file per host, registered here by exact hostname. None ships yet;
// `lnkd.in` is the first candidate, and a host that needs an extractor is
// listed in RESOLVER_HOSTS only once it has one.

import type { Page } from "../html";

// `page.text` holds the whole buffered page, decoded, body included.
export type Extractor = (page: Page, url: URL) => URL | null;

const extractors = new Map<string, Extractor>();

export function extractorFor(hostname: string): Extractor | undefined {
  return extractors.get(hostname);
}
