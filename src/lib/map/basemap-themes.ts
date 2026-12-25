// The looks our own basemap can take. Each one is only colours and what to show from which zoom:
// basemap.ts turns it into a full style, over the same map file, fonts and icons.

import { type Flavor, namedFlavor } from "@protomaps/basemaps";
import type { LayerSpecification } from "maplibre-gl";

interface Palette {
  land: string;
  green: string;
  wood: string;
  /** Hospitals, schools, industry. */
  grounds: string;
  square: string;
  airport: string;
  water: string;
  building: string;
  /** Avenues and motorways, and their edge. */
  road: string;
  roadEdge: string;
  street: string;
  /** Tunnels, paths and service streets. */
  faint: string;
  rail: string;
  boundary: string;
  cityName: string;
  areaName: string;
  countryName: string;
  streetName: string;
  houseNumber: string;
  waterName: string;
  halo: string;
}

/** Changes to one layer of @protomaps/basemaps: `hide` drops it, the rest is merged over what it has. */
export interface LayerChange {
  hide?: true;
  minzoom?: number;
  maxzoom?: number;
  filter?: unknown;
  layout?: Record<string, unknown>;
  paint?: Record<string, unknown>;
}

export interface BasemapTheme {
  /** Where the few colours that no palette sets come from. */
  base: "white" | "dark";
  palette: Palette;
  /** Colours that part from the palette. */
  flavor?: Partial<Flavor>;
  /** By layer id. */
  layers?: Record<string, LayerChange>;
  /** Layers of its own, over all the rest. */
  extra?: LayerSpecification[];
  /** Names of the basemap keep off the stations that the app draws on top. */
  clearStations?: true;
  /** Edge for the lines and walks that the app draws on top, where the ground is too dark for some of them. */
  lineEdge?: string;
}

export function themeFlavor({ base, palette: p, flavor }: BasemapTheme): Flavor {
  return {
    ...namedFlavor(base),
    // The dark one brings shops and land cover, which need icons that the app does not serve.
    pois: undefined,
    landcover: undefined,
    background: p.land,
    earth: p.land,
    park_a: p.green,
    park_b: p.green,
    wood_a: p.wood,
    wood_b: p.wood,
    scrub_a: p.green,
    scrub_b: p.green,
    zoo: p.green,
    hospital: p.grounds,
    school: p.grounds,
    industrial: p.grounds,
    military: p.grounds,
    pedestrian: p.square,
    aerodrome: p.airport,
    runway: p.road,
    sand: p.land,
    beach: p.land,
    pier: p.land,
    water: p.water,
    buildings: p.building,
    other: p.faint,
    minor_service: p.faint,
    minor_a: p.street,
    minor_b: p.street,
    link: p.road,
    major: p.road,
    highway: p.road,
    minor_service_casing: p.land,
    minor_casing: p.land,
    link_casing: p.roadEdge,
    major_casing_early: p.roadEdge,
    major_casing_late: p.roadEdge,
    highway_casing_early: p.roadEdge,
    highway_casing_late: p.roadEdge,
    tunnel_other: p.faint,
    tunnel_minor: p.faint,
    tunnel_link: p.faint,
    tunnel_major: p.faint,
    tunnel_highway: p.faint,
    bridges_other: p.faint,
    bridges_minor: p.street,
    bridges_link: p.road,
    bridges_major: p.road,
    bridges_highway: p.road,
    bridges_other_casing: p.land,
    bridges_minor_casing: p.land,
    bridges_link_casing: p.roadEdge,
    bridges_major_casing: p.roadEdge,
    bridges_highway_casing: p.roadEdge,
    railway: p.rail,
    boundaries: p.boundary,
    roads_label_minor: p.streetName,
    roads_label_minor_halo: p.halo,
    roads_label_major: p.streetName,
    roads_label_major_halo: p.halo,
    ocean_label: p.waterName,
    subplace_label: p.areaName,
    subplace_label_halo: p.halo,
    city_label: p.cityName,
    city_label_halo: p.halo,
    state_label: p.areaName,
    state_label_halo: p.halo,
    country_label: p.countryName,
    address_label: p.houseNumber,
    address_label_halo: p.halo,
    ...flavor,
  };
}

