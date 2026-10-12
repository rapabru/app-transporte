// Generates small, GTFS-shaped sample feeds so the app runs without API
// credentials. Coordinates are approximate and the timetables are synthetic
// (fixed headways); replace with the real feeds once Phase 0 confirms them.
//
//   npm run gtfs:sample

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { formatGtfsTime, toCsv } from "../src/lib/gtfs/csv";

type Station = [name: string, lat: number, lon: number];

interface Line {
  agency: string;
  id: string;
  short: string;
  long: string;
  type: number;
  color: string;
  textColor?: string;
  stations: Station[];
  /** Minutes between consecutive stations. */
  hop: number;
  /** Headway in minutes on weekdays / weekends. */
  headway: [number, number];
  /** Service hours, "HH:MM". */
  span: [string, string];
}

interface Region {
  dir: string;
  agencies: [id: string, name: string, url: string][];
  lines: Line[];
}

const SUBTE_C: Station[] = [
  ["Constitución", -34.6276, -58.3815],
  ["San Juan", -34.6222, -58.3799],
  ["Independencia", -34.6181, -58.3802],
  ["Moreno", -34.6123, -58.3806],
  ["Avenida de Mayo", -34.609, -58.3808],
  ["Diagonal Norte", -34.6047, -58.3797],
  ["Lavalle", -34.6019, -58.3782],
  ["General San Martín", -34.5954, -58.3775],
  ["Retiro", -34.5916, -58.3745],
];

const SUBTE_A: Station[] = [
  ["Plaza de Mayo", -34.6088, -58.3711],
  ["Perú", -34.6086, -58.3741],
  ["Piedras", -34.6089, -58.379],
  ["Lima", -34.6091, -58.3822],
  ["Sáenz Peña", -34.6094, -58.3867],
  ["Congreso", -34.6092, -58.3926],
  ["Pasco", -34.6094, -58.3985],
  ["Plaza Miserere", -34.6096, -58.4069],
];

const ROCA_LA_PLATA: Station[] = [
  ["Constitución", -34.6276, -58.3815],
  ["Avellaneda", -34.6618, -58.3675],
  ["Bernal", -34.7091, -58.2802],
  ["Quilmes", -34.7243, -58.2585],
  ["Berazategui", -34.7646, -58.2108],
  ["Villa Elisa", -34.846, -58.079],
  ["City Bell", -34.868, -58.05],
  ["Tolosa", -34.899, -57.975],
  ["La Plata", -34.9076, -57.9443],
];

