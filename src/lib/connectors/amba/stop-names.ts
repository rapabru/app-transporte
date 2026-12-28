import { properCase } from "@/lib/text/case";
import streets from "./streets.json";

/**
 * The bus feed lost its non-ASCII letters to "?": "SAENZ PE?A", "1? DE AGOSTO", "PABELL?N".
 * Between letters it is always an Ñ, after a digit an ordinal º, and PABELLÓN is the one
 * accented exception (checked against every name in the 2019 feed).
 */
export function fixLostLetters(name: string): string {
  return name
    .replace(/PABELL\?N/g, "PABELLÓN")
    .replace(/(?<=[A-Za-z])\?(?=[A-Za-z])/g, "Ñ")
    .replace(/(?<=\d)\?/g, "º");
}

/** A street by its words alone: the feed and the City's list differ in commas, spaces and "1º" or "1°". */
export const streetKey = (street: string) => (street.toUpperCase().match(/[\p{L}\d]+/gu) ?? []).filter((word) => word !== "º").join(" ");

/**
 * The stops and lines of the bus feed as they are said. The stops of CABA put the number and the surname
 * first: "821 GARAY JUAN DE AV." is "Av. Juan de Garay 821" when streets.json knows the street, and keeps
 * its order when it does not.
 */
export function fixBusName(raw: string): string {
  const name = fixLostLetters(raw).replace(/\s+/g, " ").trim();
  // The lines of La Plata: "NORTE11", "OE16V".
  const line = /^(NORTE|SUR|OE)(\d+\w*)$/.exec(name);
  if (line) return `${line[1] === "OE" ? "Oeste" : properCase(line[1])} ${line[2]}`;
  // The codes of the lines, which the app reads.
  if (/^(J[A-Z]{4,}\d*|\d+\p{Lu}\w*)$/u.test(name)) return name;
  const [, number, street] = /^(\d+) (.+)$/.exec(name) ?? [];
  const known = street && (streets as Record<string, string>)[streetKey(street)];
  if (known) return `${known} ${number}`;
  return properCase(
    name
      // Corners in La Plata: "DIAGONAL 80_CALLE 116".
      .replace(/_+/g, " Y ")
      // The feed cuts the names at 50 characters and says so with a "!".
      .replace(/\s*!$/, "…")
      .replace(/(\d)\.$/, "$1")
      // "PTE.NICOLÁS", but not "J.B.".
      .replace(/\.(?=\p{L}{2})/gu, ". ")
      .replace(/\s+/g, " "),
  );
}
