import type { RegionConnector } from "../types";

// Provincial lines that run between La Plata and CABA. GTFS calls them buses;
// the app lists them under "interurbano".
const INTERURBAN_AGENCIES = new Set(["costera-criolla", "mision-buenos-aires", "la-plata-129"]);

export const laplata: RegionConnector = {
  id: "laplata",
  label: "La Plata",
  center: [-57.95, -34.92],
  zoom: 12,
  feeds: [{ id: "sample", dir: "laplata/sample" }],
  classifyRoute: (route) =>
    route.agency_id && INTERURBAN_AGENCIES.has(route.agency_id) ? "interurbano" : undefined,
  hasLiveFeed: () => false,
};
