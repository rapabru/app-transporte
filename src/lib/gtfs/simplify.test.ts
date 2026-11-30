import { describe, expect, it } from "vitest";
import { simplifyLine } from "./simplify";

const metre = 1 / 111_320; // degrees of latitude

describe("simplifyLine", () => {
  it("drops points closer than the tolerance to the line and keeps the corners", () => {
    const line: [number, number][] = [];
    // 1 km north along a street with 1 m of jitter, then 1 km east.
    for (let i = 0; i <= 100; i++) line.push([-58.4 + (i % 2) * metre, -34.6 + i * 10 * metre]);
    for (let i = 1; i <= 100; i++) line.push([-58.4 + i * 12 * metre, -34.6 + 1000 * metre]);
    const simplified = simplifyLine(line, 3);
    expect(simplified[0]).toEqual(line[0]);
    expect(simplified[simplified.length - 1]).toEqual(line[line.length - 1]);
    expect(simplified).toContainEqual(line[100]); // the corner
    expect(simplified.length).toBeLessThanOrEqual(4);
  });

  it("keeps a detour wider than the tolerance", () => {
    const line: [number, number][] = [
      [-58.4, -34.6],
      [-58.4 + 20 * metre, -34.6 + 50 * metre],
      [-58.4, -34.6 + 100 * metre],
    ];
    expect(simplifyLine(line, 3)).toEqual(line);
  });

  it("handles lines of one or two points and repeated points", () => {
    expect(simplifyLine([[1, 2]])).toEqual([[1, 2]]);
    const repeated: [number, number][] = [[1, 2], [1, 2], [1, 2]];
    expect(simplifyLine(repeated)).toEqual([[1, 2], [1, 2]]);
  });
});
