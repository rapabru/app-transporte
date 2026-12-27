// What the map does when its basemap does not arrive.

import * as maplibregl from "maplibre-gl";
import type { StyleSpecification } from "maplibre-gl";
import { Protocol } from "pmtiles";
import { BASEMAP_SOURCE, OWN_BASEMAP_URL, withOverlays } from "./basemap";

// OpenFreeMap needs no API key. It is the basemap without NEXT_PUBLIC_FILES_URL, and the fallback with it.
export const MAP_STYLE = process.env.NEXT_PUBLIC_MAP_STYLE ?? "https://tiles.openfreemap.org/styles/positron";

const pmtiles = new Protocol();
if (OWN_BASEMAP_URL) maplibregl.addProtocol("pmtiles", pmtiles.tile);
/** Tiles of our own basemap that may fail before giving up on it: one can be bad luck. */
const MAX_FAILED_TILES = 3;

// Plain background, used when the base style cannot be fetched (offline, blocked): without any
// style the map never fires "load", and then no line or stop would be drawn at all.
const OFFLINE_STYLE: StyleSpecification = {
  version: 8,
  sources: {},
  layers: [{ id: "background", type: "background", paint: { "background-color": "#e5e7eb" } }],
};

/** Falls back to the public basemap, and without it to a plain background. Returns what undoes the listening. */
export function watchBasemap(map: maplibregl.Map, onOffline: () => void): () => void {
  let styleLoaded = false;
  let usingFallback = false;
  map.on("style.load", () => {
    styleLoaded = true;
  });
  let removed = false;
  let failedTiles = 0;
  let ownBasemap = OWN_BASEMAP_URL !== null;
  const leaveOwnBasemap = async (opened: boolean) => {
    ownBasemap = false;
    let next = OFFLINE_STYLE;
    try {
      const res = await fetch(MAP_STYLE);
      if (!res.ok) throw new Error(`${MAP_STYLE}: ${res.status}`);
      next = (await res.json()) as StyleSpecification;
    } catch {
      if (opened) {
        // Neither works: the parts of ours already seen are better than a plain background.
        ownBasemap = true;
        failedTiles = 0;
        return;
      }
      if (!removed) onOffline();
    }
    if (!removed) map.setStyle(withOverlays(next, map.getStyle()));
  };
  map.on("error", (e: maplibregl.ErrorEvent & { sourceId?: string; tile?: unknown }) => {
    if (ownBasemap && e.sourceId === BASEMAP_SOURCE) {
      // Without a connection the public basemap would fail too, and this one may still have some tiles.
      if (e.tile && (!navigator.onLine || ++failedTiles < MAX_FAILED_TILES)) return;
      void leaveOwnBasemap(!!e.tile);
      return;
    }
    // Tile and sprite failures after the style is up are not this case; only a style that never arrived is.
    if (styleLoaded || usingFallback) return;
    usingFallback = true;
    onOffline();
    map.setStyle(OFFLINE_STYLE);
  });
  const retryBasemap = () => {
    if (!ownBasemap) return;
    // The library remembers a part of the index that failed to load as failed forever.
    pmtiles.tiles.clear();
    failedTiles = 0;
    map.refreshTiles(BASEMAP_SOURCE);
  };
  window.addEventListener("online", retryBasemap);
  return () => {
    removed = true;
    window.removeEventListener("online", retryBasemap);
  };
}
