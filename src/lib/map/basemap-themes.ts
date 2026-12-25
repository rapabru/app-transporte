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
}

export function themeFlavor({ base, palette: p, flavor }: BasemapTheme): Flavor {
  return {
    ...namedFlavor(base),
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
    streetName: "#666666",
    houseNumber: "#808080",
    waterName: "#495e91",
    halo: "#ffffff",
  },
};

export const BASEMAP_THEMES = { clasico } satisfies Record<string, BasemapTheme>;
export type BasemapName = keyof typeof BASEMAP_THEMES;

/** The look everyone gets. */
export const DEFAULT_BASEMAP: BasemapName = "clasico";
