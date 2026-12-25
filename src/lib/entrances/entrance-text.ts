// What the panel of a subway entrance says.

import type { Entrance } from "./entrances";

/** "Hacia Catedral y Congreso de Tucumán", or that nobody can go in by it. */
export function entranceDirection({ to, exitOnly, closed }: Entrance): string {
  if (closed) return "Boca cerrada";
  if (exitOnly || !to) return "Salida únicamente: por acá no podés entrar";
  return `Hacia ${to.replace(/^a /, "")}`;
}

export function entranceAddress({ address, neighborhood }: Entrance): string {
  return neighborhood ? `${address}, ${neighborhood}` : address;
}

export function entranceAccess({ lift, escalator, ramp }: Entrance): { label: string; has: boolean }[] {
  return [
    { label: "Ascensor", has: !!lift },
    { label: "Escalera mecánica", has: !!escalator },
    { label: "Rampa", has: !!ramp },
  ];
}

/** "2026-12-15" as "15/12/2026": a day of the calendar, that no time zone may move. */
export const dayText = (day: string): string => day.split("-").reverse().join("/");
