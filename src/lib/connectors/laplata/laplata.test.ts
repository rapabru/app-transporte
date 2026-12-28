import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseCsv } from "@/lib/gtfs/csv";
import type { RawRoute } from "../types";
import { laplata } from "./index";

const route = (route_long_name: string, agency_id = "1"): RawRoute => ({ route_id: "1", agency_id, route_long_name, route_type: "3" });

describe("the lines of La Plata", () => {
  it("lists the ones that go to CABA as interurban, in the real feed and in the sample", () => {
    expect(laplata.classifyRoute!(route("JNAMBA195"))).toBe("interurbano");
    expect(laplata.classifyRoute!(route("La Plata - Constitución", "costera-criolla"))).toBe("interurbano");
    expect(laplata.classifyRoute!(route("JPBSAS273"))).toBeUndefined();
  });

  // The City's feeds are not in git: these skip themselves without them.
  const linesOf = (id: string) => {
    const feed = laplata.feeds.find((f) => f.id === id)!;
    const routes = parseCsv(readFileSync(join(process.cwd(), "data", "gtfs", feed.dir, "routes.txt"), "utf8")) as unknown as RawRoute[];
    return routes.filter((r) => feed.includeRoute!(r));
  };
  const missing = laplata.feeds.some((f) => !existsSync(join(process.cwd(), "data", "gtfs", f.dir, "routes.txt")));

  it.skipIf(missing)("are 58 branches of the real bus feed", () => {
    const branches: Record<string, number> = {};
    for (const r of linesOf("colectivos")) branches[r.route_long_name!] = (branches[r.route_long_name!] ?? 0) + 1;
    expect(branches).toEqual({
      JMLPLA506: 2,
      JMLPLA520: 2,
      JMLPLAESTE: 3,
      JMLPLANORTE: 4,
      JMLPLAOESTE: 8,
      JMLPLASUR: 2,
      JNAMBA195: 9,
      JPBSAS202: 7,
      JPBSAS214: 2,
      JPBSAS215: 1,
      JPBSAS273: 9,
      JPBSAS275: 5,
      JPBSAS307: 3,
      JPBSAS418: 1,
    });
  });

  it.skipIf(missing)("are two branches of the Roca in the real train feed", () => {
    expect(linesOf("trenes").map((r) => r.route_long_name)).toEqual(["Roca / Plaza Constitución - La Plata", "Roca / La Plata - Policlínico"]);
  });
});
