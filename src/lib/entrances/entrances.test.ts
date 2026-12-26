import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildEntrances, type EntrancesFile, placeName } from "./entrances";
import fixture from "./fixtures/bocas.json";

const changed = (properties: object, coordinates?: [number, number]) => {
  const [first] = fixture.features;
  return { features: [{ geometry: { ...first.geometry, ...(coordinates && { coordinates }) }, properties: { ...first.properties, ...properties } }] };
};

describe("buildEntrances", () => {
  it("reads the City's file: names, address, access, and the exits that only the notes mark", () => {
    const { updated, entrances } = buildEntrances(fixture, "2019-09-13");
    expect(updated).toBe("2019-09-13");
    // As it is written to the file, without the flags that are not true.
    expect(JSON.parse(JSON.stringify(entrances))).toEqual([
      {
        id: "1", line: "D", station: "Tribunales - Teatro Colón", to: "a Catedral y Congreso de Tucumán",
        address: "Libertad 556", neighborhood: "San Nicolás", lon: -58.384068, lat: -34.602106, closedOnWeekends: true,
      },
      {
        id: "98", line: "B", station: "Leandro N. Alem", to: null,
        address: "Corrientes 161", neighborhood: "San Nicolás", lon: -58.369648, lat: -34.602869, exitOnly: true, escalator: true,
      },
      {
        id: "382", line: "H", station: "Facultad de Derecho - Julieta Lanteri", to: "a Hospitales",
        address: "Figueroa Alcorta", neighborhood: "Recoleta", lon: -58.391021, lat: -34.583036, lift: true, escalator: true, ramp: true,
      },
    ]);
  });

  it("marks an entrance that the notes give as closed", () => {
    expect(buildEntrances(changed({ observacio: "Boca cerrada" }), "2019-09-13").entrances[0].closed).toBe(true);
  });

  it("reads the lines it connects with and the stair lift", () => {
    const [entrance] = buildEntrances(changed({ lineas_de_: "E-D", salvaescal: "True" }), "2019-09-13").entrances;
    expect(entrance).toMatchObject({ connections: ["D", "E"], stairLift: true });
  });

  it("refuses data that is not what it expects", () => {
    const build = (raw: unknown) => () => buildEntrances(raw, "2019-09-13");
    expect(build({ error: "mantenimiento" })).toThrow("GeoJSON");
    expect(build({ features: [] })).toThrow("GeoJSON");
    expect(build(changed({}, [-34.6, -58.38]))).toThrow("fuera del AMBA");
    expect(build(changed({ linea: "P" }))).toThrow('línea "P"');
    expect(build(changed({ lineas_de_: "A, E" }))).toThrow('combina con "A, E"');
    expect(build(changed({ destino_bo: "Catedral" }))).toThrow("destino");
    expect(build({ features: [fixture.features[0], fixture.features[0]] })).toThrow("repetido");
  });
});

describe("placeName", () => {
  it.each([
    ["AV. LA PLATA", "Av. La Plata"],
    ["DE LOS INCAS - PQUE. CHAS", "De los Incas - Pque. Chas"],
    ["R.SCALABRINI ORTIZ", "R. Scalabrini Ortiz"],
    ["PASTEUR - AMIA", "Pasteur - AMIA"],
    ["ANGEL GALLARDO", "Ángel Gallardo"],
    ["HUMBERTO 1°", "Humberto 1°"],
    ["Pza. de Mayo", "Plaza de Mayo"],
  ])("%s", (raw, name) => expect(placeName(raw)).toBe(name));
});

describe("public/bocas/subte.json", () => {
  const { updated, entrances } = JSON.parse(readFileSync(join(process.cwd(), "public", "bocas", "subte.json"), "utf8")) as EntrancesFile;

  it("has the 379 entrances, all in the AMBA", () => {
    expect(updated).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(entrances).toHaveLength(379);
    expect(new Set(entrances.map((e) => e.id)).size).toBe(379);
    expect(entrances.filter((e) => !(e.lon > -59.35 && e.lon < -57.7 && e.lat > -35.35 && e.lat < -34.05))).toEqual([]);
    expect([...new Set(entrances.map((e) => e.line))].sort().join("")).toBe("ABCDEH");
  });

  it("keeps the connections of 87 and the only stair lift, in under 150 KB", () => {
    expect(entrances.filter((e) => e.connections)).toHaveLength(87);
    expect(entrances.filter((e) => e.stairLift).map((e) => e.address)).toEqual(["Cabildo 1574"]);
    expect(statSync(join(process.cwd(), "public", "bocas", "subte.json")).size).toBeLessThan(150 * 1024);
  });

  it("says of each one where its trains go or that it is an exit", () => {
    expect(entrances.filter((e) => (e.to === null) !== !!e.exitOnly)).toEqual([]);
  });
});
