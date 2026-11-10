import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { NetworkBundle } from "@/lib/model/types";
import { createIndex, search, toSearchDocs, type SearchDoc } from "./index";

const bundle = JSON.parse(
  readFileSync(join(process.cwd(), "public/data/amba/network.json"), "utf8"),
) as NetworkBundle;
const index = createIndex(toSearchDocs(bundle));

describe("search", () => {
  it("ignores accents and matches prefixes", () => {
    expect(search(index, "constitu")[0].name).toBe("Constitución");
  });

  it("tolerates typos", () => {
    expect(search(index, "retirp").some((h) => h.name === "Retiro")).toBe(true);
  });

  it("finds lines by short name", () => {
    expect(search(index, "roca").some((h) => h.kind === "route" && h.name === "Roca")).toBe(true);
  });

  it("filters by mode", () => {
    const hits = search(index, "constitucion", { modes: ["subte"] });
    expect(hits.every((h) => h.modes.includes("subte"))).toBe(true);
    expect(hits.some((h) => h.kind === "route" && h.name === "Roca")).toBe(false);
  });

  it("requires every word of a multi-word query to match", () => {
    const docs: SearchDoc[] = [
      { id: "s:1", kind: "stop", name: "La Plata", detail: "", modes: ["tren"] },
      { id: "s:2", kind: "stop", name: "Lavalle", detail: "", modes: ["subte"] },
    ];
    const hits = search(createIndex(docs), "la plata");
    expect(hits.map((h) => h.name)).toEqual(["La Plata"]);
  });

  it("answers well under the 50 ms budget", () => {
    const start = performance.now();
    for (let i = 0; i < 100; i++) search(index, "pla");
    expect((performance.now() - start) / 100).toBeLessThan(50);
  });
});
