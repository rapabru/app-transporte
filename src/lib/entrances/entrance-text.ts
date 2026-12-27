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

/** "Combina con las líneas D y E", "Combina con el Premetro", or null. */
export function entranceConnections({ connections = [] }: Entrance): string | null {
  const lines = connections.filter((line) => line !== "P");
  const names = [
    lines.length > 0 && `${lines.length === 1 ? "la línea" : "las líneas"} ${lines.join(" y ")}`,
    connections.includes("P") && "el Premetro",
  ].filter(Boolean);
  return names.length > 0 ? `Combina con ${names.join(" y con ")}` : null;
}

export function entranceAccess({ lift, escalator, ramp, stairLift }: Entrance): { label: string; has: boolean }[] {
  return [
    { label: "Ascensor", has: !!lift },
    { label: "Escalera mecánica", has: !!escalator },
    { label: "Rampa", has: !!ramp },
    // Only one entrance has it: a "no" in all the others would say nothing.
    ...(stairLift ? [{ label: "Salvaescaleras", has: true }] : []),
  ];
}

/** What sets an entrance apart in the list of its station. */
export function entranceExtras(entrance: Entrance): string[] {
  const has = entranceAccess(entrance).filter((a) => a.has).map((a) => a.label);
  return entrance.closedOnWeekends ? [...has, "Cierra los fines de semana"] : has;
}

/** Only the entrances you can go in by count. */
export function liftSummary(entrances: Entrance[]): string {
  const usable = entrances.filter((e) => !e.exitOnly && !e.closed);
  const lifts = usable.filter((e) => e.lift).length;
  if (lifts === 0) return "Ninguna boca de entrada figura con ascensor.";
  return `${lifts} de ${usable.length} ${usable.length === 1 ? "boca" : "bocas"} de entrada con ascensor.`;
}

/** "2019-09-13" as "13/09/2019": a day of the calendar, that no time zone may move. */
export const dayText = (day: string): string => day.split("-").reverse().join("/");
