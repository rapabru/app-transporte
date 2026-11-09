import { describe, expect, it, vi } from "vitest";
import type { RegionId } from "@/lib/model/types";
import {
  FAVORITES_STORAGE_KEY as KEY,
  FAVORITES_VERSION,
  MAX_FAVORITES,
  MAX_TRIPS,
  createFavoritesStore,
  hasTrip,
  isFavorite,
  sameTrip,
  sanitizeFavorites,
  useFavorites,
  type Favorite,
  type SavedTrip,
  type SyncStorage,
} from "./favorites";

/** Fake Web Storage backed by a Map; `data` is exposed so tests can inspect what was written. */
function fakeStorage(initial?: unknown) {
  const data = new Map<string, string>();
  if (initial !== undefined) data.set(KEY, typeof initial === "string" ? initial : JSON.stringify(initial));
  const storage: SyncStorage = {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
    removeItem: (key) => void data.delete(key),
  };
  return { data, storage };
}

const written = (data: Map<string, string>) => JSON.parse(data.get(KEY)!) as { state: unknown; version: number };
const fav = (stopId: string, region: RegionId = "amba"): Favorite => ({ region, stopId });
const trip = (from: string, to: string, region: RegionId = "amba"): SavedTrip => ({ region, from, to });

describe("favorites", () => {
  it("toggles a stop on and off, scoped by region", () => {
    const store = createFavoritesStore(fakeStorage().storage);
    const f = { region: "amba", stopId: "amba:x:1" } as const;
    store.getState().toggle(f);
    expect(isFavorite(store.getState().items, f)).toBe(true);
    expect(isFavorite(store.getState().items, { ...f, region: "cordoba" })).toBe(false);
    store.getState().toggle(f);
    expect(store.getState().items).toHaveLength(0);
  });

  it("saves and removes a trip", () => {
    const store = createFavoritesStore(fakeStorage().storage);
    const t = { region: "laplata", from: "a", to: "b" } as const;
    store.getState().toggleTrip(t);
    expect(hasTrip(store.getState().trips, t)).toBe(true);
    expect(hasTrip(store.getState().trips, { ...t, to: "c" })).toBe(false);
    expect(sameTrip(t, { ...t })).toBe(true);
    store.getState().toggleTrip(t);
    expect(store.getState().trips).toHaveLength(0);
  });

  it("writes versioned data, never the actions", () => {
    const { data, storage } = fakeStorage();
    const store = createFavoritesStore(storage);
    store.getState().toggle(fav("amba:x:1"));
    store.getState().toggleTrip(trip("a", "b"));
    expect(written(data)).toEqual({
      state: { items: [fav("amba:x:1")], trips: [trip("a", "b")] },
      version: FAVORITES_VERSION,
    });
  });

  it("evicts the oldest entry when a toggle would pass the cap", () => {
    const store = createFavoritesStore(fakeStorage().storage);
    for (let i = 0; i < MAX_FAVORITES; i++) store.getState().toggle(fav(`s${i}`));
    store.getState().toggle(fav("newest"));
    const ids = store.getState().items.map((f) => f.stopId);
    expect(ids).toHaveLength(MAX_FAVORITES);
    expect(ids).not.toContain("s0");
    expect(ids.at(-1)).toBe("newest");

    for (let i = 0; i < MAX_TRIPS + 1; i++) store.getState().toggleTrip(trip(`a${i}`, "b"));
    expect(store.getState().trips).toHaveLength(MAX_TRIPS);
    expect(store.getState().trips[0].from).toBe("a1");
  });

  it("keeps the singleton API", () => {
    expect(typeof useFavorites.getState().toggle).toBe("function");
    expect(typeof useFavorites.getState().toggleTrip).toBe("function");
    expect(typeof useFavorites.persist.rehydrate).toBe("function");
  });
});