const REGIONS: Region[] = [
  {
    dir: "amba/sample",
    agencies: [
      ["emova", "Emova (Subte)", "https://emova.com.ar"],
      ["trenes-argentinos", "Trenes Argentinos", "https://www.argentina.gob.ar/transporte/trenes-argentinos"],
      ["colectivos-caba", "Colectivos CABA (ejemplo)", "https://www.buenosaires.gob.ar"],
    ],
    lines: [
      {
        agency: "emova", id: "SUBTE-A", short: "A", long: "Plaza de Mayo - San Pedrito", type: 1,
        color: "18cccc", stations: SUBTE_A, hop: 2, headway: [4, 7], span: ["05:30", "23:30"],
      },
      {
        agency: "emova", id: "SUBTE-C", short: "C", long: "Constitución - Retiro", type: 1,
        color: "233aa8", stations: SUBTE_C, hop: 2, headway: [4, 7], span: ["05:30", "23:30"],
      },
      {
        agency: "trenes-argentinos", id: "ROCA-LP", short: "Roca", long: "Constitución - La Plata", type: 2,
        color: "1e88e5", stations: ROCA_LA_PLATA, hop: 9, headway: [20, 30], span: ["04:30", "23:00"],
      },
      {
        agency: "colectivos-caba", id: "COL-EJEMPLO", short: "Ejemplo", long: "Retiro - Plaza Miserere (línea de ejemplo)",
        type: 3, color: "16a34a",
        stations: [
          ["Retiro", -34.5916, -58.3745],
          ["Lavalle", -34.6019, -58.3782],
          ["Congreso", -34.6092, -58.3926],
          ["Plaza Miserere", -34.6096, -58.4069],
        ],
        hop: 6, headway: [8, 15], span: ["00:00", "23:59"],
      },
    ],
  },
  {
    dir: "laplata/sample",
    agencies: [
      ["trenes-argentinos", "Trenes Argentinos", "https://www.argentina.gob.ar/transporte/trenes-argentinos"],
      ["costera-criolla", "Costera Criolla", "https://www.lacosteracriolla.com.ar"],
      ["mision-buenos-aires", "Misión Buenos Aires", "https://www.gba.gob.ar"],
      ["lineas-locales", "Líneas locales La Plata (ejemplo)", "https://www.laplata.gob.ar"],
    ],
    lines: [
      {
        agency: "trenes-argentinos", id: "ROCA-LP", short: "Roca", long: "La Plata - Constitución", type: 2,
        color: "1e88e5", stations: [...ROCA_LA_PLATA].reverse(), hop: 9, headway: [20, 30], span: ["04:00", "22:30"],
      },
      {
        agency: "trenes-argentinos", id: "TREN-UNIV", short: "Universitario", long: "Tren Universitario", type: 2,
        color: "7c3aed",
        stations: [
          ["La Plata", -34.9076, -57.9443],
          ["Diagonal 73", -34.9135, -57.9375],
          ["Policlínico", -34.92, -57.93],
          ["Facultades", -34.9045, -57.9345],
        ],
        hop: 4, headway: [30, 60], span: ["07:00", "21:00"],
      },
      {
        agency: "costera-criolla", id: "COSTERA", short: "Costera", long: "La Plata - Constitución (Autopista)", type: 3,
        color: "dc2626",
        stations: [
          ["Terminal La Plata", -34.9086, -57.9523],
          ["City Bell (Camino Belgrano)", -34.865, -58.06],
          ["Constitución", -34.6276, -58.3815],
        ],
        hop: 30, headway: [15, 30], span: ["04:00", "23:30"],
      },
      {
        agency: "mision-buenos-aires", id: "195", short: "195", long: "La Plata - Retiro (Misión Buenos Aires)", type: 3,
        color: "ea580c",
        stations: [
          ["Terminal La Plata", -34.9086, -57.9523],
          ["Constitución", -34.6276, -58.3815],
          ["Retiro", -34.5916, -58.3745],
        ],
        hop: 35, headway: [20, 40], span: ["04:30", "23:00"],
      },
      {
        agency: "lineas-locales", id: "OESTE", short: "Oeste", long: "Terminal - Plaza Moreno (ejemplo)", type: 3,
        color: "0d9488",
        stations: [
          ["Terminal La Plata", -34.9086, -57.9523],
          ["Plaza San Martín", -34.9146, -57.9502],
          ["Plaza Moreno", -34.9214, -57.9545],
        ],
        hop: 5, headway: [10, 20], span: ["05:00", "23:59"],
      },
    ],
  },
  {
    dir: "cordoba/sample",
    agencies: [
      ["trenes-argentinos", "Trenes Argentinos", "https://www.argentina.gob.ar/transporte/trenes-argentinos"],
      ["tamse", "TAMSE", "https://www.cordoba.gob.ar"],
      ["urbano-cba", "Colectivos urbanos Córdoba (ejemplo)", "https://www.cordoba.gob.ar"],
    ],
    lines: [
      {
        agency: "trenes-argentinos", id: "SIERRAS", short: "Tren de las Sierras", long: "Alta Córdoba - Cosquín", type: 2,
        color: "854d0e",
        stations: [
          ["Alta Córdoba", -31.387, -64.182],
          ["Rodríguez del Busto", -31.355, -64.22],
          ["La Calera", -31.345, -64.335],
          ["Bialet Massé", -31.315, -64.462],
          ["Cosquín", -31.244, -64.466],
        ],
        hop: 30, headway: [180, 240], span: ["07:00", "19:00"],
      },
      {
        agency: "tamse", id: "TROLE-A", short: "Trole A", long: "Trolebús A (ejemplo)", type: 11,
        color: "ca8a04", textColor: "000000",
        stations: [
          ["Plaza San Martín", -31.4167, -64.1836],
          ["Patio Olmos", -31.4196, -64.1888],
          ["Ciudad Universitaria", -31.4385, -64.1925],
        ],
        hop: 6, headway: [12, 20], span: ["05:30", "23:30"],
      },
      {
        agency: "urbano-cba", id: "COL-10", short: "10", long: "Centro - Alta Córdoba (ejemplo)", type: 3,
        color: "2563eb",
        stations: [
          ["Plaza San Martín", -31.4167, -64.1836],
          ["Terminal de Ómnibus", -31.4245, -64.1755],
          ["Alta Córdoba", -31.387, -64.182],
        ],
        hop: 8, headway: [10, 20], span: ["05:00", "23:59"],
      },
    ],
  },
];

