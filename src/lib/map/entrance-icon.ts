// The sign of a subway entrance: a plate with a staircase and the letter of the line. Stops are circles, so
// the shape alone tells them apart.

import type { Map } from "maplibre-gl";

/** In pixels at the first zoom they show. Never under the 24 that a finger needs. */
export const SIGN = { width: 38, height: 24 };
/** Going down to the right, in a box of 11 by 11. */
export const STAIRS = [[0, 1], [3.5, 1], [3.5, 4.5], [7, 4.5], [7, 8], [10.5, 8], [10.5, 11]] as const;

const PREFIX = "boca|";
const RATIO = 3;

export const signName = (line: string, fill: string, text: string, ring: string) => [PREFIX.slice(0, -1), line, fill, text, ring].join("|");

function drawSign(name: string): ImageData {
  const [, line, fill, text, ring] = name.split("|");
  const { width, height } = SIGN;
  const canvas = document.createElement("canvas");
  canvas.width = width * RATIO;
  canvas.height = height * RATIO;
  const c = canvas.getContext("2d")!;
  c.scale(RATIO, RATIO);
  // A light edge around the dark ring: one of the two stands out on any ground.
  for (const [inset, color, radius] of [[0, "#ffffff", 6], [1.5, ring, 4.5], [3, fill, 3]] as const) {
    c.fillStyle = color;
    c.beginPath();
    c.roundRect(inset, inset, width - 2 * inset, height - 2 * inset, radius);
    c.fill();
  }
  c.strokeStyle = text;
  c.lineWidth = 2;
  c.lineJoin = "round";
  c.lineCap = "round";
  c.beginPath();
  for (const [x, y] of STAIRS) c.lineTo(7 + x, 6 + y);
  c.stroke();
  c.fillStyle = text;
  c.font = "bold 14px sans-serif";
  c.textAlign = "center";
  c.textBaseline = "alphabetic";
  c.fillText(line, 27, 17);
  return c.getImageData(0, 0, canvas.width, canvas.height);
}

/**
 * Draws each sign the first time the map needs it, and again when a change of basemap throws its images away.
 * Not with the "styleimagemissing" event: the map no longer waits for it, and the signs would stay out.
 */
export function drawSignsOn(map: Map) {
  map.setMissingStyleImageResolver(async (id) => {
    if (id.startsWith(PREFIX) && !map.hasImage(id)) map.addImage(id, drawSign(id), { pixelRatio: RATIO });
  });
}
