import { describe, expect, it, vi } from "vitest";
import { supportsWebGL2 } from "./webgl";

function canvasWith(context: object | null) {
  const getContext = vi.fn(() => context);
  return { getContext, create: () => ({ getContext }) as unknown as HTMLCanvasElement };
}

describe("supportsWebGL2", () => {
  it("is true when the browser gives a WebGL2 context", () => {
    const { create, getContext } = canvasWith({});
    expect(supportsWebGL2(create)).toBe(true);
    expect(getContext).toHaveBeenCalledWith("webgl2");
  });

  it("is false when the browser has no WebGL2 or has it turned off", () => {
    expect(supportsWebGL2(canvasWith(null).create)).toBe(false);
  });
});
