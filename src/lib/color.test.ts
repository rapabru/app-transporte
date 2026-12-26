import { describe, expect, it } from "vitest";
import { contrast, readableText } from "./color";

describe("readableText", () => {
  it("keeps the feed's colour when it can be read", () => {
    expect(readableText("#0000ff", "#ffffff")).toBe("#ffffff");
    expect(readableText("#fdd835", "#222222")).toBe("#222222");
  });

  it("changes white over a light blue or green, and black over a dark one", () => {
    expect(readableText("#1e88e5", "#ffffff")).toBe("#000000");
    expect(readableText("#16a34a", "#ffffff")).toBe("#000000");
    expect(readableText("#0e7490", "#111111")).toBe("#ffffff");
  });

  it("can be read over any grey", () => {
    for (let v = 0; v < 256; v++) {
      const grey = `#${v.toString(16).padStart(2, "0").repeat(3)}`;
      expect(contrast(grey, readableText(grey, "#808080")), grey).toBeGreaterThanOrEqual(4.5);
    }
  });
});
