import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseCsv } from "@/lib/gtfs/csv";
import { amba, fixCabaBusStopName } from "./index";

describe("fixCabaBusStopName", () => {
  it("restores the Ñ, the ordinal and PABELLÓN that the bus feed turned into '?'", () => {
    expect(fixCabaBusStopName("542 SAENZ PE?A ROQUE PRES. DIAGONAL NORTE AV.")).toBe("542 SAENZ PEÑA ROQUE PRES. DIAGONAL NORTE AV.");
    expect(fixCabaBusStopName("1? DE AGOSTO DE 1806 2751-2799")).toBe("1º DE AGOSTO DE 1806 2751-2799");
    expect(fixCabaBusStopName("1189 HUMBERTO 1?")).toBe("1189 HUMBERTO 1º");
    expect(fixCabaBusStopName("PABELL?N 3")).toBe("PABELLÓN 3");
    expect(fixCabaBusStopName("NU?EZ Y ESPA?A")).toBe("NUÑEZ Y ESPAÑA");
  });

  it("leaves clean names alone", () => {
    expect(fixCabaBusStopName("AVENIDA EVA PERÓN 1249-1299")).toBe("AVENIDA EVA PERÓN 1249-1299");
  });
});

// Every station and line of the City's feeds, which are not in git: these skip themselves without them.
const REPAIRED: Record<string, Record<string, string>> = {
  subte: {
    "Ana Diaz": "Ana Díaz",
    "Ana Maria Janer": "Ana María Janer",
    "Angel Gallardo": "Ángel Gallardo",
    Bolivar: "Bolívar",
    "Centro Civico": "Centro Cívico",
    "Congreso de Tucuman": "Congreso de Tucumán",
    Constitucion: "Constitución",
    Cordoba: "Córdoba",
    Echeverria: "Echeverría",
    "Entre Rios": "Entre Ríos",
    "Fernandez de la Cruz": "Fernández de la Cruz",
    "General San Martin": "General San Martín",
    Inclan: "Inclán",
    "Jose Hernandez": "José Hernández",
    "Jose Maria Moreno": "José María Moreno",
    Larrazabal: "Larrazábal",
    "Nicolas Descalzi": "Nicolás Descalzi",
    "Ntra. Sra. de Fatima": "Ntra. Sra. de Fátima",
    Peru: "Perú",
    Pueyrredon: "Pueyrredón",
    "Rio de Janeiro": "Río de Janeiro",
    "Saenz Peña": "Sáenz Peña",
    "San Jose": "San José",
    "San Jose de Flores": "San José de Flores",
    "Tronador - Villa Ortuzar": "Tronador - Villa Ortúzar",
    "angel Gallardo": "Ángel Gallardo",
  },
  trenes: {
    "Belgrano Sur / Buenos Aires - Gonzalez Catán": "Belgrano Sur / Buenos Aires - González Catán",
    "Belgrano Sur / Gonzalez Catán - 20 de Junio": "Belgrano Sur / González Catán - 20 de Junio",
    "Linea Mitre": "Línea Mitre",
    "Rio Lujan": "Río Luján",
    "San Martin": "San Martín",
  },
};

describe.each(Object.keys(REPAIRED))("the names of the real feed of %s", (id) => {
  const feed = amba.feeds.find((f) => f.id === id)!;
  const dir = join(process.cwd(), "data", "gtfs", feed.dir);

  it.skipIf(!existsSync(join(dir, "stops.txt")))("get their accents, and the others stay as they are", () => {
    const read = (file: string) => parseCsv(readFileSync(join(dir, file), "utf8"));
    const names = [
      ...read("stops.txt").filter((s) => (s.location_type || "0") <= "1").map((s) => s.stop_name),
      ...read("routes.txt").flatMap((r) => [r.route_short_name, r.route_long_name]),
    ];
    const changed = [...new Set(names)].filter((name) => feed.fixName!(name) !== name);
    expect(Object.fromEntries(changed.map((name) => [name, feed.fixName!(name)]))).toEqual(REPAIRED[id]);
  });
});
