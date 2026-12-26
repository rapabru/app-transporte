import { describe, expect, it } from "vitest";
import { repairAccents } from "./accents";

describe("repairAccents", () => {
  it("puts back the accents and leaves the rest of the name alone", () => {
    expect(repairAccents("Congreso de Tucuman")).toBe("Congreso de Tucumán");
    expect(repairAccents("angel Gallardo")).toBe("Ángel Gallardo");
    expect(repairAccents("De Los Incas - Parque Chas")).toBe("De Los Incas - Parque Chas");
    expect(repairAccents("Km. 34,5")).toBe("Km. 34,5");
  });

  it("only changes whole words", () => {
    expect(repairAccents("Mariano Acosta")).toBe("Mariano Acosta");
    expect(repairAccents("Marinos del Fournier")).toBe("Marinos del Fournier");
    expect(repairAccents("Sáenz Peña")).toBe("Sáenz Peña");
  });
});
