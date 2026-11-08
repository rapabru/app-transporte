import { describe, expect, it } from "vitest";
import { hasTrip, isFavorite, useFavorites } from "./favorites";

describe("favorites", () => {
  it("toggles a stop on and off, scoped by region", () => {
    const fav = { region: "amba", stopId: "amba:x:1" } as const;
    useFavorites.getState().toggle(fav);
    expect(isFavorite(useFavorites.getState().items, fav)).toBe(true);
    expect(isFavorite(useFavorites.getState().items, { ...fav, region: "cordoba" })).toBe(false);
    useFavorites.getState().toggle(fav);
    expect(useFavorites.getState().items).toHaveLength(0);
  });

  it("saves and removes a trip", () => {
    const trip = { region: "laplata", from: "a", to: "b" } as const;
    useFavorites.getState().toggleTrip(trip);
    expect(hasTrip(useFavorites.getState().trips, trip)).toBe(true);
    expect(hasTrip(useFavorites.getState().trips, { ...trip, to: "c" })).toBe(false);
    useFavorites.getState().toggleTrip(trip);
    expect(useFavorites.getState().trips).toHaveLength(0);
  });
});
