import { create } from "zustand";
import type { Mode, RegionId } from "@/lib/model/types";

export type Selection = { kind: "stop" | "route"; id: string } | null;

export interface PlanState {
  from: string | null;
  to: string | null;
  /** Only ride routes that have a live feed. */
  liveOnly: boolean;
}

interface AppState {
  plan: PlanState;
  setPlanStop(end: "from" | "to", stopId: string | null): void;
  swapPlan(): void;
  setLiveOnly(liveOnly: boolean): void;
  clearPlan(): void;
  region: RegionId;
  /** Empty means "all modes". */
  modes: Mode[];
  selection: Selection;
  setRegion(region: RegionId): void;
  toggleMode(mode: Mode): void;
  select(selection: Selection): void;
}

const EMPTY_PLAN: PlanState = { from: null, to: null, liveOnly: false };

export const useAppStore = create<AppState>((set) => ({
  plan: EMPTY_PLAN,
  setPlanStop: (end, stopId) => set((s) => ({ plan: { ...s.plan, [end]: stopId } })),
  swapPlan: () => set((s) => ({ plan: { ...s.plan, from: s.plan.to, to: s.plan.from } })),
  setLiveOnly: (liveOnly) => set((s) => ({ plan: { ...s.plan, liveOnly } })),
  clearPlan: () => set({ plan: EMPTY_PLAN }),
  region: "amba",
  modes: [],
  selection: null,
  setRegion: (region) => set({ region, selection: null, plan: EMPTY_PLAN }),
  toggleMode: (mode) =>
    set((s) => ({ modes: s.modes.includes(mode) ? s.modes.filter((m) => m !== mode) : [...s.modes, mode] })),
  select: (selection) => set({ selection }),
}));
