import { ChevronRight, Footprints } from "lucide-react";
import type { ReactNode } from "react";
import { lineCode } from "@/lib/display";
import { MODE_META } from "@/lib/model/modes";
import type { Route } from "@/lib/model/types";
import { minutesBetween, durationText, leaveTime, transfersLabel, walkMinutes } from "@/lib/routing/journey-text";
import type { Journey, Leg } from "@/lib/routing/types";

interface Props {
  journey: Journey;
  tag: string | null;
  note: string | null | undefined;
  /** With every stop and time. Otherwise only the summary. */
  open: boolean;
  headingId: string;
  routeOf(id: string): Route | undefined;
  stopName(id: string): string;
  clock(seconds: number, verbose?: boolean): ReactNode;
}

function LineChip({ route }: { route: Route | undefined }) {
  const Icon = route && MODE_META[route.mode].icon;
  return (
    <span
      className="inline-flex min-w-8 items-center justify-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-bold forced-color-adjust-none"
      style={{ background: route?.color, color: route?.textColor }}
    >
      {Icon && <Icon className="size-3.5 shrink-0" aria-hidden />}
      {route ? lineCode(route) : "?"}
    </span>
  );
}

const TIME = "w-14 shrink-0 whitespace-nowrap tabular-nums";
const RAIL = "relative flex w-3 shrink-0 justify-center self-stretch";

function Ride({ leg, routeOf, stopName, clock }: Pick<Props, "routeOf" | "stopName" | "clock"> & { leg: Extract<Leg, { type: "ride" }> }) {
  const route = routeOf(leg.routeId);
  const stops = leg.stops.length - 1;
  const end = (stop: string, seconds: number) => (
    <span className="flex gap-2 font-medium">
      <span className={TIME}>{clock(seconds)}</span>
      <span className={RAIL} aria-hidden>
        <span className="mt-1 size-3 rounded-full border-[3px] bg-white" style={{ borderColor: route?.color }} />
      </span>
      <span className="min-w-0 flex-1 wrap-break-word">{stopName(stop)}</span>
    </span>
  );
  return (
    <li>
      {end(leg.fromStop, leg.depart)}
      <span className="flex gap-2">
        <span className={TIME} />
        <span className={RAIL} aria-hidden>
          <span className="absolute -top-1 -bottom-1 w-1" style={{ background: route?.color }} />
        </span>
        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 py-0.5 text-xs text-slate-600">
          <LineChip route={route} />
          {durationText(minutesBetween(leg.depart, leg.arrive))} · {stops === 1 ? "1 parada" : `${stops} paradas`}
        </span>
      </span>
      {end(leg.toStop, leg.arrive)}
    </li>
  );
}

/** One way to make the trip: when, how long and on what at a glance and, once chosen, stop by stop. */
export default function JourneyCard({ journey, tag, note, open, headingId, routeOf, stopName, clock }: Props) {
  const leave = leaveTime(journey);
  const walk = walkMinutes(journey.legs);
  const rides = journey.legs.filter((leg) => leg.type === "ride");
  return (
    <>
      <div id={headingId}>
        <p className="flex items-baseline justify-between gap-2">
          <span className="text-sm font-semibold">Llegás a las {clock(journey.arrive, true)}</span>
          <span className="shrink-0 text-sm font-semibold tabular-nums">{durationText(minutesBetween(leave, journey.arrive))}</span>
        </p>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-600">
          <p>
            Salís a las {clock(leave)} · {transfersLabel(journey.transfers)}
            {walk > 0 && ` · ${walk} min a pie`}
          </p>
          {tag && <p className="rounded-full bg-emerald-100 px-1.5 py-0.5 font-medium text-emerald-900">{tag[0].toUpperCase() + tag.slice(1)}</p>}
        </div>
      </div>
      {note && <p className="mt-2 rounded-lg bg-amber-50 px-2 py-1 text-xs text-amber-800">{note}</p>}
      {open ? (
        <ol className="mt-2 text-sm">
          {journey.legs.map((leg, i) => {
            if (leg.type === "ride") return <Ride key={i} leg={leg} routeOf={routeOf} stopName={stopName} clock={clock} />;
            const next = journey.legs[i + 1];
            const line = next?.type === "ride" ? routeOf(next.routeId) : undefined;
            // Changing at a station both ends have the same name: what matters is what to look for.
            const to = stopName(leg.fromStop) === stopName(leg.toStop) && line ? `${MODE_META[line.mode].label.toLowerCase()} ${lineCode(line)}` : null;
            return (
              <li key={i} className="flex items-center gap-2 py-1.5 text-xs text-slate-600">
                <span className={TIME} aria-hidden />
                <span className={RAIL} aria-hidden>
                  <span className="absolute -inset-y-0.5 border-l-[3px] border-dotted border-slate-400" />
                </span>
                <Footprints className="size-4 shrink-0" aria-hidden />
                <span className="min-w-0 flex-1 wrap-break-word">
                  Caminar {to ? `hasta el ${to}` : `a ${stopName(leg.toStop)}`} · {walkMinutes([leg])} min
                </span>
              </li>
            );
          })}
        </ol>
      ) : (
        <ul className="mt-2 flex flex-wrap items-center gap-1" aria-label="Líneas">
          {rides.map((leg, i) => (
            <li key={i} className="flex items-center gap-1">
              {i > 0 && <ChevronRight className="size-3.5 text-slate-500" aria-hidden />}
              <LineChip route={routeOf(leg.routeId)} />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
