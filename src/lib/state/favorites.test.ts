import { describe, expect, it } from "vitest";
import { isFavorite, useFavorites } from "./favorites";

describe("favorites", () => {
  it("toggles a stop on and off, scoped by region", () => {
    const fav = { region: "amba", stopId: "amba:x:1" } as const;
    useFavorites.getState().toggle(fav);
    expect(isFavorite(useFavorites.getState().items, fav)).toBe(true);
    expect(isFavorite(useFavorites.getState().items, { ...fav, region: "cordoba" })).toBe(false);
    useFavorites.getState().toggle(fav);
    expect(useFavorites.getState().items).toHaveLength(0);
  });
});
