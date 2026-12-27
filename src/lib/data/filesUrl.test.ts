import { describe, expect, it } from "vitest";
import { departuresBases, departuresPaths, parseBaseUrl } from "./filesUrl";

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

describe("departuresBases", () => {
  it("are the departures bucket and the files Worker, in that order, or none", () => {
    expect(departuresBases(BUCKET, "https://files.test")).toEqual([BUCKET, "https://files.test/data"]);
    expect(departuresBases(BUCKET, undefined)).toEqual([BUCKET]);
    expect(departuresBases(undefined, "https://files.test/")).toEqual(["https://files.test/data"]);
    expect(departuresBases("", "https://files.test")).toEqual(["https://files.test/data"]);
    expect(departuresBases(undefined, undefined)).toEqual([]);
  });

  it("does not ask the same place twice", () => {
    expect(departuresBases("https://files.test/data", "https://files.test")).toEqual(["https://files.test/data"]);
  });
});

describe("departuresPaths", () => {
  it("serves from the app without a base, and from the buckets with them", () => {
    expect(departuresPaths("amba", "amba__subte__1000.json", [])).toEqual(["/data/amba/departures/amba__subte__1000.json"]);
    expect(departuresPaths("amba", "x.json", [BUCKET, "https://files.test/data"])).toEqual([
      `${BUCKET}/amba/departures/x.json`,
      "https://files.test/data/amba/departures/x.json",
    ]);
  });
});
