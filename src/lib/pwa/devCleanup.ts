// static-<version> and data-<version> in public/sw.js; nothing else on the origin is touched.
const SW_CACHE = /^(static|data)-v\d+$/;

type Workers = Pick<ServiceWorkerContainer, "controller" | "getRegistrations">;
type Caches = Pick<CacheStorage, "keys" | "delete">;

/**
 * Removes what a production build (`next start`) left on this origin: every service worker
 * registration and the caches public/sw.js fills.
 * @returns true when this page is still controlled by a worker that was just unregistered: it keeps
 * answering the page's requests until the page reloads.
 */
export async function removeServiceWorkers(workers: Workers, caches?: Caches): Promise<boolean> {
  const registrations = await workers.getRegistrations();
  const removed = await Promise.all(registrations.map((r) => r.unregister().catch(() => false)));
  if (caches) {
    const names = (await caches.keys()).filter((name) => SW_CACHE.test(name));
    await Promise.all(names.map((name) => caches.delete(name)));
  }
  // Only if something was actually removed: otherwise a reload would find the same worker and loop.
  return workers.controller !== null && removed.some(Boolean);
}
