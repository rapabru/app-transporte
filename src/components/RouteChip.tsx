import { lineCode } from "@/lib/display";
import type { Route } from "@/lib/model/types";

export default function RouteChip({ route }: { route: Route }) {
  return (
    <span
      className="inline-flex min-w-8 justify-center rounded-md px-1.5 py-0.5 text-xs font-bold forced-color-adjust-none"
      style={{ background: route.color, color: route.textColor }}
    >
      {lineCode(route)}
    </span>
  );
}
