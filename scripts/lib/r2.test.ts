import { afterEach, describe, expect, it, vi } from "vitest";
import { r2FromEnv, signedHeaders } from "./r2";

afterEach(() => vi.unstubAllGlobals());

describe("signedHeaders", () => {
  // The examples of "Authenticating Requests: Using the Authorization Header" in the Amazon S3 API reference.
  const credentials = { accessKeyId: "AKIAIOSFODNN7EXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY" };
  const now = new Date("2013-05-24T00:00:00Z");
  const signature = (request: Parameters<typeof signedHeaders>[0]) =>
    signedHeaders(request, credentials, "us-east-1", now).Authorization.split("Signature=")[1];

  it("signs a GET of a range like the published example", () => {
    const request = { method: "GET", url: "https://examplebucket.s3.amazonaws.com/test.txt", headers: { Range: "bytes=0-9" } };
    expect(signature(request)).toBe("f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41");
  });

  it("signs a PUT with a body like the published example", () => {
    const request = {
      method: "PUT",
      url: "https://examplebucket.s3.amazonaws.com/test%24file.text",
      headers: { Date: "Fri, 24 May 2013 00:00:00 GMT", "x-amz-storage-class": "REDUCED_REDUNDANCY" },
      body: "Welcome to Amazon S3.",
    };
    expect(signature(request)).toBe("98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd");
  });
});

describe("r2FromEnv", () => {
  const env = { R2_ACCOUNT_ID: "a".repeat(32), R2_BUCKET: "transito", R2_ACCESS_KEY_ID: "id", R2_SECRET_ACCESS_KEY: "muy-secreta" };

  it("names what is missing or wrong, never the values", () => {
    expect(() => r2FromEnv({ ...env, R2_BUCKET: "", R2_SECRET_ACCESS_KEY: undefined })).toThrow(/^Falta R2_BUCKET, R2_SECRET_ACCESS_KEY /);
    expect(() => r2FromEnv({ ...env, R2_ACCOUNT_ID: "malo.test/" })).toThrow(/^(?!.*malo)/);
  });

  it("tells a missing object from a failure", async () => {
    const answers = [new Response("", { status: 404 }), new Response("AccessDenied", { status: 403 })];
    vi.stubGlobal("fetch", vi.fn(async () => answers.shift()!));
    const bucket = r2FromEnv(env);
    expect(await bucket.get("data/amba/departures-manifest.json")).toBeNull();
    await expect(bucket.get("data/amba/departures-manifest.json")).rejects.toThrow("HTTP 403 AccessDenied");
  });

  it("tries again, signing anew, when the bucket is busy", async () => {
    vi.useFakeTimers();
    try {
      const answers = [new Response("", { status: 503 }), new Response("")];
      const fetchSpy = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => answers.shift()!);
      vi.stubGlobal("fetch", fetchSpy);
      const done = r2FromEnv(env).put("maps/a.pmtiles", new Uint8Array([1]), "application/vnd.pmtiles");
      await vi.runAllTimersAsync();
      await done;
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      const [first, second] = fetchSpy.mock.calls.map(([, init]) => (init.headers as Record<string, string>)["x-amz-date"]);
      expect(second > first).toBe(true);
      expect(fetchSpy.mock.calls[0][0]).toBe(`https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com/transito/maps/a.pmtiles`);
    } finally {
      vi.useRealTimers();
    }
  });
});
