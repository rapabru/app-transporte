import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetWarnOnce } from "@/lib/server/warn-once";
import {
  adminToken,
  clientIpHash,
  DEFAULT_MAX_PENDING,
  hashIp,
  ipSalt,
  isAdmin,
  maxPending,
  MIN_ADMIN_TOKEN_LENGTH,
  MIN_SALT_LENGTH,
  publicReportStore,
  reportLimiterFor,
  reportLimiter,
  unknownIpLimiter,
} from "./index";
import { createFailureLimiter, createRateLimiter } from "./ratelimit";

const SALT = "s".repeat(MIN_SALT_LENGTH);
const TOKEN = "t".repeat(MIN_ADMIN_TOKEN_LENGTH);
const prod = { NODE_ENV: "production" };
const dev = { NODE_ENV: "development" };

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  resetWarnOnce();
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => warn.mockRestore());

describe("ipSalt", () => {
  it("is unusable in production when missing, and warns once", () => {
    expect(ipSalt(prod)).toBeNull();
    expect(ipSalt(prod)).toBeNull();
    expect(ipSalt({ ...prod, REPORTS_IP_SALT: "" })).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain("REPORTS_IP_SALT");
  });

  it("is unusable in production when shorter than the minimum", () => {
    expect(ipSalt({ ...prod, REPORTS_IP_SALT: "x".repeat(MIN_SALT_LENGTH - 1) })).toBeNull();
    expect(ipSalt({ ...prod, REPORTS_IP_SALT: SALT })).toBe(SALT);
  });

  it("keeps a default salt in development and tests", () => {
    expect(ipSalt(dev)).toBeTruthy();
    expect(ipSalt({ NODE_ENV: "test" })).toBeTruthy();
    expect(ipSalt({})).toBeTruthy();
    expect(warn).not.toHaveBeenCalled();
  });

  it("uses a configured salt in development even if it is short", () => {
    expect(ipSalt({ ...dev, REPORTS_IP_SALT: "abc" })).toBe("abc");
  });
});

describe("hashIp", () => {
  it("throws in production without a valid salt instead of using a public constant", () => {
    expect(() => hashIp("203.0.113.7", prod)).toThrow();
    expect(() => hashIp("203.0.113.7", { ...prod, REPORTS_IP_SALT: "short" })).toThrow();
  });

  it("depends on the salt and on the address", () => {
    const a = hashIp("203.0.113.7", { ...prod, REPORTS_IP_SALT: SALT });
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(hashIp("203.0.113.7", { ...prod, REPORTS_IP_SALT: SALT })).toBe(a);
    expect(hashIp("203.0.113.8", { ...prod, REPORTS_IP_SALT: SALT })).not.toBe(a);
    expect(hashIp("203.0.113.7", { ...prod, REPORTS_IP_SALT: "z".repeat(MIN_SALT_LENGTH) })).not.toBe(a);
    // The development default must not be what production hashes with.
    expect(hashIp("203.0.113.7", dev)).not.toBe(a);
  });

  it("clientIpHash follows the trusted address, not a forged first x-forwarded-for entry", () => {
    const env = { ...prod, REPORTS_IP_SALT: SALT };
    const req = (xff: string) => new Request("http://x", { headers: { "x-forwarded-for": xff } });
    expect(clientIpHash(req("6.6.6.6, 192.0.2.9"), env)).toBe(clientIpHash(req("7.7.7.7, 192.0.2.9"), env));
    expect(clientIpHash(req("192.0.2.9"), env)).toBe(hashIp("192.0.2.9", env));
  });
});

