import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { laplata } from "@/lib/connectors/laplata";
import type { NetworkBundle } from "@/lib/model/types";
import { ingestRegion } from "./pipeline";

describe("ingestRegion on the sample feeds", () => {
  const out = mkdtempSync(join(tmpdir(), "transito-ingest-"));
  afterAll(() => rmSync(out, { recursive: true, force: true }));

  it("writes a compact stop list that matches the network's stops, and the validity", async () => {
    await ingestRegion(laplata, { gtfsRoot: join(process.cwd(), "data", "gtfs"), outRoot: out });
    const dir = join(out, "laplata");
    const network = JSON.parse(readFileSync(join(dir, "network.json"), "utf8")) as NetworkBundle;
    const ids = JSON.parse(readFileSync(join(dir, "stop-ids.json"), "utf8")) as string[];

    expect(ids.length).toBeGreaterThan(0);
    expect(ids).toEqual(network.stops.map((stop) => stop.id));
    expect(network.validity).toMatchObject({ assumed: false });
    expect(JSON.parse(readFileSync(join(dir, "routing.json"), "utf8")).region).toBe("laplata");
  });
});
