import * as maplibregl from "maplibre-gl";

export const pointsOf = ({ features }: GeoJSON.FeatureCollection) =>
  features.flatMap(({ geometry }) => (geometry.type === "LineString" ? (geometry.coordinates as [number, number][]) : []));

/**
 * Frames `points` in the part of the map that the floating panels leave free. `panelShare` is how far
 * down a phone's screen they will reach, for a panel that is still loading its content.
 */
export function frame(map: maplibregl.Map, points: [number, number][], { panelShare = 0, maxZoom = 16 } = {}) {
  if (points.length === 0) return;
  const { clientWidth: width, clientHeight: height } = map.getContainer();
  const panels = document.querySelector("[data-map-cover]")?.getBoundingClientRect();
  // On a very low screen the panels go above the map and leave it free.
  const cover = panels && panels.bottom > map.getContainer().getBoundingClientRect().top ? panels : undefined;
  const beside = !!cover && cover.width < width * 0.7;
  const margin = Math.min(60, width / 10);
  // The zoom buttons take the right edge and the credits the bottom one, in more lines on a phone.
  const padding = { top: margin, bottom: beside ? 70 : 100, left: margin, right: 60 };
  if (cover && beside) padding.left += cover.right;
  // Whatever the panels cover, some map is left to draw on: with more padding than map, MapLibre does not move at all.
  else if (cover) padding.top = Math.min(Math.max(margin + cover.bottom, height * panelShare), height * 0.75);
  const bounds = points.reduce((b, p) => b.extend(p), new maplibregl.LngLatBounds(points[0], points[0]));
  map.fitBounds(bounds, { padding, maxZoom, duration: 600 });
}
