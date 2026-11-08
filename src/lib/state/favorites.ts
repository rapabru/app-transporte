import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { RegionId } from "@/lib/model/types";

export interface Favorite {
  region: RegionId;
  stopId: string;
}

/** A saved origin/destination pair: the "daily trip" shortcut. */
export interface SavedTrip {
  region: RegionId;
  from: string;
  to: string;
}

interface FavoritesState {
  items: Favorite[];
  trips: SavedTrip[];
  toggle(fav: Favorite): void;
  toggleTrip(trip: SavedTrip): void;
}

export const sameTrip = (a: SavedTrip, b: SavedTrip) => a.region === b.region && a.from === b.from && a.to === b.to;
export const hasTrip = (trips: SavedTrip[], trip: SavedTrip) => trips.some((t) => sameTrip(t, trip));

export const isFavorite = (items: Favorite[], fav: Favorite) =>
  items.some((f) => f.region === fav.region && f.stopId === fav.stopId);

export const useFavorites = create<FavoritesState>()(
  persist(
    (set) => ({
      items: [],
      trips: [],
      toggleTrip: (trip) =>
        set((s) => ({ trips: hasTrip(s.trips, trip) ? s.trips.filter((t) => !sameTrip(t, trip)) : [...s.trips, trip] })),
      toggle: (fav) =>
        set((s) => ({
          items: isFavorite(s.items, fav)
            ? s.items.filter((f) => !(f.region === fav.region && f.stopId === fav.stopId))
            : [...s.items, fav],
        })),
    }),
    { name: "transito-favoritos", skipHydration: true },
  ),
);
