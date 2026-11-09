"use client";

import { useEffect } from "react";

/** Registers the offline service worker in production builds only (it would cache dev bundles). */
export default function ServiceWorker() {
  useEffect(() => {
    if (process.env.NODE_ENV === "production" && "serviceWorker" in navigator) {
      // "none": always revalidate sw.js itself, so a new cache policy reaches users on their next visit.
      navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" }).catch(() => {});
    }
  }, []);
  return null;
}
