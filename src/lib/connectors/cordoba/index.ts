import type { RegionConnector } from "../types";

export const cordoba: RegionConnector = {
  id: "cordoba",
  label: "Córdoba",
  center: [-64.19, -31.41],
  zoom: 12,
  // No published feed with a timetable yet: ask the Municipalidad de Córdoba / TAMSE. `npm run cordoba:build` writes this one, which is committed.
  feeds: [{ id: "osm", dir: "cordoba/osm", noTimetable: true }],
  sampleFeeds: [{ id: "sample", dir: "cordoba/sample" }],
  attribution: "Recorridos y paradas: © colaboradores de OpenStreetMap (ODbL)",
  coverageNote: "Solo recorridos y paradas de la ciudad, sin horarios cargados. No se pueden planear viajes.",
  hasLiveFeed: () => false,
};
