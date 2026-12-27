// The buttons of the map, made by hand: MapLibre's controls live outside React.

import type { IControl } from "maplibre-gl";
import type { BasemapName } from "./basemap-themes";
import { STAIRS } from "./entrance-icon";

export const SPANISH = {
  "Map.Title": "Mapa",
  "NavigationControl.ZoomIn": "Acercar",
  "NavigationControl.ZoomOut": "Alejar",
  "AttributionControl.ToggleAttribution": "Mostrar u ocultar los créditos del mapa",
};

/** The switch that flips between the normal look and the dark one. */
export function basemapSwitch(onPick: () => void) {
  const button = document.createElement("button");
  button.type = "button";
  // The library gives its buttons a fixed width and no padding, too little for a word.
  button.className = "w-auto! px-2! text-xs font-medium text-slate-700 hover:bg-slate-100";
  button.addEventListener("click", onPick);
  return {
    button,
    show(name: BasemapName) {
      const toNight = name !== "noche";
      button.textContent = toNight ? "Noche" : "Normal";
      button.setAttribute("aria-label", toNight ? "Cambiar al mapa nocturno" : "Cambiar al mapa normal");
    },
  };
}

/** The switch that shows and hides the subway entrances. */
export function entrancesSwitch(onPress: () => void) {
  const button = document.createElement("button");
  button.type = "button";
  const steps = STAIRS.map((point) => point.join(" ")).join(" L");
  button.innerHTML = `<svg viewBox="-1 -1 13 14" width="13" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M${steps}"/></svg>Bocas de subte`;
  button.className = "not-[[hidden]]:flex! w-auto! items-center gap-1.5 px-2! text-xs font-medium text-slate-700 aria-pressed:bg-sky-700! aria-pressed:text-white";
  button.addEventListener("click", onPress);
  return {
    button,
    update(offered: boolean, pressed: boolean) {
      button.hidden = !offered;
      button.setAttribute("aria-pressed", String(pressed));
    },
  };
}

/** The words go in one row: with one more on top, a long panel would cover it on a phone. */
export function buttonRow(buttons: HTMLButtonElement[]): IControl {
  const row = document.createElement("div");
  // Without buttons on offer the library's frame would stay as an empty box.
  row.className = "maplibregl-ctrl flex gap-2";
  for (const button of buttons) {
    const group = document.createElement("div");
    group.className = "maplibregl-ctrl-group has-[[hidden]]:hidden";
    group.append(button);
    row.append(group);
  }
  return { onAdd: () => row, onRemove: () => row.remove() };
}