const slug = (s: string) =>
  s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

const toMinutes = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
};

function buildRegion(region: Region, outDir: string) {
  const stops = new Map<string, Station>();
  const routes: (string | number)[][] = [];
  const trips: (string | number)[][] = [];
  const stopTimes: (string | number)[][] = [];

  for (const line of region.lines) {
    routes.push([line.id, line.agency, line.short, line.long, line.type, line.color, line.textColor ?? "ffffff"]);
    for (const s of line.stations) stops.set(slug(s[0]), s);

    for (const [serviceId, headway] of [["LAB", line.headway[0]], ["FDS", line.headway[1]]] as const) {
      for (const direction of [0, 1] as const) {
        const seq = direction === 0 ? line.stations : [...line.stations].reverse();
        const headsign = seq[seq.length - 1][0];
        const [first, last] = line.span.map(toMinutes);
        for (let start = first, n = 0; start <= last; start += headway, n++) {
          const tripId = `${line.id}-${serviceId}-${direction}-${n}`;
          trips.push([line.id, serviceId, tripId, headsign, direction]);
          seq.forEach((s, i) => {
            const t = formatGtfsTime((start + i * line.hop) * 60);
            stopTimes.push([tripId, t, t, slug(s[0]), i + 1]);
          });
        }
      }
    }
  }

  mkdirSync(outDir, { recursive: true });
  const write = (name: string, header: string[], rows: (string | number)[][]) =>
    writeFileSync(join(outDir, `${name}.txt`), toCsv(header, rows));

  write("agency", ["agency_id", "agency_name", "agency_url", "agency_timezone", "agency_lang"],
    region.agencies.map(([id, name, url]) => [id, name, url, "America/Argentina/Buenos_Aires", "es"]));
  write("routes", ["route_id", "agency_id", "route_short_name", "route_long_name", "route_type", "route_color", "route_text_color"], routes);
  write("stops", ["stop_id", "stop_name", "stop_lat", "stop_lon", "location_type"],
    [...stops].map(([id, [name, lat, lon]]) => [id, name, lat, lon, 0]));
  write("trips", ["route_id", "service_id", "trip_id", "trip_headsign", "direction_id"], trips);
  write("stop_times", ["trip_id", "arrival_time", "departure_time", "stop_id", "stop_sequence"], stopTimes);
  write("calendar", ["service_id", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday", "start_date", "end_date"], [
    ["LAB", 1, 1, 1, 1, 1, 0, 0, "20260101", "20271231"],
    ["FDS", 0, 0, 0, 0, 0, 1, 1, "20260101", "20271231"],
  ]);
  return { stops: stops.size, trips: trips.length, stopTimes: stopTimes.length };
}

const root = join(process.cwd(), "data", "gtfs");
for (const region of REGIONS) {
  const stats = buildRegion(region, join(root, region.dir));
  console.log(`${region.dir}: ${stats.stops} stops, ${stats.trips} trips, ${stats.stopTimes} stop_times`);
}
