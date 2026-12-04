import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { amba } from "@/lib/connectors/amba";
import { ingestRegion } from "@/lib/gtfs/pipeline";
import { decodeNetwork, type NetworkFile } from "@/lib/model/network-file";
import { createIndex, lineNumberOf, parseQuery, search, toSearchDocs, type SearchDoc } from "./index";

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

describe("line numbers and kind words", () => {
  // Shaped like the CABA feeds: line 60 exists only as lettered branches, and a stop on Avenida
  // Cabildo carries the names of every branch that serves it.
  const docs: SearchDoc[] = [
    { id: "r:60C", kind: "route", name: "60C", detail: "JNAMBA060", modes: ["colectivo"], keywords: "60" },
    { id: "r:60F", kind: "route", name: "60F", detail: "JNAMBA060", modes: ["colectivo"], keywords: "60" },
    { id: "r:D", kind: "route", name: "D", detail: "Catedral - Congreso de Tucumán", modes: ["subte"] },
    { id: "r:C", kind: "route", name: "C", detail: "Retiro - Constitución", modes: ["subte"] },
    { id: "r:Mitre", kind: "route", name: "Linea Mitre", detail: "Retiro - Tigre", modes: ["tren"] },
    { id: "s:cab", kind: "stop", name: "4853 Cabildo Av.", detail: "60C 60F 60G 60H 60I 60J 152A", modes: ["colectivo"] },
    { id: "s:arr", kind: "stop", name: "General Arredondo 6052", detail: "", modes: ["colectivo"] },
    { id: "s:const", kind: "stop", name: "Constitución", detail: "C", modes: ["subte"] },
    { id: "s:dpombo", kind: "stop", name: "D. Pombo 3261", detail: "", modes: ["colectivo"] },
    { id: "s:cat", kind: "stop", name: "Catedral", detail: "D", modes: ["subte"] },
  ];
  const idx = createIndex(docs);
  const names = (q: string, opts?: Parameters<typeof search>[2]) => search(idx, q, opts).map((h) => h.name);

  it("takes the line number of a lettered branch", () => {
    expect(lineNumberOf("60C")).toBe("60");
    expect(lineNumberOf("152A")).toBe("152");
    expect(lineNumberOf("60")).toBeUndefined();
    expect(lineNumberOf("D")).toBeUndefined();
    expect(lineNumberOf("PM-C")).toBeUndefined();
  });

  it("indexes the line number of each branch from the network", () => {
    const bundle = {
      routes: [
        { id: "r1", shortName: "60C", longName: "JNAMBA060", mode: "colectivo" },
        { id: "r2", shortName: "D", longName: "Catedral - Congreso de Tucumán", mode: "subte" },
      ],
      stops: [],
    } as unknown as Parameters<typeof toSearchDocs>[0];
    const [branch, subte] = toSearchDocs(bundle);
    expect(branch.keywords).toBe("60");
    expect(subte.keywords).toBeUndefined();
  });

  it("lists every branch of a line before the stops they serve", () => {
    expect(names("60").slice(0, 2).sort()).toEqual(["60C", "60F"]);
  });

  it("leaves kind words out of the text and filters by the mode they name", () => {
    expect(parseQuery("Línea D")).toEqual({ text: "D", modes: [] });
    expect(parseQuery("subte d")).toEqual({ text: "d", modes: ["subte"] });
    expect(parseQuery("colectivo 60").modes.sort()).toEqual(["colectivo", "interurbano"]);
    // Only kind words: searched as typed.
    expect(parseQuery(" subte ")).toEqual({ text: "subte", modes: [] });
  });

  it("finds a line named with its kind", () => {
    expect(names("linea d")[0]).toBe("D");
    expect(names("linea 60").slice(0, 2).sort()).toEqual(["60C", "60F"]);
    expect(names("colectivo 60").slice(0, 2).sort()).toEqual(["60C", "60F"]);
    expect(names("linea mitre")[0]).toBe("Linea Mitre");
  });

  it("lets a mode named in the query win over the selected tabs", () => {
    const hits = search(idx, "subte d", { modes: ["colectivo"] });
    expect(hits[0].name).toBe("D");
    expect(hits.every((h) => h.modes.includes("subte"))).toBe(true);
  });

  it("keeps a station above the lines that end there when the query is a word", () => {
    expect(names("constitucion")[0]).toBe("Constitución");
  });
});
