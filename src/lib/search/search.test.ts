import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { amba } from "@/lib/connectors/amba";
import { ingestRegion } from "@/lib/gtfs/pipeline";
import { decodeNetwork, type NetworkFile } from "@/lib/model/network-file";
import { createIndex, search, toSearchDocs, type SearchDoc } from "./index";

// The AMBA sample feed committed in data/gtfs/amba/sample, ingested into a temporary directory:
// public/data holds whatever was ingested last (the real CABA feeds, often), which these
// expectations cannot depend on.
const out = mkdtempSync(join(tmpdir(), "transito-search-"));
let index: ReturnType<typeof createIndex>;

beforeAll(async () => {
  await ingestRegion(
    { ...amba, feeds: amba.sampleFeeds },
    { gtfsRoot: join(process.cwd(), "data", "gtfs"), outRoot: out, sample: true, departures: false },
  );
  const bundle = decodeNetwork(JSON.parse(readFileSync(join(out, "amba", "network.json"), "utf8")) as NetworkFile);
  index = createIndex(toSearchDocs(bundle));
});
afterAll(() => rmSync(out, { recursive: true, force: true }));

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

describe("search keys", () => {
  it("indexes a stop and a route that share an id, and returns their own ids", () => {
    // In the CABA bus feed "209" is both a line and a stop.
    const docs: SearchDoc[] = [
      { id: "amba:colectivos:209", kind: "route", name: "209A", detail: "Ramal A", modes: ["colectivo"] },
      { id: "amba:colectivos:209", kind: "stop", name: "Avenida Rivadavia 209", detail: "209A", modes: ["colectivo"] },
    ];
    const hits = search(createIndex(docs), "209");
    expect(hits.map((h) => [h.kind, h.id]).sort()).toEqual([
      ["route", "amba:colectivos:209"],
      ["stop", "amba:colectivos:209"],
    ]);
  });
});
