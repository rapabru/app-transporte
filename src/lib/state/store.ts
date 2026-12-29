import { create } from "zustand";
import type { Mode, RegionId } from "@/lib/model/types";
import type { Position } from "@/lib/nearby/position";
import type { Journey } from "@/lib/routing/types";

export type Selection =
  | { kind: "stop" | "route" | "entrance"; id: string }
  /** The stops around the rider. The position lives only as long as this is open; null until the device gives it. */
  | { kind: "nearby"; at: Position | null }
  | null;

export interface PlanState {
  from: string | null;
  to: string | null;
  /** Only ride routes that have a live feed. */
  liveOnly: boolean;
  /** Modes the plan must not ride; independent of the map's mode tabs. */
  avoidModes: Mode[];
}

/** The planned journey drawn on the map. */
export interface DrawnTrip {
  journey: Journey;
  /** The choice that drew it. It outlives the journey's refreshes, so the map is framed once per choice. */
  pick: object;
}

interface AppState {
  trip: DrawnTrip | null;
  drawTrip(trip: DrawnTrip | null): void;
  plan: PlanState;
  setPlanStop(end: "from" | "to", stopId: string | null): void;
  swapPlan(): void;
  setLiveOnly(liveOnly: boolean): void;
  togglePlanMode(mode: Mode): void;
  clearPlan(): void;
  region: RegionId;
  /** Empty means "all modes". */
  modes: Mode[];
  selection: Selection;
  setRegion(region: RegionId): void;
  toggleMode(mode: Mode): void;
  select(selection: Selection): void;
}

const EMPTY_PLAN: PlanState = { from: null, to: null, liveOnly: false, avoidModes: [] };

const toggled = (modes: Mode[], mode: Mode) =>
  modes.includes(mode) ? modes.filter((m) => m !== mode) : [...modes, mode];

export const useAppStore = create<AppState>((set) => ({
  trip: null,
  drawTrip: (trip) => set({ trip }),
  plan: EMPTY_PLAN,
  setPlanStop: (end, stopId) => set((s) => ({ plan: { ...s.plan, [end]: stopId } })),
  swapPlan: () => set((s) => ({ plan: { ...s.plan, from: s.plan.to, to: s.plan.from } })),
  setLiveOnly: (liveOnly) => set((s) => ({ plan: { ...s.plan, liveOnly } })),
  togglePlanMode: (mode) => set((s) => ({ plan: { ...s.plan, avoidModes: toggled(s.plan.avoidModes, mode) } })),
  clearPlan: () => set({ plan: EMPTY_PLAN }),
  region: "amba",
  modes: [],
  selection: null,
  // The mode tabs start over too: the other region may not have the chosen mode, nor a tab to turn it off.
  setRegion: (region) => set({ region, modes: [], selection: null, plan: EMPTY_PLAN }),
  toggleMode: (mode) => set((s) => ({ modes: toggled(s.modes, mode) })),
  select: (selection) => set({ selection }),
}));
