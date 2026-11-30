"use client";

import { useEffect } from "react";
import { DEPARTURES_BASE } from "@/lib/data/departuresUrl";

/** Registers the offline service worker in production builds only (it would cache dev bundles). */
export default function ServiceWorker() {
  useEffect(() => {
    if (process.env.NODE_ENV === "production" && "serviceWorker" in navigator) {
      // "none": always revalidate sw.js itself, so a new cache policy reaches users on their next visit.
      // The worker learns from its own URL where departures come from, so it can keep them offline too.
      const url = DEPARTURES_BASE ? `/sw.js?departures=${encodeURIComponent(DEPARTURES_BASE)}` : "/sw.js";
      navigator.serviceWorker.register(url, { scope: "/", updateViaCache: "none" }).catch(() => {});
    }
  }, []);
  return null;
}
