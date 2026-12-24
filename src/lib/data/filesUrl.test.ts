import { describe, expect, it } from "vitest";
import { departuresPath, parseBaseUrl } from "./filesUrl";

const BUCKET = "https://abc.supabase.co/storage/v1/object/public/transito-datos";

describe("parseBaseUrl", () => {
  it("accepts https (and http on localhost) and drops trailing slashes", () => {
    expect(parseBaseUrl(`${BUCKET}/`)).toBe(BUCKET);
    expect(parseBaseUrl("http://localhost:54321/storage/v1/object/public/x")).toBe(
      "http://localhost:54321/storage/v1/object/public/x",
    );
  });

  it("refuses anything else, so a bad value falls back to /data", () => {
    for (const bad of [undefined, "", "not a url", "http://abc.supabase.co/x", "javascript:alert(1)", `${BUCKET}?a=1`, "https://u:p@x.co/y"]) {
      expect(parseBaseUrl(bad), String(bad)).toBeNull();
    }
  });
});

describe("departuresPath", () => {
  it("serves from the app without a base, and from the bucket with one", () => {
    expect(departuresPath("amba", "amba__subte__1000.json", null)).toBe("/data/amba/departures/amba__subte__1000.json");
    expect(departuresPath("amba", "amba__subte__1000.json", BUCKET)).toBe(`${BUCKET}/amba/departures/amba__subte__1000.json`);
  });
});
