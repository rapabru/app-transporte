"use client";

import { useEffect } from "react";
import { DEPARTURES_BASE } from "@/lib/data/departuresUrl";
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
    // The worker learns from its own URL where departures come from, so it can keep them offline too.
    const url = DEPARTURES_BASE ? `/sw.js?departures=${encodeURIComponent(DEPARTURES_BASE)}` : "/sw.js";
    navigator.serviceWorker.register(url, { scope: "/", updateViaCache: "none" }).catch(() => {});
  }, []);
  return null;
}