describe("publicReportStore", () => {
  const supabase = { SUPABASE_URL: "https://x.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "key" };

  it("is closed in production without a valid salt, even with storage configured", () => {
    expect(publicReportStore({ ...prod, ...supabase })).toBeNull();
    expect(publicReportStore({ ...prod, ...supabase, REPORTS_IP_SALT: "short" })).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("opens in production with storage and a valid salt", () => {
    expect(publicReportStore({ ...prod, ...supabase, REPORTS_IP_SALT: SALT })).not.toBeNull();
  });

  it("stays closed in production without storage, and works in memory in development", () => {
    expect(publicReportStore({ ...prod, REPORTS_IP_SALT: SALT })).toBeNull();
    expect(publicReportStore(dev)).not.toBeNull();
  });
});

describe("maxPending", () => {
  it("defaults to 500 and reads REPORTS_MAX_PENDING", () => {
    expect(maxPending({})).toBe(DEFAULT_MAX_PENDING);
    expect(DEFAULT_MAX_PENDING).toBe(500);
    expect(maxPending({ REPORTS_MAX_PENDING: "" })).toBe(500);
    expect(maxPending({ REPORTS_MAX_PENDING: " 120 " })).toBe(120);
    expect(warn).not.toHaveBeenCalled();
  });

  it("ignores values that are not positive integers, warning once", () => {
    for (const bad of ["0", "-5", "1.5", "50abc", "lots"]) expect(maxPending({ REPORTS_MAX_PENDING: bad })).toBe(500);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe("admin token", () => {
  const req = (token: string) => new Request("http://x", { headers: { authorization: `Bearer ${token}` } });

  it("counts as not configured below the minimum length, in every environment", () => {
    const short = "s".repeat(MIN_ADMIN_TOKEN_LENGTH - 1);
    for (const env of [dev, prod, { NODE_ENV: "test" }, {}]) {
      expect(adminToken({ ...env, ADMIN_TOKEN: short })).toBeNull();
      expect(isAdmin(req(short), { ...env, ADMIN_TOKEN: short })).toBe(false);
    }
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain("ADMIN_TOKEN");
  });

  it("opens with a long enough token, and only for that exact token", () => {
    for (const env of [dev, prod]) {
      expect(isAdmin(req(TOKEN), { ...env, ADMIN_TOKEN: TOKEN })).toBe(true);
      expect(isAdmin(req(`${TOKEN}x`), { ...env, ADMIN_TOKEN: TOKEN })).toBe(false);
    }
  });

  it("is silently closed when unset", () => {
    expect(adminToken({})).toBeNull();
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("rate limiter", () => {
  it("reports how long a limited key must wait and consumes nothing while asking", () => {
    let t = 0;
    const allow = createRateLimiter(2, 10_000, () => t);
    expect(allow.retryAfterSec("a")).toBe(0);
    allow("a");
    expect(allow.retryAfterSec("a")).toBe(0);
    allow("a");
    expect(allow("a")).toBe(false);
    expect(allow.retryAfterSec("a")).toBe(10);
    t = 2_500;
    expect(allow.retryAfterSec("a")).toBe(8);
    expect(allow.retryAfterSec("other")).toBe(0);
    t = 10_000;
    expect(allow.retryAfterSec("a")).toBe(0);
    expect(allow("a")).toBe(true);
  });

  it("keeps a bounded number of keys, forgetting the oldest first", () => {
    const allow = createRateLimiter(1, 10_000, () => 0, 2);
    allow("a");
    expect(allow("a")).toBe(false);
    allow("b");
    allow("c"); // full: "a", the oldest, goes
    expect(allow("a")).toBe(true); // forgotten, so it starts over (and now pushes "b" out)
    expect(allow("c")).toBe(false); // still counted
  });

  it("never runs unbounded, whatever the cap it is given", () => {
    // A cap of 0 acts as 1: only the newest key is remembered.
    const tiny = createRateLimiter(1, 10_000, () => 0, 0);
    tiny("a");
    tiny("b");
    expect(tiny("a")).toBe(true); // forgotten when "b" arrived

    // NaN and Infinity fall back to the default cap (10 000) instead of switching the bound off.
    for (const cap of [Number.NaN, Number.POSITIVE_INFINITY]) {
      const allow = createRateLimiter(1, 10_000, () => 0, cap);
      for (let i = 0; i < 10_050; i++) allow(`k${i}`);
      expect(allow("k10049")).toBe(false); // the newest is still counted
      expect(allow("k0")).toBe(true); // the oldest was dropped to stay within the cap
    }
  });

  it("drops expired keys before live ones when it is full", () => {
    let t = 0;
    const allow = createRateLimiter(1, 1_000, () => t, 2);
    allow("a");
    t = 500;
    allow("b");
    t = 1_001; // "a" expired, "b" is live
    allow("c");
    expect(allow("b")).toBe(false);
  });

  it("uses a separate, looser limiter for clients without an address", () => {
    expect(reportLimiterFor("203.0.113.7")).toBe(reportLimiter);
    expect(reportLimiterFor("unknown")).toBe(unknownIpLimiter);
  });
});

describe("failure limiter", () => {
  it("blocks a key once it reaches the number of failures, and only that key", () => {
    const limiter = createFailureLimiter(3, 60_000, () => 0);
    for (let i = 0; i < 2; i++) limiter.fail("a");
    expect(limiter.retryAfterSec("a")).toBe(0);
    limiter.fail("a");
    expect(limiter.retryAfterSec("a")).toBe(60);
    expect(limiter.retryAfterSec("b")).toBe(0);
  });

  it("consumes nothing when asked, however often", () => {
    const limiter = createFailureLimiter(2, 60_000, () => 0);
    limiter.fail("a");
    for (let i = 0; i < 50; i++) expect(limiter.retryAfterSec("a")).toBe(0);
    limiter.fail("a");
    expect(limiter.retryAfterSec("a")).toBe(60);
  });

  it("frees the key when the window ends, without letting later failures extend it", () => {
    let t = 0;
    const limiter = createFailureLimiter(2, 60_000, () => t);
    limiter.fail("a");
    limiter.fail("a");
    t = 30_000;
    limiter.fail("a"); // made while blocked
    expect(limiter.retryAfterSec("a")).toBe(30);
    t = 60_000;
    expect(limiter.retryAfterSec("a")).toBe(0);
    limiter.fail("a");
    expect(limiter.retryAfterSec("a")).toBe(0); // a fresh window starts from one failure
  });

  it("keeps a bounded number of keys", () => {
    const limiter = createFailureLimiter(1, 60_000, () => 0, 2);
    limiter.fail("a");
    expect(limiter.retryAfterSec("a")).toBe(60);
    limiter.fail("b");
    limiter.fail("c"); // full: "a", the oldest, is forgotten
    expect(limiter.retryAfterSec("a")).toBe(0);
    expect(limiter.retryAfterSec("c")).toBe(60);
  });
});
