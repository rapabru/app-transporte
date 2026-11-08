"use client";

import { useEffect } from "react";

/** Registers the offline service worker in production builds only (it would cache dev bundles). */
export default function ServiceWorker() {
  useEffect(() => {
    if (process.env.NODE_ENV === "production" && "serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    }
  }, []);
  return null;
}
