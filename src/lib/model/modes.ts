import { Bus, BusFront, TrainFront, TramFront, type LucideIcon } from "lucide-react";
import type { Mode } from "./types";

export const MODE_META: Record<Mode, { label: string; icon: LucideIcon }> = {
  subte: { label: "Subte", icon: TramFront },
  tren: { label: "Tren", icon: TrainFront },
  colectivo: { label: "Colectivo", icon: Bus },
  interurbano: { label: "Interurbano", icon: BusFront },
};
