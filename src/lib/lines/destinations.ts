// Where each departure goes, for the headsigns of the buses that do not say it well. It travels in
// network.json next to each line, so the departure files keep the headsigns as the feed writes them.

import { formatHeadsign } from "@/lib/display";
import type { Timetable } from "@/lib/gtfs/timetable";
import type { Route, Stop } from "@/lib/model/types";

/** "Expreso", "M-Expreso", "Ramal 4", "R2", "16", "B", and the colour some add: "3 (Verde)", "L (Roja)". */
const BRANCH = String.raw`(?:(?:\p{L}\s*-\s*)?expreso|ramal \p{L}?\d*|r\d|\d{1,3}|\p{L}\d?)(?:\s*\([^)]*\))?`;
/** Only where something sets the branch apart from the place: "F - Calzada", "Ramal 2: a Olivos", "3 hasta Constitución". */
const BRANCH_FIRST = new RegExp(String.raw`^(?:a )?${BRANCH}(?:\s*[-:]\s*|\s+(?=(?:a|hacia|hasta)\s))`, "iu");
/** "Expreso x Autop. - Pza. Constitución": the place comes last. */
const EXPRESS_VIA = /^(?:a )?(?:\p{L}\s*-\s*)?expreso x .*?-\s*(?=[^-]+$)/iu;
const COLOUR_LAST = /\s*\((?:amarill|azul|blanc|negr|roj|verde)[ao]?\)$/i;

/** The place a bus headsign names, or null when it only names the branch or the way it goes. */
export function namedPlace(headsign: string): string | null {
  const text = headsign.replace(/\s+/g, " ").trim();
  // The name is then the branch's, the same in both directions: "a Acassuso - IDA" and "a Acassuso - VUELTA".
  if (/\b(?:ida|vuelta)$/i.test(text)) return null;
  const rest = text.replace(EXPRESS_VIA, "a ").replace(BRANCH_FIRST, "");
  if (rest === text && !/^(?:a|hacia|hasta)\s/i.test(text)) return null;
  const place = rest.replace(/^(?:(?:a|hacia|hasta)\s+)+/i, "").replace(/[\s-]+$/, "").replace(COLOUR_LAST, "");
  return /^(?:x\s|expreso\b|semir[aá]pido\b)/i.test(place) ? null : place;
}

/** Per line, what to show for the headsigns that are not shown as they come. */
export function lineDestinations(tt: Timetable, routes: readonly Route[], stops: readonly Stop[]): Map<string, Record<string, string>> {
  const lastStop = new Int32Array(tt.trips.length).fill(-1);
  for (let r = 0; r < tt.rowCount; r++) {
    const trip = tt.rowTrip.get(r);
    if (tt.rowSequence.get(r) === tt.lastSequence[trip]) lastStop[trip] = tt.rowStop.get(r);
  }
  /** Line -> headsign -> last stop -> trips that end there. */
  const ends = new Map(routes.map((route) => [route.id, new Map<string, Map<number, number>>()]));
  tt.trips.forEach(({ routeId, headsign }, t) => {
    const ofLine = ends.get(routeId);
    if (!ofLine || lastStop[t] < 0) return;
    let trips = ofLine.get(headsign);
    if (!trips) ofLine.set(headsign, (trips = new Map()));
    trips.set(lastStop[t], (trips.get(lastStop[t]) ?? 0) + 1);
  });

  const result = new Map<string, Record<string, string>>();
  for (const { id, mode } of routes) {
    const isBus = mode === "colectivo" || mode === "interurbano";
    const shown: Record<string, string> = {};
    for (const [headsign, trips] of ends.get(id)!) {
      if (!isBus && headsign.trim()) continue;
      const [[mostCommon]] = [...trips].sort((a, b) => b[1] - a[1]);
      const text = `a ${namedPlace(headsign) ?? stops[mostCommon].name}`;
      if (text !== formatHeadsign(headsign)) shown[headsign] = text;
    }
    if (Object.keys(shown).length > 0) result.set(id, shown);
  }
  return result;
}
