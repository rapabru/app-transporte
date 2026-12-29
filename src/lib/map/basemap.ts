// Our own basemap: OpenStreetMap data cut by `npm run map:build`, in one PMTiles file that the
// browser reads by ranges. Fonts and icons are served by the app from public/basemap.

import { layers } from "@protomaps/basemaps";
import type { LayerSpecification, StyleSpecification } from "maplibre-gl";
import { FILES_BASE } from "@/lib/data/filesUrl";
import { BASEMAP_THEMES, type BasemapName, type BasemapTheme, DEFAULT_BASEMAP, themeFlavor } from "./basemap-themes";
// Written by `npm run map:upload` once the file is published.
import published from "./basemap.json";

export const BASEMAP_SOURCE = "basemap";
/** Commit of protomaps/basemaps-assets that public/basemap was copied from. */
const ASSETS = "/basemap/028c18f";

/** Null without NEXT_PUBLIC_FILES_URL: then the public basemap is used. */
export const OWN_BASEMAP_URL = FILES_BASE && `${FILES_BASE}/${published.file}`;

/** The layers of the library with a theme's changes, and the theme's own on top. */
function themeLayers(theme: BasemapTheme): LayerSpecification[] {
  const changed = layers(BASEMAP_SOURCE, themeFlavor(theme), { lang: "es" }).flatMap((layer) => {
    const { hide, layout, paint, ...rest } = theme.layers?.[layer.id] ?? {};
    if (hide) return [];
    const merged = { ...layer, ...rest } as LayerSpecification;
    if (layout) merged.layout = { ...layer.layout, ...layout };
    if (paint) merged.paint = { ...layer.paint, ...paint };
    return [merged];
  });
  return [...changed, ...(theme.extra ?? [])];
}

/** `origin` is the app's own: MapLibre only takes absolute URLs for fonts and icons. */
export function basemapStyle(mapUrl: string, origin: string, name: BasemapName = DEFAULT_BASEMAP): StyleSpecification {
  return {
    version: 8,
    glyphs: `${origin}${ASSETS}/fonts/{fontstack}/{range}.pbf`,
    sprite: `${origin}${ASSETS}/sprite`,
    sources: {
      [BASEMAP_SOURCE]: {
        type: "vector",
        url: `pmtiles://${mapUrl}`,
        attribution:
          '<a href="https://protomaps.com" target="_blank">Protomaps</a> <a href="https://www.openstreetmap.org/copyright" target="_blank">© OpenStreetMap</a> <a href="/licencias.txt" target="_blank">Licencias</a>',
      },
    },
    layers: themeLayers(BASEMAP_THEMES[name]),
  };
}

/** `next` with everything that `current` draws over our own basemap: the lines, the stops and their data. */
export function withOverlays(next: StyleSpecification, current: StyleSpecification | undefined): StyleSpecification {
  if (!current) return next;
  const sources = Object.entries(current.sources).filter(([id]) => id !== BASEMAP_SOURCE);
  const overlays = current.layers.filter((layer) => "source" in layer && layer.source !== BASEMAP_SOURCE);
  return { ...next, sources: { ...next.sources, ...Object.fromEntries(sources) }, layers: [...next.layers, ...overlays] };
}
