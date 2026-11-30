// Douglas-Peucker on [lon, lat] lines. Feeds draw bus routes with a point every few metres;
// the map needs far fewer, and the shapes are most of network.json.

/** Metres per degree of latitude (and of longitude at the equator). */
const METRES_PER_DEGREE = 111_320;

/** Default tolerance: invisible at street zoom, and it drops most points of a dense feed. */
export const SHAPE_TOLERANCE_M = 3;

/**
 * The line with every point dropped that lies within `toleranceM` metres of the simplified
 * line. The first and last points are always kept. Distances use an equirectangular
 * projection around the line's first point, which is exact enough within a city.
 */
export function simplifyLine(points: [number, number][], toleranceM: number = SHAPE_TOLERANCE_M): [number, number][] {
  if (points.length <= 2) return points;
  const cosLat = Math.cos((points[0][1] * Math.PI) / 180);
  const x = (i: number) => points[i][0] * cosLat * METRES_PER_DEGREE;
  const y = (i: number) => points[i][1] * METRES_PER_DEGREE;
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const tolerance2 = toleranceM * toleranceM;

  // Iterative, so a shape with hundreds of thousands of points cannot overflow the stack.
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length > 0) {
    const [a, b] = stack.pop()!;
    const ax = x(a);
    const ay = y(a);
    const dx = x(b) - ax;
    const dy = y(b) - ay;
    const length2 = dx * dx + dy * dy;
    let farthest = -1;
    let farthest2 = tolerance2;
    for (let i = a + 1; i < b; i++) {
      const px = x(i) - ax;
      const py = y(i) - ay;
      // Distance to the segment a-b (to point a when a and b coincide).
      const t = length2 === 0 ? 0 : Math.max(0, Math.min(1, (px * dx + py * dy) / length2));
      const ex = px - t * dx;
      const ey = py - t * dy;
      const d2 = ex * ex + ey * ey;
      if (d2 > farthest2) {
        farthest2 = d2;
        farthest = i;
      }
    }
    if (farthest >= 0) {
      keep[farthest] = 1;
      stack.push([a, farthest], [farthest, b]);
    }
  }
  return points.filter((_, i) => keep[i] === 1);
}
