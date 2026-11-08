import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { RegionId } from "@/lib/model/types";

export interface Favorite {
  region: RegionId;
  stopId: string;
}

interface FavoritesState {
  items: Favorite[];
  toggle(fav: Favorite): void;
}

export const isFavorite = (items: Favorite[], fav: Favorite) =>
  items.some((f) => f.region === fav.region && f.stopId === fav.stopId);

export const useFavorites = create<FavoritesState>()(
  persist(
    (set) => ({
      items: [],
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
