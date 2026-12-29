import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { timetableFromObjects } from "@/lib/gtfs/timetable";
import type { Mode, Route, Stop, Trip } from "@/lib/model/types";
import { lineDestinations, namedPlace } from "./destinations";

describe("namedPlace", () => {
  it.each([
    ["a Pque. Avellaneda", "Pque. Avellaneda"],
    ["a La Boca x Autop.", "La Boca x Autop."],
    ["a  Garín", "Garín"],
    ["a a Ciudadela ", "Ciudadela"],
    ["a Hasta Liniers x Piedrabuena", "Liniers x Piedrabuena"],
    ["F - Calzada", "Calzada"],
    ["A - a Olivos", "Olivos"],
    ["A - Retiro", "Retiro"],
    ["Ñ - Retiro", "Retiro"],
    ["C- Numancia", "Numancia"],
    ["a G - Pza. de Miserere", "Pza. de Miserere"],
    ["Ramal A1 - a Morris", "Morris"],
    ["Ramal 2: a Estación BsAs x Bº Golf", "Estación BsAs x Bº Golf"],
    ["R1 - SANTA ISABEL - Est. MERLO", "SANTA ISABEL - Est. MERLO"],
    ["3 (Verde) a Villa España", "Villa España"],
    ["2 hacia Berazategui", "Berazategui"],
    ["3 hasta Constitución", "Constitución"],
    ["C - Expreso a San Miguel", "San Miguel"],
    ["E-Expreso - Pra. Junta", "Pra. Junta"],
    ["M-Expreso x Autop. - Pza. Miserere", "Pza. Miserere"],
    ["a Expreso x Au. 25deMayo y AU1 - Pza Constitución", "Pza Constitución"],
    ["G - LOS TALAS (BLANCO)", "LOS TALAS"],
    ["Ramal 1 a PONTEVEDRA (MERLO)", "PONTEVEDRA (MERLO)"],
  ])("%s", (headsign, place) => expect(namedPlace(headsign)).toBe(place));

  it.each([
    "19 - IDA",
    "B X 64 (BLANCO) - IDA",
    "a Acassuso - VUELTA",
    "A - Retiro - IDA",
    "V.Union xEl Povenir-V.Insuperable-V.Scasso-VUELTA",
    "IDA",
    "B x 1 (ROJO)",
    "a Expreso x Autop.",
    "x Ruta 8 Palermo Pilar",
    "D - Semirápido Palermo - Av. Libertador",
    "",
  ])("%s names none", (headsign) => expect(namedPlace(headsign)).toBeNull());

  const trips = join(process.cwd(), "data", "gtfs", "amba", "colectivos", "trips.txt");
  it.skipIf(!existsSync(trips))("leaves no branch and no direction in any headsign of the real feed", () => {
    const [header, ...rows] = readFileSync(trips, "utf8").replace(/^\uFEFF/, "").split(/\r?\n/);
    expect(header.split(",")[3]).toBe("trip_headsign");
    const headsigns = [...new Set(rows.map((row) => /^[^,]*,[^,]*,[^,]*,(?:"([^"]*)"|([^,]*)),/.exec(row)).map((m) => m?.[1] ?? m?.[2] ?? ""))];
    expect(headsigns.length).toBeGreaterThan(1000);
    const places = headsigns.map(namedPlace).filter((place) => place !== null);
    expect(places.length).toBeGreaterThan(900);
    expect(places.filter((p) => /\b(?:ida|vuelta|ramal|hacia|hasta)\b|^(?:a|x|expreso) |^.{0,2}$|^\p{L}\d? ?- /iu.test(p))).toEqual([]);
  });
});

describe("lineDestinations", () => {
  const stop = (id: string, name: string): Stop => ({ id, name, region: "amba", lat: 0, lon: 0, modes: [], routeIds: [] });
  const stops = [stop("1", "Uno"), stop("2", "Dos"), stop("3", "Tres")];
  const route = (id: string, mode: Mode) => ({ id, mode }) as Route;
  const trip = (id: string, routeId: string, headsign: string): Trip => ({ id, routeId, headsign, serviceId: "s", directionId: 0 });
  const run = (tripId: string, ...ids: string[]) => ids.map((stopId, sequence) => ({ tripId, stopId, sequence, departure: sequence * 60 }));

  it("gives the last stop when the headsign names no place, and leaves out what already reads well", () => {
    const tt = timetableFromObjects(
      [trip("t1", "bus", "19 - IDA"), trip("t2", "bus", "19 - IDA"), trip("t3", "bus", "19 - IDA"), trip("t4", "bus", "F - Calzada"), trip("t5", "bus", "a Olivos"), trip("t6", "tren", "Ezeiza - IDA"), trip("t7", "tren", "")],
      [...run("t1", "1", "2"), ...run("t2", "1", "2", "3"), ...run("t3", "1", "3"), ...run("t4", "1", "2"), ...run("t5", "1", "2"), ...run("t6", "1", "2"), ...run("t7", "2", "1")],
      (id) => stops.findIndex((s) => s.id === id),
    );
    expect(Object.fromEntries(lineDestinations(tt, [route("bus", "colectivo"), route("tren", "tren"), route("sin viajes", "colectivo")], stops))).toEqual({
      bus: { "19 - IDA": "a Tres", "F - Calzada": "a Calzada" },
      tren: { "": "a Uno" },
    });
  });

  it("leaves the headsign alone when the last stop is not in the network", () => {
    const tt = timetableFromObjects([trip("t1", "bus", "19 - IDA")], run("t1", "1", "9"), (id) => stops.findIndex((s) => s.id === id));
    expect(lineDestinations(tt, [route("bus", "colectivo")], stops).size).toBe(0);
  });
});
