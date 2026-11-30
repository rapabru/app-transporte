import { describe, expect, it } from "vitest";
import { formatHeadsign, uniqueBy } from "./display";

describe("formatHeadsign", () => {
  it("adds the 'a' only when the feed did not", () => {
    expect(formatHeadsign("La Plata")).toBe("a La Plata");
    expect(formatHeadsign("a Est. Lanus")).toBe("a Est. Lanus");
    expect(formatHeadsign("A Pque. Avellaneda")).toBe("A Pque. Avellaneda");
    expect(formatHeadsign("Alejandro Korn")).toBe("a Alejandro Korn");
    expect(formatHeadsign("  ")).toBe("");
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
