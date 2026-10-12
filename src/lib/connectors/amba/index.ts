import type { RegionConnector } from "../types";

export const amba: RegionConnector = {
  id: "amba",
  label: "CABA / AMBA",
  center: [-58.4, -34.62],
  zoom: 11,
  feeds: [
    {
      id: "sample",
      dir: "amba/sample",
      // Requires client_id/client_secret from the BA Transporte API.
      upstream: "https://apitransporte.buenosaires.gob.ar",
    },
  ],
  // Subte and city colectivos have GTFS-RT through the BA Transporte API.
  hasLiveFeed: (route) => route.route_type === "1" || route.route_type === "3",
};
