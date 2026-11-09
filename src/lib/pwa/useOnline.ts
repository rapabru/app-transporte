import { useSyncExternalStore } from "react";

export function subscribeOnline(onChange: () => void): () => void {
  window.addEventListener("online", onChange);
  window.addEventListener("offline", onChange);
  return () => {
    window.removeEventListener("online", onChange);
    window.removeEventListener("offline", onChange);
  };
}

export const getOnlineSnapshot = (): boolean => navigator.onLine;

/** Server and first client render assume a connection, so hydration markup always matches. */
const getServerSnapshot = (): boolean => true;

/**
 * Whether the browser reports a network connection (`navigator.onLine`), updated live.
 * It only knows about the device's link, not whether the server is reachable: a downed server
 * still reads as online, and the service worker covers that case by answering from its cache.
 */
export function useOnline(): boolean {
  return useSyncExternalStore(subscribeOnline, getOnlineSnapshot, getServerSnapshot);
}
