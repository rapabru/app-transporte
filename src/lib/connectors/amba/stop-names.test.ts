import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseCsv } from "@/lib/gtfs/csv";
import { createIndex, foldTerm, search, type SearchDoc } from "@/lib/search";
import { fixBusName, fixLostLetters, streetKey } from "./stop-names";
import streets from "./streets.json";

describe("fixLostLetters", () => {
  it("restores the Ñ, the ordinal and PABELLÓN that the bus feed turned into '?'", () => {
    expect(fixLostLetters("542 SAENZ PE?A ROQUE PRES. DIAGONAL NORTE AV.")).toBe("542 SAENZ PEÑA ROQUE PRES. DIAGONAL NORTE AV.");
    expect(fixLostLetters("1? DE AGOSTO DE 1806 2751-2799")).toBe("1º DE AGOSTO DE 1806 2751-2799");
    expect(fixLostLetters("PABELL?N 3")).toBe("PABELLÓN 3");
    expect(fixLostLetters("NU?EZ Y ESPA?A")).toBe("NUÑEZ Y ESPAÑA");
  });
});

describe("fixBusName", () => {
  it.each([
    // The stops of CABA whose street is in the City's list.
    ["821 GARAY JUAN DE AV.", "Av. Juan de Garay 821"],
    ["542 SAENZ PE?A ROQUE PRES. DIAGONAL NORTE AV.", "Av. Pres. Roque Sáenz Peña (Diagonal Norte) 542"],
    ["2510 PAZ GRAL. AV.", "Av. Gral. Paz 2510"],
    ["1189 HUMBERTO 1?", "1189 Humberto 1º"],
    ["585 PERGAMINO", "Pergamino 585"],
    ["2426 LA PAMPA", "La Pampa 2426"],
    // Not there: the order stays.
    ["1808 MARTINEZ ZUVIRIA GUSTAVO", "1808 Martinez Zuviria Gustavo"],
    // They start with a number, but not with that of a door.
    ["25 DE MAYO 518", "25 de Mayo 518"],
    ["12 DE OCTUBRE Y BELGRANO", "12 de Octubre y Belgrano"],
    ["AVENIDA JUAN B. JUSTO 3752-3800", "Avenida Juan B. Justo 3752-3800"],
    ["DIAGONAL 80_CALLE 116", "Diagonal 80 y Calle 116"],
    ["CALLE 116_CALLE 528BIS", "Calle 116 y Calle 528 bis"],
    ["CALLE 137 A Y CALLE 2", "Calle 137 A y Calle 2"],
    ["AVENIDA 66_CALLE 142.", "Avenida 66 y Calle 142"],
    ["AVENIDA DE LOS INCAS 1-99", "Avenida de los Incas 1-99"],
    ["GRANADEROS A CABALLO 20", "Granaderos a Caballo 20"],
    ["RIVADAVIA E HIPÓLITO YRIGOYEN", "Rivadavia e Hipólito Yrigoyen"],
    ["PTE.NICOLÁS AVELLANEDA Y J. B. ALBERDI", "Pte. Nicolás Avellaneda y J. B. Alberdi"],
    ["JUAN XXIII Y O'HIGGINS", "Juan XXIII y O'Higgins"],
    ["AVENIDA TENIENTE GENERAL JUAN DOMINGO PERÓN 1400-!", "Avenida Teniente General Juan Domingo Perón 1400-…"],
    ["Av. Alvear y Sgto. Cruz", "Av. Alvear y Sgto. Cruz"],
  ])("%s", (raw, name) => {
    expect(fixBusName(raw)).toBe(name);
  });

  it("names the lines of La Plata and leaves the codes that the app reads", () => {
    expect(["NORTE11", "OE16V", "SUR10", "503R16", "60C", "57ENIE", "JNAMBA060", "JMLPLANORTE"].map(fixBusName)).toEqual([
      "Norte 11",
      "Oeste 16V",
      "Sur 10",
      "503R16",
      "60C",
      "57ENIE",
      "JNAMBA060",
      "JMLPLANORTE",
    ]);
  });

  it("keeps in every street the words of the feed, so that a search in the old order finds it", () => {
    for (const [key, name] of Object.entries(streets)) {
      expect(foldTerm(streetKey(name)).split(" ").sort(), name).toEqual(foldTerm(key).split(" ").sort());
    }
    const doc: SearchDoc = { id: "1", kind: "stop", name: fixBusName("821 GARAY JUAN DE AV."), detail: "", modes: ["colectivo"] };
    const index = createIndex([doc]);
    for (const query of ["821 garay juan de av", "juan de garay 821", "av garay"]) expect(search(index, query)).toHaveLength(1);
  });

  // The real feed is not in git: this skips itself without it.
  const path = join(process.cwd(), "data", "gtfs", "amba", "colectivos", "stops.txt");
  it.skipIf(!existsSync(path))("reads every stop of the real feed", () => {
    const raw = parseCsv(readFileSync(path, "utf8")).map((stop) => stop.stop_name);
    const names = raw.map(fixBusName);
    expect(raw).toHaveLength(43_594);
    // The number went to the end: the street is in the City's list.
    expect(names.filter((name, i) => /^\d+ /.test(raw[i]) && !/^\d+ /.test(name)).length).toBe(8_178);
    expect(names.filter((name) => /[_!?]|\s\s|^\s|\s$/.test(name))).toEqual([]);
    // Nothing is left in capitals but codes, initials and acronyms.
    const shouting = new Set(names.flatMap((name) => name.match(/(?<![\p{L}\d.])\p{Lu}{4,}(?![\p{L}\d])/gu) ?? []));
    expect([...shouting].sort()).toEqual(["UNNOBA", "XXIII"]);
    // Naming them again changes nothing.
    expect(names.filter((name) => /\p{Ll}/u.test(name) && fixBusName(name) !== name)).toEqual([]);
  });
});
