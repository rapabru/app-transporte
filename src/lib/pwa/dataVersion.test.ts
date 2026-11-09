import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { networkVersion } from "@/lib/data/queries";
import { announceDataVersion, dataVersionMessage, withDataVersion } from "./dataVersion";

const GENERATED_AT = "2026-11-09T04:44:13.123Z";

describe("withDataVersion", () => {
  it("appends the encoded version as ?v=", () => {
    expect(withDataVersion("/data/amba/routing.json", GENERATED_AT)).toBe(
      "/data/amba/routing.json?v=2026-11-09T04%3A44%3A13.123Z",
    );
    // The service worker reads it back through URLSearchParams, so it must round-trip.
    const url = new URL(withDataVersion("/data/amba/routing.json", GENERATED_AT), "https://x.test");
    expect(url.searchParams.get("v")).toBe(GENERATED_AT);
  });

  it("leaves the URL plain when the version is unknown", () => {
    expect(withDataVersion("/data/amba/routing.json", undefined)).toBe("/data/amba/routing.json");
    expect(withDataVersion("/data/amba/routing.json", null)).toBe("/data/amba/routing.json");
    expect(withDataVersion("/data/amba/routing.json", "")).toBe("/data/amba/routing.json");
  });
});

describe("networkVersion", () => {
  it("reads generatedAt from the cached network query of that region only", () => {
    const client = new QueryClient();
    client.setQueryData(["network", "amba"], { region: "amba", generatedAt: GENERATED_AT });
    expect(networkVersion(client, "amba")).toBe(GENERATED_AT);
    expect(networkVersion(client, "laplata")).toBeUndefined();
  });
});

describe("announceDataVersion", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("builds the message the service worker expects", () => {
    expect(dataVersionMessage("amba", GENERATED_AT)).toEqual({ type: "data-version", region: "amba", version: GENERATED_AT });
  });

  it("posts it to the active worker", async () => {
    const postMessage = vi.fn();
    vi.stubGlobal("navigator", { serviceWorker: { getRegistration: async () => ({ active: { postMessage } }), controller: null } });
    await announceDataVersion("amba", GENERATED_AT);
    expect(postMessage).toHaveBeenCalledWith({ type: "data-version", region: "amba", version: GENERATED_AT });
  });

  it("falls back to the controller when there is no registration", async () => {
    const postMessage = vi.fn();
    vi.stubGlobal("navigator", { serviceWorker: { getRegistration: async () => undefined, controller: { postMessage } } });
    await announceDataVersion("laplata", GENERATED_AT);
    expect(postMessage).toHaveBeenCalledOnce();
  });

  it("does nothing without a worker, without a version or when the lookup fails", async () => {
    vi.stubGlobal("navigator", {});
    await expect(announceDataVersion("amba", GENERATED_AT)).resolves.toBeUndefined();

    const postMessage = vi.fn();
    vi.stubGlobal("navigator", { serviceWorker: { getRegistration: async () => ({ active: { postMessage } }) } });
    await announceDataVersion("amba", undefined);
    expect(postMessage).not.toHaveBeenCalled();

    vi.stubGlobal("navigator", {
      serviceWorker: {
        getRegistration: async () => {
          throw new Error("denied");
        },
      },
    });
    await expect(announceDataVersion("amba", GENERATED_AT)).resolves.toBeUndefined();
  });
});
