"use client";

import { useEffect } from "react";
import { DEPARTURES_BASES, FILES_BASE } from "@/lib/data/filesUrl";
import { removeServiceWorkers } from "@/lib/pwa/devCleanup";

/**
 * Registers the offline service worker in production builds only (it would cache dev bundles). In
 * development it removes any worker a production build left on the same origin, and its caches.
 */
export default function ServiceWorker() {
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    if (process.env.NODE_ENV !== "production") {
      // A worker left by `next start` on this port would keep serving its cached chunks to `next dev`.
      removeServiceWorkers(navigator.serviceWorker, "caches" in window ? window.caches : undefined)
        .then((controlled) => controlled && window.location.reload())
        .catch(() => {});
      return;
    }
    // "none": always revalidate sw.js itself, so a new cache policy reaches users on their next visit.
    // The worker learns from its own URL where departures and maps come from, so it can keep them offline too.
    const bases = new URLSearchParams();
    for (const base of DEPARTURES_BASES) bases.append("departures", base);
    if (FILES_BASE) bases.set("maps", `${FILES_BASE}/maps`);
    const url = bases.size > 0 ? `/sw.js?${bases}` : "/sw.js";
    navigator.serviceWorker.register(url, { scope: "/", updateViaCache: "none" }).catch(() => {});
  }, []);
  return null;
}
