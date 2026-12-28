import { describe, expect, it } from "vitest";
import { directionName, districtOf, formatHeadsign, lineCode, lineName, lineRoute, uniqueBy } from "./display";

describe("formatHeadsign", () => {
  it("adds the 'a' only when the feed did not", () => {
    expect(formatHeadsign("La Plata")).toBe("a La Plata");
    expect(formatHeadsign("a Est. Lanus")).toBe("a Est. Lanus");
    expect(formatHeadsign("A Pque. Avellaneda")).toBe("A Pque. Avellaneda");
    expect(formatHeadsign("Alejandro Korn")).toBe("a Alejandro Korn");
    expect(formatHeadsign("  ")).toBe("");
  });
});

describe("directionName", () => {
  it.each([
    ["a Pque. Avellaneda", "colectivo", "a Pque. Avellaneda"],
    ["A - a Olivos", "colectivo", "a Olivos"],
    ["Ramal A - IDA", "colectivo", "a ÚLTIMA"],
    ["B x 1 (ROJO)", "colectivo", "a ÚLTIMA"],
    ["La Plata", "tren", "a La Plata"],
    ["Alejandro Korn", "tren", "a Alejandro Korn"],
    ["", "subte", "a ÚLTIMA"],
  ] as const)("%s (%s)", (headsign, mode, name) => {
    expect(directionName(headsign, mode, "ÚLTIMA")).toBe(name);
  });
});

describe("lineName and lineRoute", () => {
  it.each([
    ["colectivo", "152A", "JNAMBA152", "Línea 152 · ramal A", null],
    ["colectivo", "505R3", "JMALBR505", "Línea 505 · ramal 3", null],
    ["colectivo", "60ENIE", "JNAMBA060", "Línea 60 · ramal Ñ", null],
    ["colectivo", "310", "JPBSAS310", "Línea 310", null],
    ["colectivo", "Norte 12", "JMLPLANORTE", "Línea Norte 12", null],
    ["interurbano", "195", "La Plata - Retiro", "Línea 195", "La Plata - Retiro"],
    ["subte", "C", "Retiro - Constitución", "Subte C", "Retiro - Constitución"],
    ["subte", "PM-C", "Saguier - Centro Cívico", "Premetro", "Saguier - Centro Cívico"],
    ["tren", "Roca", "Roca / Ezeiza - Cañuelas (Eza)", "Tren Roca", "Ezeiza - Cañuelas (Eza)"],
    ["tren", "Linea Mitre", "Tren de la Costa / Maipú - Delta", "Tren de la Costa", "Maipú - Delta"],
    ["tren", "Roca", "La Plata - Constitución", "Tren Roca", "La Plata - Constitución"],
    ["tren", "Universitario", "Tren Universitario", "Tren Universitario", null],
  ] as const)("%s %s (%s)", (mode, shortName, longName, name, route) => {
    expect(lineName({ mode, shortName, longName })).toBe(name);
    expect(lineRoute({ mode, shortName, longName })).toBe(route);
  });
});

describe("lineCode", () => {
  it.each([
    ["60C", "60C"],
    ["503R16", "503 · R16"],
    ["57ENIE", "57Ñ"],
    ["520CA", "520 · CA"],
    ["Oeste 16V", "Oeste 16V"],
    ["Roca", "Roca"],
    ["", "Tren Universitario"],
  ])("%s", (shortName, code) => {
    expect(lineCode({ shortName, longName: "Tren Universitario" })).toBe(code);
  });
});

describe("districtOf", () => {
  it("names the district of a municipal line, and nothing for the others", () => {
    expect(districtOf("JMLPLA506")).toBe("La Plata");
    expect(districtOf("JNAMBA152")).toBeNull();
    expect(districtOf("Retiro - Constitución")).toBeNull();
  });
});

describe("uniqueBy", () => {
  it("keeps the first item of each key, in order", () => {
    const routes = [
      { id: "1", name: "Roca" },
      { id: "2", name: "Mitre" },
      { id: "3", name: "Roca" },
    ];
    expect(uniqueBy(routes, (r) => r.name).map((r) => r.id)).toEqual(["1", "2"]);
  });
});
