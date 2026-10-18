import { Clock, Radio } from "lucide-react";
import type { Freshness } from "@/lib/model/types";

const ago = (ms: number) => {
  const min = Math.round((Date.now() - ms) / 60000);
  return min < 1 ? "recién" : `hace ${min} min`;
};

export default function FreshnessBadge({ freshness, simulated = false }: { freshness: Freshness; simulated?: boolean }) {
  if (freshness.kind === "live") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700">
        <Radio className="size-3" aria-hidden /> {simulated ? "En vivo (simulado)" : "En vivo"}
      </span>
    );
  }
  if (freshness.kind === "stale") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-700">
        <Radio className="size-3" aria-hidden /> Última señal {ago(freshness.updatedAt)}{simulated && " (simulado)"}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600">
      <Clock className="size-3" aria-hidden /> Horario programado (sin señal en vivo)
    </span>
  );
}
