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
    expect(lineNumberOf("707AZU")).toBe("707");
    expect(lineNumberOf("505R3")).toBe("505");
    expect(lineNumberOf("96Ñ")).toBe("96");
    expect(lineNumberOf("242R8_99")).toBe("242");
    expect(lineNumberOf("12 ")).toBeUndefined();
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

  it("lists the branches of a line once, as the line, before the stops they serve", () => {
    const hits = search(idx, "60");
    expect(hits[0]).toMatchObject({ kind: "line", name: "Línea 60", detail: "2 ramales", modes: ["colectivo"] });
    expect(hits[0].branches?.map((b) => [b.kind, b.id, b.name])).toEqual([
      ["route", "r:60C", "60C"],
      ["route", "r:60F", "60F"],
    ]);
    expect(hits.filter((h) => h.kind === "route" && h.name.startsWith("60"))).toEqual([]);
    expect(hits.filter((h) => h.kind === "line")).toHaveLength(1);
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
    expect(names("linea 60")[0]).toBe("Línea 60");
    expect(names("colectivo 60")[0]).toBe("Línea 60");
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

describe("lines split into branches", () => {
  // Line 60 as in the CABA feed (its branches 60C, 60F…, long name "JNAMBA060"), plus a line with
  // a single branch and a number that two modes share.
  const branches = ["60C", "60F", "60G", "60H", "60I", "60J", "60K", "60L", "60M", "60N", "60O", "60P", "60Q", "60R", "60S", "60T", "60U", "60V", "60W"];
  const docs: SearchDoc[] = [
    ...branches.map<SearchDoc>((name) => ({
      id: `r:${name}`,
      kind: "route",
      name,
      detail: "JNAMBA060",
      modes: ["colectivo"],
      keywords: "60",
    })),
    { id: "r:152A", kind: "route", name: "152A", detail: "JNAMBA152", modes: ["colectivo"], keywords: "152" },
    { id: "r:7A", kind: "route", name: "7A", detail: "Ramal A", modes: ["colectivo"], keywords: "7" },
    { id: "r:7B", kind: "route", name: "7B", detail: "Ramal B", modes: ["colectivo"], keywords: "7" },
    { id: "r:7T", kind: "route", name: "7T", detail: "Tren 7", modes: ["tren"], keywords: "7" },
    { id: "s:cab", kind: "stop", name: "4853 Cabildo Av.", detail: branches.join(" "), modes: ["colectivo"] },
    { id: "s:arr", kind: "stop", name: "General Arredondo 6052", detail: "", modes: ["colectivo"] },
  ];
  const idx = createIndex(docs);

  it("takes a single place in the list, where its best branch would be", () => {
    const hits = search(idx, "60");
    expect(hits[0]).toMatchObject({ kind: "line", id: "colectivo:60", name: "Línea 60", detail: "19 ramales" });
    expect(hits[0].branches?.map((b) => b.name)).toEqual(branches);
    expect(hits.filter((h) => h.kind === "line")).toHaveLength(1);
    expect(hits.some((h) => h.kind === "route")).toBe(false);
    expect(hits.map((h) => h.name)).toContain("4853 Cabildo Av.");
  });

  it("keeps a branch typed in full first, on its own", () => {
    const hits = search(idx, "60c");
    expect(hits[0]).toMatchObject({ kind: "route", id: "r:60C", name: "60C" });
    expect(hits.filter((h) => h.kind === "route")).toHaveLength(1);
    expect(search(idx, "60C")[0].name).toBe("60C");
  });

  it("finds the line named with its kind", () => {
    expect(search(idx, "linea 60")[0].name).toBe("Línea 60");
    expect(search(idx, "colectivo 60")[0].name).toBe("Línea 60");
    expect(search(idx, "Línea 60", { exact: true })[0].name).toBe("Línea 60");
  });

  it("lists a line with a single branch as that branch", () => {
    expect(search(idx, "152")[0]).toMatchObject({ kind: "route", name: "152A" });
  });

  it("groups branches of the same mode only", () => {
    const hits = search(idx, "7");
    const line = hits.find((h) => h.kind === "line");
    expect(line?.branches?.map((b) => b.name)).toEqual(["7A", "7B"]);
    expect(hits.some((h) => h.kind === "route" && h.name === "7T")).toBe(true);
    expect(search(idx, "7", { modes: ["tren"] }).map((h) => h.name)).toEqual(["7T"]);
  });

  it("groups branches with long suffixes", () => {
    const longDocs: SearchDoc[] = ["707AZU", "707NAR", "707R8A", "707ROJ"].map((name) => ({
      id: `r:${name}`,
      kind: "route",
      name,
      detail: "JMSIDR707",
      modes: ["colectivo"],
      keywords: "707",
    }));
    const hits = search(createIndex(longDocs), "707");
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ kind: "line", id: "colectivo:707", name: "Línea 707", detail: "4 ramales" });
  });

  it("keeps apart the lines of two districts that share a number", () => {
    const route = (name: string, detail: string): SearchDoc => ({
      id: `r:${name}:${detail}`,
      kind: "route",
      name,
      detail,
      modes: ["colectivo"],
      keywords: "506",
    });
    const hits = search(
      createIndex([route("506R1", "JMALBR506"), route("506R2", "JMALBR506"), route("506R1", "JMLPLA506"), route("506R2", "JMLPLA506")]),
      "506",
    );
    expect(hits.map((h) => [h.kind, h.id, h.name, h.detail]).sort()).toEqual([
      ["line", "colectivo:506:JMALBR", "Línea 506", "2 ramales · Almirante Brown"],
      ["line", "colectivo:506:JMLPLA", "Línea 506", "2 ramales · La Plata"],
    ]);
  });

  it("counts the line once against the limit", () => {
    const hits = search(idx, "60", { limit: 2 });
    expect(hits).toHaveLength(2);
    expect(hits[0].kind).toBe("line");
    expect(hits[1].kind).toBe("stop");
  });
});
