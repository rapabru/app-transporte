import { create } from "zustand";
import type { Mode, RegionId } from "@/lib/model/types";

export type Selection = { kind: "stop" | "route"; id: string } | null;

interface AppState {
  region: RegionId;
  /** Empty means "all modes". */
  modes: Mode[];
  selection: Selection;
  setRegion(region: RegionId): void;
  toggleMode(mode: Mode): void;
  select(selection: Selection): void;
}

export const useAppStore = create<AppState>((set) => ({
  region: "amba",
  modes: [],
  selection: null,
  setRegion: (region) => set({ region, selection: null }),
  toggleMode: (mode) =>
    set((s) => ({ modes: s.modes.includes(mode) ? s.modes.filter((m) => m !== mode) : [...s.modes, mode] })),
  select: (selection) => set({ selection }),
}));
