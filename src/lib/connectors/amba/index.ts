import { repairAccents } from "@/lib/text/accents";
import type { RegionConnector } from "../types";
import { fixBusName } from "./stop-names";

// Open data of the City of Buenos Aires (data.buenosaires.gob.ar). Every feed is old
// (colectivos: 28/09-31/12/2019, trenes: 01/02-30/04/2020, subte: until 31/12/2021), so their
// week pattern is projected onto today's dates and the app flags the timetable as approximate.
const CDN = "https://cdn.buenosaires.gob.ar/datosabiertos/datasets";
const PORTAL = `${CDN}/transporte-y-obras-publicas`;

export const amba: RegionConnector = {
  id: "amba",
  label: "CABA / AMBA",
  center: [-58.4, -34.62],
  zoom: 11,
  feeds: [
    {
      id: "colectivos",
      dir: "amba/colectivos",
      download: `${PORTAL}/colectivos-gtfs/colectivos-gtfs.zip`,
      upstream: "https://data.buenosaires.gob.ar/dataset/colectivos-gtfs",
      expiredCalendar: "project",
      fixName: fixBusName,
    },
    {
      id: "trenes",
      dir: "amba/trenes",
      download: `${PORTAL}/trenes-gtfs/trenes-gtfs.zip`,
      upstream: "https://data.buenosaires.gob.ar/dataset/trenes-gtfs",
      expiredCalendar: "project",
      fixName: repairAccents,
    },
    {
      // Subte and Premetro (SBASE). Service comes from frequencies.txt.
      id: "subte",
      dir: "amba/subte",
      download: `${CDN}/sbase/subte-gtfs/subte-gtfs-zip.zip`,
      upstream: "https://data.buenosaires.gob.ar/dataset/subte-gtfs",
      expiredCalendar: "project",
      fixName: repairAccents,
    },
  ],
  sampleFeeds: [
    {
      id: "sample",
      dir: "amba/sample",
      // Live data requires client_id/client_secret from the BA Transporte API.
      upstream: "https://apitransporte.buenosaires.gob.ar",
    },
  ],
  attribution: "Horarios: datos abiertos del Gobierno de la Ciudad de Buenos Aires",
  // Subte and city colectivos have GTFS-RT through the BA Transporte API.
  hasLiveFeed: (route) => route.route_type === "1" || route.route_type === "3",
};
