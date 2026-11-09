import { create } from "zustand";
import { persist, type PersistStorage, type StorageValue } from "zustand/middleware";
import { REGION_IDS } from "@/lib/connectors";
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

/** What is written to storage: data only, never the actions. */
interface PersistedFavorites {
  items: Favorite[];
  trips: SavedTrip[];
}

/** The slice of the Web Storage API the store needs, so tests can pass a fake. */
export type SyncStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export const FAVORITES_STORAGE_KEY = "transito-favoritos";
/** Version 0 was the unversioned shape written before this field existed; the data layout is unchanged. */
export const FAVORITES_VERSION = 1;
export const MAX_FAVORITES = 200;
export const MAX_TRIPS = 50;
const MAX_ID_LENGTH = 200;

export const sameTrip = (a: SavedTrip, b: SavedTrip) => a.region === b.region && a.from === b.from && a.to === b.to;
export const hasTrip = (trips: SavedTrip[], trip: SavedTrip) => trips.some((t) => sameTrip(t, trip));

export const isFavorite = (items: Favorite[], fav: Favorite) =>
  items.some((f) => f.region === fav.region && f.stopId === fav.stopId);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isRegion = (value: unknown): value is RegionId => (REGION_IDS as readonly unknown[]).includes(value);
const isId = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= MAX_ID_LENGTH;

function parseFavorite(entry: unknown): Favorite | null {
  if (!isRecord(entry) || !isRegion(entry.region) || !isId(entry.stopId)) return null;
  return { region: entry.region, stopId: entry.stopId };
}

function parseTrip(entry: unknown): SavedTrip | null {
  if (!isRecord(entry) || !isRegion(entry.region) || !isId(entry.from) || !isId(entry.to)) return null;
  return { region: entry.region, from: entry.from, to: entry.to };
}

/** Keeps well-formed, distinct entries (rebuilt without unknown fields) and at most the newest `max`. */
function sanitizeList<T>(raw: unknown, parse: (entry: unknown) => T | null, keyOf: (item: T) => unknown[], max: number): T[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: T[] = [];
  for (const entry of raw) {
    const item = parse(entry);
    if (!item) continue;
    const key = JSON.stringify(keyOf(item));
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out.slice(-max);
}

/**
 * Turns whatever was found in storage into valid state. localStorage is user-editable and survives
 * app upgrades, so nothing in it is trusted: malformed entries are dropped, not repaired.
 */
export function sanitizeFavorites(raw: unknown): PersistedFavorites {
  const state = isRecord(raw) ? raw : {};
  return {
    items: sanitizeList(state.items, parseFavorite, (f) => [f.region, f.stopId], MAX_FAVORITES),
    trips: sanitizeList(state.trips, parseTrip, (t) => [t.region, t.from, t.to], MAX_TRIPS),
  };
}

function memoryStorage(): SyncStorage {
  const data = new Map<string, string>();
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
    removeItem: (key) => void data.delete(key),
  };
}

/** JSON on top of Web Storage that never throws: corrupt content reads as empty, failed writes are dropped. */
function jsonStorage(backing: SyncStorage): PersistStorage<PersistedFavorites> {
  return {
    getItem(name) {
      try {
        const raw = backing.getItem(name);
        if (typeof raw !== "string") return null;
        const parsed: unknown = JSON.parse(raw);
        // The shape inside is validated by migrate/merge; here it only has to be an object.
        return isRecord(parsed) ? (parsed as unknown as StorageValue<PersistedFavorites>) : null;
      } catch {
        return null;
      }
    },
    setItem(name, value) {
      try {
        backing.setItem(name, JSON.stringify(value));
      } catch {
        // Quota exceeded or storage blocked: the in-memory state stays correct for this session.
      }
    },
    removeItem(name) {
      try {
        backing.removeItem(name);
      } catch {
        // Nothing to clean up if storage is unavailable.
      }
    },
  };
}

/**
 * Builds the favorites store on top of `storage`. Without one (server render, storage blocked by
 * the browser) it keeps state in memory, so `persist.rehydrate()` and the actions still work.
 */
export function createFavoritesStore(storage?: SyncStorage) {
  return create<FavoritesState>()(
    persist(
      (set) => ({
        items: [],
        trips: [],
        toggleTrip: (trip) =>
          set((s) => ({
            trips: hasTrip(s.trips, trip) ? s.trips.filter((t) => !sameTrip(t, trip)) : [...s.trips, trip].slice(-MAX_TRIPS),
          })),
        toggle: (fav) =>
          set((s) => ({
            items: isFavorite(s.items, fav)
              ? s.items.filter((f) => !(f.region === fav.region && f.stopId === fav.stopId))
              : [...s.items, fav].slice(-MAX_FAVORITES),
          })),
      }),
      {
        name: FAVORITES_STORAGE_KEY,
        version: FAVORITES_VERSION,
        storage: jsonStorage(storage ?? memoryStorage()),
        skipHydration: true,
        partialize: (s) => ({ items: s.items, trips: s.trips }),
        // Every older layout is read through the same sanitizer; there is nothing else to convert yet.
        migrate: (persisted) => sanitizeFavorites(persisted),
        // Nothing stored: keep the current state. Anything stored: only its sanitized content counts.
        merge: (persisted, current) =>
          persisted === undefined || persisted === null ? current : { ...current, ...sanitizeFavorites(persisted) },
      },
    ),
  );
}

export type FavoritesStore = ReturnType<typeof createFavoritesStore>;

function browserStorage(): SyncStorage | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined; // reading localStorage throws when the browser blocks site data
  }
}

export const useFavorites: FavoritesStore = createFavoritesStore(browserStorage());
