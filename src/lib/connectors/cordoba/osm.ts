// The bus and trolleybus lines of the city of Córdoba, out of OpenStreetMap (ODbL). There is no public feed with
// their timetable, so what comes out is a GTFS that only says which stops each line makes, in which order.

export interface OsmElement {
  type: "node" | "way" | "relation";
  id: number;
  tags?: Record<string, string>;
  lat?: number;
  lon?: number;
  geometry?: { lat: number; lon: number }[];
  members?: { type: string; ref: number; role: string }[];
}

const NETWORK = "Transporte público de Córdoba";

/** What to ask Overpass for: the lines of the city, with the drawing of their ways and their stops. */
export const OVERPASS_QUERY = `[out:json][timeout:170];
relation["type"="route"]["route"~"^(bus|trolleybus)$"]["network"="${NETWORK}"](-31.52,-64.30,-31.30,-64.05)->.r;
.r out body;
way(r.r); out geom qt;
node(r.r); out body qt;`;

type Point = [lon: number, lat: number];
const metres = (a: Point, b: Point) => Math.hypot((a[0] - b[0]) * 95_000, (a[1] - b[1]) * 111_320);

/** The ways of a line one after the other, each turned the way it is travelled. `gaps` counts the ends that do not meet. */
export function joinWays(ways: Point[][]): { line: Point[]; gaps: number } {
  const line: Point[] = [];
  let gaps = 0;
  ways.forEach((way, i) => {
    let end = line.at(-1);
    if (!end) {
      // The first one has nothing before it: the next one says which end it leaves by.
      const next = ways[i + 1];
      const leaves = (p: Point) => (next ? Math.min(metres(p, next[0]), metres(p, next.at(-1)!)) : 0);
      line.push(...(leaves(way[0]) < leaves(way.at(-1)!) ? way.toReversed() : way));
      return;
    }
    const forward = metres(end, way[0]) <= metres(end, way.at(-1)!);
    const turned = forward ? way : way.toReversed();
    if (metres(end, turned[0]) > 30) gaps++;
    for (const point of turned) {
      end = line.at(-1)!;
      if (point[0] !== end[0] || point[1] !== end[1]) line.push(point);
    }
  });
  return { line, gaps };
}

const csv = (rows: (string | number)[][]) =>
  rows.map((row) => row.map((v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v)).join(",")).join("\n") + "\n";
const slug = (text: string) => text.normalize("NFD").replace(/[^\w ]/g, "").trim().toLowerCase().replace(/\s+/g, "-");

export interface OsmGtfs {
  /** File name without its extension -> its text. */
  files: Record<string, string>;
  lines: number;
  trips: number;
  stops: number;
  gaps: number;
  /** Relations left out: no line number, or less than two stops. */
  skipped: string[];
}

export function osmToGtfs(elements: OsmElement[]): OsmGtfs {
  const nodes = new Map(elements.filter((e) => e.type === "node").map((e) => [e.id, e]));
  const ways = new Map(elements.filter((e) => e.type === "way").map((e) => [e.id, e]));
  const relations = elements.filter((e) => e.type === "relation" && e.tags?.network === NETWORK).sort((a, b) => a.id - b.id);

  const agencies = new Map<string, string>();
  const routes = new Map<string, (string | number)[]>();
  const stops = new Map<number, (string | number)[]>();
  const trips: (string | number)[][] = [];
  const stopTimes: (string | number)[][] = [];
  const shapes: (string | number)[][] = [];
  const skipped: string[] = [];
  let gaps = 0;

  // Both ways of a line are relations of their own; the way out goes first and names the line.
  const isBack = (r: OsmElement) => /\bvuelta$/i.test(r.tags?.name ?? "");
  for (const relation of [...relations.filter((r) => !isBack(r)), ...relations.filter(isBack)]) {
    const { ref, operator = "Sin datos", from = "", to = "", colour = "", route } = relation.tags!;
    const calls = relation.members!.filter((m) => m.type === "node" && m.role.startsWith("platform") && nodes.has(m.ref));
    if (!ref || calls.length < 2) {
      skipped.push(relation.tags!.name ?? String(relation.id));
      continue;
    }
    agencies.set(slug(operator), operator);
    if (!routes.has(ref)) {
      routes.set(ref, [slug(ref), slug(operator), ref, [from, to].filter(Boolean).join(" - "), route === "trolleybus" ? 11 : 3, colour.replace("#", ""), "ffffff"]);
    }
    trips.push([slug(ref), "sin-horario", relation.id, to && `a ${to}`, isBack(relation) ? 1 : 0, relation.id]);
    calls.forEach((call, i) => {
      const node = nodes.get(call.ref)!;
      stops.set(node.id, [node.id, node.tags?.name ?? "Parada sin nombre", node.lat!, node.lon!]);
      // Not a time: GTFS asks for one, and the region is read with `noTimetable`.
      stopTimes.push([relation.id, "00:00:00", "00:00:00", node.id, i + 1]);
    });
    const drawn = relation.members!.filter((m) => m.type === "way" && m.role === "" && ways.has(m.ref));
    const joined = joinWays(drawn.map((m) => ways.get(m.ref)!.geometry!.map(({ lon, lat }): Point => [lon, lat])));
    gaps += joined.gaps;
    joined.line.forEach(([lon, lat], i) => shapes.push([relation.id, lat, lon, i + 1]));
  }

  return {
    files: {
      agency: csv([["agency_id", "agency_name", "agency_url", "agency_timezone"], ...[...agencies].map(([id, name]) => [id, name, "https://www.openstreetmap.org/copyright", "America/Argentina/Cordoba"])]),
      routes: csv([["route_id", "agency_id", "route_short_name", "route_long_name", "route_type", "route_color", "route_text_color"], ...routes.values()]),
      stops: csv([["stop_id", "stop_name", "stop_lat", "stop_lon"], ...stops.values()]),
      trips: csv([["route_id", "service_id", "trip_id", "trip_headsign", "direction_id", "shape_id"], ...trips]),
      stop_times: csv([["trip_id", "arrival_time", "departure_time", "stop_id", "stop_sequence"], ...stopTimes]),
      calendar: csv([["service_id", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday", "start_date", "end_date"], ["sin-horario", 0, 0, 0, 0, 0, 0, 0, "20260101", "20991231"]]),
      shapes: csv([["shape_id", "shape_pt_lat", "shape_pt_lon", "shape_pt_sequence"], ...shapes]),
    },
    lines: routes.size,
    trips: trips.length,
    stops: stops.size,
    gaps,
    skipped,
  };
}
