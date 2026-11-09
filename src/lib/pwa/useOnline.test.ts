import { afterEach, describe, expect, it, vi } from "vitest";
import { getOnlineSnapshot, subscribeOnline } from "./useOnline";

afterEach(() => vi.unstubAllGlobals());

describe("useOnline plumbing", () => {
  it("reads navigator.onLine", () => {
    vi.stubGlobal("navigator", { onLine: true });
    expect(getOnlineSnapshot()).toBe(true);
    vi.stubGlobal("navigator", { onLine: false });
    expect(getOnlineSnapshot()).toBe(false);
  });

  it("notifies on online and offline events until unsubscribed", () => {
    const target = new EventTarget();
    vi.stubGlobal("window", target);
    const onChange = vi.fn();

    const unsubscribe = subscribeOnline(onChange);
    target.dispatchEvent(new Event("offline"));
    target.dispatchEvent(new Event("online"));
    expect(onChange).toHaveBeenCalledTimes(2);

    unsubscribe();
    target.dispatchEvent(new Event("offline"));
    expect(onChange).toHaveBeenCalledTimes(2);
  });
});
