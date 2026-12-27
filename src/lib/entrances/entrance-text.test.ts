import { describe, expect, it } from "vitest";
import { dayText, entranceAccess, entranceAddress, entranceConnections, entranceDirection, entranceExtras, liftSummary } from "./entrance-text";
import type { Entrance } from "./entrances";

const boca: Entrance = {
  id: "1", line: "D", station: "Tribunales - Teatro Colón", to: "a Catedral y Congreso de Tucumán",
  address: "Libertad 556", neighborhood: "San Nicolás", lon: -58.384, lat: -34.602,
};

describe("the text of an entrance", () => {
  it("says where its trains go, or that you cannot go in", () => {
    expect(entranceDirection(boca)).toBe("Hacia Catedral y Congreso de Tucumán");
    expect(entranceDirection({ ...boca, to: null, exitOnly: true })).toBe("Salida únicamente: por acá no podés entrar");
    expect(entranceDirection({ ...boca, closed: true })).toBe("Boca cerrada");
  });

  it("gives the address, with the neighbourhood when it is known", () => {
    expect(entranceAddress(boca)).toBe("Libertad 556, San Nicolás");
    expect(entranceAddress({ ...boca, neighborhood: null })).toBe("Libertad 556");
  });

  it("answers for every kind of access, also when there is none", () => {
    expect(entranceAccess({ ...boca, lift: true })).toEqual([
      { label: "Ascensor", has: true },
      { label: "Escalera mecánica", has: false },
      { label: "Rampa", has: false },
    ]);
  });

  it("mentions a stair lift only where there is one", () => {
    expect(entranceAccess({ ...boca, stairLift: true }).at(-1)).toEqual({ label: "Salvaescaleras", has: true });
    expect(entranceExtras({ ...boca, stairLift: true })).toEqual(["Salvaescaleras"]);
  });

  it("names the lines you can change to", () => {
    expect(entranceConnections(boca)).toBeNull();
    expect(entranceConnections({ ...boca, connections: ["H"] })).toBe("Combina con la línea H");
    expect(entranceConnections({ ...boca, connections: ["A", "E"] })).toBe("Combina con las líneas A y E");
    expect(entranceConnections({ ...boca, connections: ["P"] })).toBe("Combina con el Premetro");
    expect(entranceConnections({ ...boca, connections: ["E", "P"] })).toBe("Combina con la línea E y con el Premetro");
  });

  it("names only what an entrance has", () => {
    expect(entranceExtras(boca)).toEqual([]);
    expect(entranceExtras({ ...boca, lift: true, closedOnWeekends: true })).toEqual(["Ascensor", "Cierra los fines de semana"]);
  });

  it("counts the lifts you can go in by", () => {
    expect(liftSummary([boca, { ...boca, lift: true }])).toBe("1 de 2 bocas de entrada con ascensor.");
    expect(liftSummary([{ ...boca, lift: true }])).toBe("1 de 1 boca de entrada con ascensor.");
    expect(liftSummary([boca, { ...boca, lift: true, exitOnly: true }])).toBe("Ninguna boca de entrada figura con ascensor.");
  });

  it("writes the day of the data as it is said here", () => {
    expect(dayText("2019-09-13")).toBe("13/09/2019");
  });
});
