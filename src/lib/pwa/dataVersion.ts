import type { RegionId } from "@/lib/model/types";

/** Message type understood by public/sw.js. */
export const DATA_VERSION_MESSAGE = "data-version";

export interface DataVersionMessage {
  type: typeof DATA_VERSION_MESSAGE;
  region: RegionId;
  /** `generatedAt` of the network.json the page loaded. */
  version: string;
}

/**
 * Names one immutable snapshot of the data: the service worker serves `?v=` URLs cache-first.
 * Without a version (network.json not loaded yet) the URL stays plain and is revalidated.
 */
export function withDataVersion(path: string, version: string | null | undefined): string {
  return version ? `${path}?v=${encodeURIComponent(version)}` : path;
}

export function dataVersionMessage(region: RegionId, version: string): DataVersionMessage {
  return { type: DATA_VERSION_MESSAGE, region, version };
}

/**
 * Tells the service worker which data version the page is using so it can drop the cached files of
 * that region that belong to any other version. Best effort: without a worker (development, first
 * visit, unsupported browser) the cache simply has nothing to purge.
 */
export async function announceDataVersion(region: RegionId, version: string | null | undefined): Promise<void> {
  if (!version || typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  try {
    const registration = await navigator.serviceWorker.getRegistration();
    const worker = registration?.active ?? navigator.serviceWorker.controller;
    worker?.postMessage(dataVersionMessage(region, version));
  } catch {
    // Old entries stay until the next visit; nothing to recover.
  }
}
