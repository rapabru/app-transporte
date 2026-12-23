import { Bus, BusFront, TrainFront, TramFront, type LucideIcon } from "lucide-react";
import { MODES, type Mode, type NetworkBundle } from "./types";

export const MODE_META: Record<Mode, { label: string; icon: LucideIcon }> = {
  subte: { label: "Subte", icon: TramFront },
  tren: { label: "Tren", icon: TrainFront },
  colectivo: { label: "Colectivo", icon: Bus },
  interurbano: { label: "Interurbano", icon: BusFront },
};

/** The modes a region has lines of: a filter for any other would only empty the screen. */
export const modesOf = (bundle: Pick<NetworkBundle, "routes">): Mode[] =>
  MODES.filter((mode) => bundle.routes.some((route) => route.mode === mode));
