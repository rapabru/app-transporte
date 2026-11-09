import { describe, expect, it } from "vitest";
import { nextActiveIndex } from "./useSearch";

describe("nextActiveIndex", () => {
  it("moves down one option and wraps from the last to the first", () => {
    expect(nextActiveIndex("ArrowDown", 0, 3)).toBe(1);
    expect(nextActiveIndex("ArrowDown", 1, 3)).toBe(2);
    expect(nextActiveIndex("ArrowDown", 2, 3)).toBe(0);
  });

  it("moves up one option and wraps from the first to the last", () => {
    expect(nextActiveIndex("ArrowUp", 2, 3)).toBe(1);
    expect(nextActiveIndex("ArrowUp", 1, 3)).toBe(0);
    expect(nextActiveIndex("ArrowUp", 0, 3)).toBe(2);
  });

  it("enters the list from 'no option highlighted'", () => {
    expect(nextActiveIndex("ArrowDown", -1, 3)).toBe(0);
    expect(nextActiveIndex("ArrowUp", -1, 3)).toBe(2);
  });

  it("jumps to the ends with Home and End from anywhere", () => {
    for (const current of [-1, 0, 1, 2]) {
      expect(nextActiveIndex("Home", current, 3)).toBe(0);
      expect(nextActiveIndex("End", current, 3)).toBe(2);
    }
  });

  it("stays on the only option and highlights nothing when the list is empty", () => {
    for (const key of ["ArrowDown", "ArrowUp", "Home", "End"] as const) {
      expect(nextActiveIndex(key, 0, 1)).toBe(0);
      expect(nextActiveIndex(key, -1, 1)).toBe(0);
      expect(nextActiveIndex(key, 0, 0)).toBe(-1);
    }
  });
});
