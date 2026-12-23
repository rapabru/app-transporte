/** MapLibre only draws with WebGL2, and throws while creating the map when the browser cannot provide it. */
export function supportsWebGL2(createCanvas = () => document.createElement("canvas")): boolean {
  return createCanvas().getContext("webgl2") !== null;
}
