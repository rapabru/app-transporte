import { amba } from "../amba";
import type { RegionConnector, StaticFeed } from "../types";

// Provincial lines that run between La Plata and CABA. GTFS calls them buses; the app lists them under
// "interurbano". By agency in the sample feed, by the code of the line in the real one.
const INTERURBAN_AGENCIES = new Set(["costera-criolla", "mision-buenos-aires", "la-plata-129"]);
const INTERURBAN_LINES = new Set(["JNAMBA195"]);

// The bus lines of La Plata, Berisso and Ensenada in the City's feed: every municipal one of La Plata (JMLPLA…: 503
// or Este, 506, 520, Norte, Oeste, Sur) and the provincial and national ones with stops there. The 129 is not one of
// them: that feed cuts its branches short in Florencio Varela, though their names say "Term. Ómnibus La Plata".
const BUS_LINES = /^(JMLPLA.*|JPBSAS(202|214|215|273|275|307|418)|JNAMBA195)$/;

/** One of the City's feeds, which gtfs:fetch already downloads for AMBA, with only some of its lines. */
function fromAmba(id: string, line: RegExp): StaticFeed {
  const feed = amba.feeds.find((f) => f.id === id)!;
  return { ...feed, download: undefined, includeRoute: (route) => line.test(route.route_long_name ?? "") };
}

export const laplata: RegionConnector = {
  id: "laplata",
  label: "La Plata",
  center: [-57.95, -34.92],
  zoom: 12,
  // The Municipalidad de La Plata publishes no feed of its own.
  feeds: [fromAmba("colectivos", BUS_LINES), fromAmba("trenes", /^Roca \/ .*La Plata/)],
  sampleFeeds: [{ id: "sample", dir: "laplata/sample" }],
  attribution: amba.attribution,
  // Compared with the lines of the city in OpenStreetMap. Of the Este there are the branches 16, 61 and 80.
  // Short: with the dates of the timetable it has to fit in four lines on a phone.
  coverageNote: "Faltan la 129, la 508, la 518 y casi toda la Este (503).",
  classifyRoute: (route) =>
    (route.agency_id && INTERURBAN_AGENCIES.has(route.agency_id)) || INTERURBAN_LINES.has(route.route_long_name ?? "")
      ? "interurbano"
      : undefined,
  hasLiveFeed: () => false,
};
