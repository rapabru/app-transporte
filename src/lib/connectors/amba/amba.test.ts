import { describe, expect, it } from "vitest";
import { fixCabaBusStopName } from "./index";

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