/** The light greys of the public basemap (Positron), so the lines and the stops stand out just as much on both. */
const clasico: BasemapTheme = {
  base: "white",
  palette: {
    land: "#f2f3f0",
    green: "#e6e9e5",
    wood: "#dce0dc",
    grounds: "#eeeeea",
    square: "#f7f7f5",
    airport: "#eaeae6",
    water: "#c2c8ca",
    building: "#eaeae5",
    road: "#ffffff",
    roadEdge: "#d5d5d5",
    street: "#e4e4e3",
    faint: "#eaeaea",
    rail: "#d2d2d2",
    boundary: "#b3b3b3",
    cityName: "#000000",
    areaName: "#4d4d4d",
    countryName: "#333333",
    streetName: "#4a4a4a",
    houseNumber: "#808080",
    waterName: "#495e91",
    halo: "#ffffff",
  },
};

/** Font size by population: a city like Buenos Aires, a large town like Morón, the rest. */
const byPopulation = (city: number, town: number, rest: number) => [
  "case",
  [">=", ["get", "population_rank"], 12],
  city,
  [">=", ["get", "population_rank"], 9],
  town,
  rest,
];

/** Where a name goes, in ems, when its own place is taken: the first one free. */
const ASIDE = ["center", [0, 0], "top", [0, 0.7], "bottom", [0, -0.7], "left", [0.8, 0], "right", [-0.8, 0]];

/** Names that leave the front to the lines: smaller large towns, and any name moves aside for a station. */
const QUIET_NAMES = {
  places_locality: {
    layout: {
      "text-size": ["interpolate", ["linear"], ["zoom"], 6, byPopulation(14, 11, 10), 10, byPopulation(16, 12.5, 11), 15, byPopulation(17, 14, 12)],
      "text-variable-anchor-offset": [
        "case",
        [">=", ["get", "population_rank"], 12],
        // The middle of Buenos Aires is all stations: its name goes out to the river.
        ["literal", ["center", [0, 0], "left", [5.5, 0], "right", [-5.5, 0], "top", [0, 4], "bottom", [0, -4]]],
        ["literal", ASIDE],
      ],
    },
  },
  places_subplace: {
    minzoom: 12.5,
    layout: {
      "text-padding": 8,
      "text-size": ["interpolate", ["linear"], ["zoom"], 11, 8.5, 14, 11, 18, 15],
      "text-variable-anchor-offset": ASIDE,
    },
  },
  // Without the streams and storm drains that run underground: the map only tells them by their level, from zoom 14.
  water_waterway_label: {
    minzoom: 14,
    filter: ["all", ["in", "kind", "river", "stream"], ["any", ["!has", "layer"], [">=", "layer", 0]]],
  },
} satisfies Record<string, LayerChange>;

/**
 * Road shields that say whose the road is, "RN 3" or "RP 4", and can be read. The library writes the bare
 * number at 8 px; the background is the same icon, stretched to fit.
 */
const SHIELDS = {
  roads_shields: {
    layout: {
      "icon-image": "generic_shield-5char",
      "icon-text-fit": "both",
      "icon-text-fit-padding": [2, 5, 2, 5],
      "icon-size": 1,
      "text-field": ["concat", ["match", ["get", "network"], "AR:national", "RN ", "AR:provincial", "RP ", ""], ["get", "shield_text"]],
      "text-size": ["interpolate", ["linear"], ["zoom"], 9, 9.5, 14, 11],
      "symbol-spacing": 400,
    },
    // The icon is light grey in every style.
    paint: { "text-color": "#1e293b" },
  },
} satisfies Record<string, LayerChange>;

/** Light, from the app's own sky blue (sky-700, #0369a1): the water and the accents carry it, the land stays neutral. */
const marca: BasemapTheme = {
  base: "white",
  palette: {
    land: "#f5f5f3",
    green: "#e4ebe2",
    wood: "#dae4d9",
    grounds: "#eeefee",
    square: "#fafaf9",
    airport: "#e9edf0",
    water: "#b4e3f1",
    building: "#eaebeb",
    road: "#ffffff",
    roadEdge: "#c3d5e0",
    street: "#e6e8e9",
    faint: "#ebecec",
    rail: "#9db4c2",
    boundary: "#8fb0c4",
    cityName: "#0c4a6e",
    areaName: "#3f5b70",
    countryName: "#0c4a6e",
    streetName: "#4a5a68",
    houseNumber: "#64748b",
    waterName: "#075985",
    halo: "#ffffff",
  },
  layers: { ...QUIET_NAMES, ...SHIELDS },
  clearStations: true,
};

