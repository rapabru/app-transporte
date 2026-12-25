import { describe, expect, it } from "vitest";
import { dayText, entranceAccess, entranceAddress, entranceDirection } from "./entrance-text";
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

  it("writes the day of the data as it is said here", () => {
    expect(dayText("2026-12-15")).toBe("15/12/2026");
  });
});
