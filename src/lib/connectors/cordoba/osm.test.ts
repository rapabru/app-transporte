import { describe, expect, it } from "vitest";
import { joinWays, osmToGtfs, type OsmElement } from "./osm";

const node = (id: number, lon: number, name?: string): OsmElement => ({ type: "node", id, lat: -31.4, lon, tags: name ? { name } : undefined });
const way = (id: number, ...lons: number[]): OsmElement => ({ type: "way", id, geometry: lons.map((lon) => ({ lon, lat: -31.4 })) });
const relation = (id: number, tags: Record<string, string>, stops: number[], ways: number[]): OsmElement => ({
  type: "relation",
  id,
  tags: { network: "Transporte público de Córdoba", route: "bus", ...tags },
  members: [...stops.map((ref) => ({ type: "node", ref, role: "platform" })), ...ways.map((ref) => ({ type: "way", ref, role: "" }))],
});

describe("joinWays", () => {
  it("turns each way so that it goes on from the one before, the first included", () => {
    expect(joinWays([[[2, 0], [1, 0]], [[2, 0], [3, 0]], [[4, 0], [3, 0]]])).toEqual({ line: [[1, 0], [2, 0], [3, 0], [4, 0]], gaps: 0 });
  });

  it("counts the holes", () => {
    expect(joinWays([[[1, 0], [2, 0]], [[2.01, 0], [3, 0]]]).gaps).toBe(1);
    expect(joinWays([])).toEqual({ line: [], gaps: 0 });
  });
});

describe("osmToGtfs", () => {
  const elements = [
    node(1, -64.2, "Belgrano 1000"), node(2, -64.19, 'Plaza "San Martín", centro'), node(3, -64.18),
    way(10, -64.2, -64.19), way(11, -64.18, -64.19),
    relation(101, { name: "10 Vuelta", ref: "10", from: "B", to: "A", operator: "Coniferal", colour: "#FF8100" }, [3, 2, 1], [11, 10]),
    relation(100, { name: "10 Ida", ref: "10", from: "A", to: "B", operator: "Coniferal", colour: "#FF8100" }, [1, 2, 3], [10, 11]),
    relation(102, { name: "11 Ida", ref: "11" }, [1], [10]),
    { ...relation(103, { name: "Interurbano", ref: "9" }, [1, 2], []), tags: { network: "Otra", ref: "9" } },
  ];
  const { files, ...counts } = osmToGtfs(elements);

  it("makes one line of both ways, named after the way out, with the stops in order", () => {
    expect(counts).toEqual({ lines: 1, trips: 2, stops: 3, gaps: 0, skipped: ["11 Ida"] });
    expect(files.routes.split("\n")[1]).toBe("10,coniferal,10,A - B,3,FF8100,ffffff");
    expect(files.trips.trim().split("\n").slice(1)).toEqual(["10,sin-horario,100,a B,0,100", "10,sin-horario,101,a A,1,101"]);
    expect(files.stop_times.split("\n").filter((l) => l.startsWith("101,")).map((l) => l.split(",")[3])).toEqual(["3", "2", "1"]);
  });

  it("quotes the names, and says when a stop has none", () => {
    expect(files.stops).toContain('2,"Plaza ""San Martín"", centro",-31.4,-64.19');
    expect(files.stops).toContain("3,Parada sin nombre,");
  });
});