const RAILS: LayerChange = {
  // Without yards, sidings and lifted track. The subway is left to the app, which draws it line by line.
  filter: ["all", ["==", "kind", "rail"], ["in", "kind_detail", "rail", "light_rail", "narrow_gauge"], ["!has", "service"]],
  paint: {
    "line-dasharray": [1, 0],
    "line-opacity": 1,
    "line-width": ["interpolate", ["linear"], ["zoom"], 8, 0.6, 12, 1.4, 16, 2.2, 18, 3.5],
  },
};

const stationNames = (color: string, halo: string): LayerSpecification => ({
  id: "station_names",
  type: "symbol",
  source: "basemap",
  "source-layer": "pois",
  minzoom: 13,
  filter: ["==", ["get", "kind"], "station"],
  layout: {
    "text-field": ["coalesce", ["get", "name:es"], ["get", "name"]],
    "text-font": ["Noto Sans Medium"],
    "text-size": ["interpolate", ["linear"], ["zoom"], 13, 11, 17, 14],
    "text-max-width": 8,
    "text-variable-anchor": ["top", "bottom", "left", "right"],
    // Past the room that the station itself takes.
    "text-radial-offset": 1.3,
    "symbol-sort-key": ["get", "min_zoom"],
  },
  paint: { "text-color": color, "text-halo-color": halo, "text-halo-width": 1.5 },
});

/** Stations, tracks and avenues in front; small streets, buildings and lesser names nearly gone. */
const transporte: BasemapTheme = {
  base: "white",
  palette: {
    land: "#f7f7f5",
    green: "#edf1ea",
    wood: "#e7ece4",
    grounds: "#f3f3f1",
    square: "#f9f9f8",
    airport: "#ececeb",
    water: "#cfdde4",
    building: "#f2f2f0",
    road: "#d8dde2",
    roadEdge: "#c3cad2",
    street: "#eeeeec",
    faint: "#f1f1ef",
    rail: "#475569",
    boundary: "#b9c0c7",
    cityName: "#1e293b",
    areaName: "#7d8792",
    countryName: "#1e293b",
    streetName: "#3f4a57",
    houseNumber: "#8b95a1",
    waterName: "#4f6b7c",
    halo: "#ffffff",
  },
  flavor: { roads_label_minor: "#8b95a1", runway: "#e2e2e0" },
  layers: {
    ...QUIET_NAMES,
    ...SHIELDS,
    buildings: { minzoom: 15 },
    roads_rail: RAILS,
    roads_labels_minor: { minzoom: 16 },
    address_label: { hide: true },
    roads_oneway: { hide: true },
  },
  extra: [stationNames("#0f172a", "#ffffff")],
  clearStations: true,
};

/** Dark ground only: the panels of the app stay light. */
const noche: BasemapTheme = {
  base: "dark",
  palette: {
    land: "#1a212c",
    green: "#1b2a27",
    wood: "#1a2c27",
    grounds: "#1f2733",
    square: "#1f2733",
    airport: "#232c38",
    water: "#0c2d45",
    building: "#222a36",
    road: "#3a4658",
    roadEdge: "#1a212c",
    street: "#2a3442",
    faint: "#252e3b",
    rail: "#5b6b80",
    boundary: "#66788f",
    cityName: "#f1f5f9",
    areaName: "#b4c0cf",
    countryName: "#e2e8f0",
    streetName: "#c3cedb",
    houseNumber: "#94a3b8",
    waterName: "#8cc4e6",
    halo: "#1a212c",
  },
  layers: { ...QUIET_NAMES, ...SHIELDS },
  clearStations: true,
  lineEdge: "#e2e8f0",
};

export const BASEMAP_THEMES = { clasico, marca, transporte, noche } satisfies Record<string, BasemapTheme>;
export type BasemapName = keyof typeof BASEMAP_THEMES;

/** The look everyone gets unless they switch on the map. */
export const DEFAULT_BASEMAP: BasemapName = "noche";
/** What the switch on the map calls "normal". */
export const NORMAL_BASEMAP: BasemapName = "marca";
/** Where the switch keeps the choice on this device. */
export const BASEMAP_STORAGE_KEY = "mapa-estilo";

export function isBasemap(name: string | null): name is BasemapName {
  return name !== null && Object.hasOwn(BASEMAP_THEMES, name);
}

/** `?estilo=<name>` compares the looks; otherwise the choice kept on this device, then the default. */
export function basemapNamed(search: string, stored: string | null = null): BasemapName {
  const asked = new URLSearchParams(search).get("estilo");
  if (isBasemap(asked)) return asked;
  return isBasemap(stored) ? stored : DEFAULT_BASEMAP;
}
