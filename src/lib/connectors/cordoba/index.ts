import type { RegionConnector } from "../types";

export const cordoba: RegionConnector = {
  id: "cordoba",
  label: "Córdoba",
  center: [-64.19, -31.41],
  zoom: 12,
  // No published feed yet: ask the Municipalidad de Córdoba / TAMSE.
  feeds: [],
  sampleFeeds: [{ id: "sample", dir: "cordoba/sample" }],
  hasLiveFeed: () => false,
};
