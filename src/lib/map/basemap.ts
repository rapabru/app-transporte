// Our own basemap: OpenStreetMap data cut by `npm run map:build`, in one PMTiles file that the
// browser reads by ranges. Fonts and icons are served by the app from public/basemap.

import { type Flavor, layers, namedFlavor } from "@protomaps/basemaps";
import type { StyleSpecification } from "maplibre-gl";
import { FILES_BASE } from "@/lib/data/filesUrl";
// Written by `npm run map:upload` once the file is published.
import published from "./basemap.json";

export const BASEMAP_SOURCE = "basemap";
/** Commit of protomaps/basemaps-assets that public/basemap was copied from. */
const ASSETS = "/basemap/028c18f";

/** Null without NEXT_PUBLIC_FILES_URL: then the public basemap is used. */
export const OWN_BASEMAP_URL = FILES_BASE && `${FILES_BASE}/${published.file}`;

const LAND = "#f2f3f0";
const GREEN = "#e6e9e5";
const EDGE = "#d5d5d5";
const MINOR = "#e4e4e3";
const ROAD = "#ffffff";

/** The light greys of the public basemap (Positron), so the lines and the stops stand out just as much on both. */
const FLAVOR: Flavor = {
  ...namedFlavor("white"),
  background: LAND,
  earth: LAND,
  park_a: GREEN,
  park_b: GREEN,
  wood_a: "#dce0dc",
  wood_b: "#dce0dc",
  scrub_a: GREEN,
  scrub_b: GREEN,
  zoo: GREEN,
  hospital: "#eeeeea",
  school: "#eeeeea",
  industrial: "#eeeeea",
  military: "#eeeeea",
  pedestrian: "#f7f7f5",
  aerodrome: "#eaeae6",
  runway: ROAD,
  sand: LAND,
  beach: LAND,
  pier: LAND,
  water: "#c2c8ca",
  buildings: "#eaeae5",
  other: "#eaeaea",
  minor_service: "#eaeaea",
  minor_a: MINOR,
  minor_b: MINOR,
  link: ROAD,
  major: ROAD,
  highway: ROAD,
  minor_service_casing: LAND,
  minor_casing: LAND,
  link_casing: EDGE,
  major_casing_early: EDGE,
  major_casing_late: EDGE,
  highway_casing_early: EDGE,
  highway_casing_late: EDGE,
  tunnel_other: "#eaeaea",
  tunnel_minor: "#eaeaea",
  tunnel_link: "#eaeaea",
  tunnel_major: "#eaeaea",
  tunnel_highway: "#eaeaea",
  bridges_other: "#eaeaea",
  bridges_minor: MINOR,
  bridges_link: ROAD,
  bridges_major: ROAD,
  bridges_highway: ROAD,
  bridges_other_casing: LAND,
  bridges_minor_casing: LAND,
  bridges_link_casing: EDGE,
  bridges_major_casing: EDGE,
  bridges_highway_casing: EDGE,
  railway: "#d2d2d2",
  boundaries: "#b3b3b3",
  roads_label_minor: "#666666",
  roads_label_minor_halo: "#ffffff",
  roads_label_major: "#666666",
  roads_label_major_halo: "#ffffff",
  ocean_label: "#495e91",
  subplace_label: "#4d4d4d",
  city_label: "#000000",
  state_label: "#4d4d4d",
  country_label: "#333333",
  address_label: "#808080",
};

/** `origin` is the app's own: MapLibre only takes absolute URLs for fonts and icons. */
export function basemapStyle(mapUrl: string, origin: string): StyleSpecification {
  return {
    version: 8,
    glyphs: `${origin}${ASSETS}/fonts/{fontstack}/{range}.pbf`,
    sprite: `${origin}${ASSETS}/sprite`,
    sources: {
      [BASEMAP_SOURCE]: {
        type: "vector",
        url: `pmtiles://${mapUrl}`,
        attribution:
          '<a href="https://protomaps.com" target="_blank">Protomaps</a> <a href="https://www.openstreetmap.org/copyright" target="_blank">© OpenStreetMap</a>',
      },
    },
    layers: layers(BASEMAP_SOURCE, FLAVOR, { lang: "es" }),
  };
}

/** `next` with everything that `current` draws over our own basemap: the lines, the stops and their data. */
export function withOverlays(next: StyleSpecification, current: StyleSpecification | undefined): StyleSpecification {
  if (!current) return next;
  const sources = Object.entries(current.sources).filter(([id]) => id !== BASEMAP_SOURCE);
  const overlays = current.layers.filter((layer) => "source" in layer && layer.source !== BASEMAP_SOURCE);
  return { ...next, sources: { ...next.sources, ...Object.fromEntries(sources) }, layers: [...next.layers, ...overlays] };
}