describe("favorites rehydration", () => {
  it("restores valid data of the current version", async () => {
    const stored = { state: { items: [fav("amba:x:1"), fav("c1", "cordoba")], trips: [trip("a", "b", "laplata")] }, version: FAVORITES_VERSION };
    const store = createFavoritesStore(fakeStorage(stored).storage);
    await store.persist.rehydrate();
    expect(store.getState().items).toEqual(stored.state.items);
    expect(store.getState().trips).toEqual(stored.state.trips);
  });

  it("migrates the unversioned (version 0) layout and rewrites it as the current version", async () => {
    // Older builds saved only stops, before saved trips existed.
    const { data, storage } = fakeStorage({ state: { items: [fav("amba:x:1")] }, version: 0 });
    const store = createFavoritesStore(storage);
    await store.persist.rehydrate();

    expect(store.getState().items).toEqual([fav("amba:x:1")]);
    expect(store.getState().trips).toEqual([]);
    expect(written(data)).toEqual({ state: { items: [fav("amba:x:1")], trips: [] }, version: FAVORITES_VERSION });
  });

  it("sanitizes data from an older version while migrating it", async () => {
    const store = createFavoritesStore(
      fakeStorage({ state: { items: [fav("ok"), { region: "mars", stopId: "x" }], trips: "nope" }, version: 0 }).storage,
    );
    await store.persist.rehydrate();
    expect(store.getState().items).toEqual([fav("ok")]);
    expect(store.getState().trips).toEqual([]);
  });

  it("starts empty, without throwing, when the stored JSON is corrupt", async () => {
    const { data, storage } = fakeStorage("{not json");
    const store = createFavoritesStore(storage);
    await expect(store.persist.rehydrate()).resolves.not.toThrow();
    expect(store.getState().items).toEqual([]);
    expect(store.getState().trips).toEqual([]);

    // The next write replaces the corrupt content with valid JSON.
    store.getState().toggle(fav("amba:x:1"));
    expect(written(data).state).toEqual({ items: [fav("amba:x:1")], trips: [] });
  });

  it.each(["123", "null", "[]", '"text"', "true", ""])("ignores stored content that is not an object (%j)", async (raw) => {
    const store = createFavoritesStore(fakeStorage(raw).storage);
    await store.persist.rehydrate();
    expect(store.getState().items).toEqual([]);
    expect(store.getState().trips).toEqual([]);
  });

  it("recovers from a stored state of the wrong type", async () => {
    for (const state of [5, "x", [], null, { items: { 0: fav("a") }, trips: 7 }]) {
      const store = createFavoritesStore(fakeStorage({ state, version: FAVORITES_VERSION }).storage);
      await store.persist.rehydrate();
      expect(store.getState().items).toEqual([]);
      expect(store.getState().trips).toEqual([]);
    }
  });

  it("keeps the in-memory state when nothing is stored", async () => {
    const { data, storage } = fakeStorage();
    const store = createFavoritesStore(storage);
    store.setState({ items: [fav("amba:x:1")] });
    data.clear();
    await store.persist.rehydrate();
    expect(store.getState().items).toEqual([fav("amba:x:1")]);
  });

  it("survives a storage that throws on every call", async () => {
    const boom = () => {
      throw new Error("SecurityError");
    };
    const store = createFavoritesStore({ getItem: boom, setItem: boom, removeItem: boom });
    await expect(store.persist.rehydrate()).resolves.not.toThrow();
    expect(() => store.getState().toggle(fav("amba:x:1"))).not.toThrow();
    expect(store.getState().items).toEqual([fav("amba:x:1")]);
  });

  it("still works without any storage (server render, site data blocked)", async () => {
    const store = createFavoritesStore(undefined);
    await expect(store.persist.rehydrate()).resolves.not.toThrow();
    store.getState().toggle(fav("amba:x:1"));
    expect(store.getState().items).toHaveLength(1);
  });

  it("does not warn about missing storage when it is unavailable", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const store = createFavoritesStore(undefined);
    store.getState().toggle(fav("amba:x:1"));
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe("sanitizeFavorites", () => {
  it("drops malformed entries and fields of the wrong type or length", () => {
    const result = sanitizeFavorites({
      items: [
        fav("ok"),
        null,
        5,
        "amba",
        [],
        { region: "mars", stopId: "x" },
        { region: "amba" },
        { stopId: "x" },
        { region: "amba", stopId: 7 },
        { region: "amba", stopId: "" },
        { region: "amba", stopId: "x".repeat(201) },
        { region: 3, stopId: "x" },
      ],
      trips: [
        trip("a", "b"),
        { region: "amba", from: "a" },
        { region: "amba", from: "a", to: 9 },
        { region: "amba", from: "", to: "b" },
        { region: "amba", from: "a", to: "b".repeat(201) },
        { region: "nowhere", from: "a", to: "b" },
        null,
      ],
    });
    expect(result).toEqual({ items: [fav("ok")], trips: [trip("a", "b")] });
  });

  it("accepts ids up to the length limit and strips unknown fields", () => {
    const longest = "x".repeat(200);
    const result = sanitizeFavorites({
      items: [{ region: "cordoba", stopId: longest, extra: "<script>", nested: { a: 1 } }],
      trips: [{ region: "laplata", from: longest, to: "b", note: "hi" }],
    });
    expect(result.items).toEqual([{ region: "cordoba", stopId: longest }]);
    expect(result.trips).toEqual([{ region: "laplata", from: longest, to: "b" }]);
  });

  it("removes duplicates, including trips whose ids contain separators", () => {
    const result = sanitizeFavorites({
      items: [fav("a"), fav("a"), fav("a", "cordoba")],
      trips: [trip("a|b", "c"), trip("a", "b|c"), trip("a|b", "c")],
    });
    expect(result.items).toEqual([fav("a"), fav("a", "cordoba")]);
    expect(result.trips).toEqual([trip("a|b", "c"), trip("a", "b|c")]);
  });

  it("caps favorites at 200 and trips at 50, keeping the newest", () => {
    const items = Array.from({ length: 250 }, (_, i) => fav(`s${i}`));
    const trips = Array.from({ length: 80 }, (_, i) => trip(`a${i}`, "b"));
    const result = sanitizeFavorites({ items, trips });
    expect(result.items).toHaveLength(200);
    expect(result.items[0].stopId).toBe("s50");
    expect(result.items.at(-1)?.stopId).toBe("s249");
    expect(result.trips).toHaveLength(50);
    expect(result.trips[0].from).toBe("a30");
  });

  it("handles a huge corrupted list quickly", () => {
    const items = Array.from({ length: 300_000 }, (_, i) => fav(`s${i % 1000}`));
    const start = performance.now();
    expect(sanitizeFavorites({ items }).items).toHaveLength(200);
    expect(performance.now() - start).toBeLessThan(2000);
  });

  it("returns empty lists for anything that is not an object", () => {
    for (const raw of [undefined, null, 1, "x", true, []]) {
      expect(sanitizeFavorites(raw)).toEqual({ items: [], trips: [] });
    }
  });
});
