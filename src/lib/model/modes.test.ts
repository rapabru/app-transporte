import { describe, expect, it } from "vitest";
import { modesOf } from "./modes";
import type { Route } from "./types";

describe("modesOf", () => {
  it("lists only the modes with lines, in the usual order", () => {
    const routes = [{ mode: "colectivo" }, { mode: "subte" }, { mode: "colectivo" }] as Route[];
    expect(modesOf({ routes })).toEqual(["subte", "colectivo"]);
    expect(modesOf({ routes: [] })).toEqual([]);
  });
});
