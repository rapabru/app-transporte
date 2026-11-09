import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clientIp, UNKNOWN_IP } from "./client-ip";
import { resetWarnOnce } from "./warn-once";

const req = (headers: Record<string, string> = {}) => new Request("http://x", { headers });

describe("clientIp", () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    resetWarnOnce();
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => warn.mockRestore());

  it("prefers x-real-ip over x-forwarded-for", () => {
    expect(clientIp(req({ "x-real-ip": "203.0.113.7", "x-forwarded-for": "198.51.100.1, 192.0.2.9" }))).toBe("203.0.113.7");
  });

  it("uses the LAST x-forwarded-for entry, the one added by the nearest proxy", () => {
    expect(clientIp(req({ "x-forwarded-for": "198.51.100.1" }))).toBe("198.51.100.1");
    // A client can prepend whatever it likes; that must not pick the bucket.
    expect(clientIp(req({ "x-forwarded-for": "6.6.6.6, 7.7.7.7, 192.0.2.9" }))).toBe("192.0.2.9");
    expect(clientIp(req({ "x-forwarded-for": "6.6.6.6 ,  192.0.2.9 " }))).toBe("192.0.2.9");
  });

  it("never falls back to an earlier, client-written entry when the last one is unusable", () => {
    expect(clientIp(req({ "x-forwarded-for": `6.6.6.6, ${"9".repeat(100)}` }))).toBe(UNKNOWN_IP);
  });

  it("ignores empty segments and normalizes case and ports", () => {
    expect(clientIp(req({ "x-forwarded-for": "6.6.6.6, 192.0.2.9, " }))).toBe("192.0.2.9");
    expect(clientIp(req({ "x-real-ip": "2001:DB8::1" }))).toBe("2001:db8::1");
    expect(clientIp(req({ "x-real-ip": "203.0.113.7:51234" }))).toBe("203.0.113.7");
    expect(clientIp(req({ "x-real-ip": "[2001:db8::1]:443" }))).toBe("2001:db8::1");
  });

  it("skips an absurdly long x-real-ip and uses x-forwarded-for instead", () => {
    expect(clientIp(req({ "x-real-ip": "a".repeat(200), "x-forwarded-for": "192.0.2.9" }))).toBe("192.0.2.9");
  });

  it('answers "unknown" with no headers and warns only once', () => {
    expect(clientIp(req())).toBe(UNKNOWN_IP);
    expect(clientIp(req({ "x-forwarded-for": "  " }))).toBe(UNKNOWN_IP);
    expect(clientIp(req())).toBe(UNKNOWN_IP);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("does not warn when an address is present", () => {
    clientIp(req({ "x-real-ip": "203.0.113.7" }));
    expect(warn).not.toHaveBeenCalled();
  });
});
