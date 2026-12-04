import { createHash, timingSafeEqual } from "node:crypto";
import { clientIp, UNKNOWN_IP } from "@/lib/server/client-ip";
import { sharedRedis } from "@/lib/server/redis";
import { warnOnce } from "@/lib/server/warn-once";
import { createSharedRateLimiter, type SharedRateLimiter } from "./ratelimit";
import { createMemoryStore, createSupabaseStore } from "./store";
import type { ReportStore } from "./types";

type Env = Record<string, string | undefined>;

// Routes may be bundled separately (always in dev), each with its own module
// copy; a global keeps the in-memory store shared between them.
const g = globalThis as { __reportStore?: ReportStore | null };

/** Shortest `REPORTS_IP_SALT` accepted in production. */
export const MIN_SALT_LENGTH = 16;
/** Shortest `ADMIN_TOKEN` that counts as configured, in any environment. */
export const MIN_ADMIN_TOKEN_LENGTH = 24;

/** Development-only fallback. It is public, so production never uses it. */
const DEV_SALT = "dev-only-ip-salt";

/**
 * Supabase when `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are set; an
 * in-memory store in development; nothing in production, so reports are never
 * silently dropped into a store that forgets them.
 */
export function reportStore(env: Env = process.env): ReportStore | null {
  if (env === process.env && g.__reportStore !== undefined) return g.__reportStore;
  let store: ReportStore | null;
  if (env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY) store = createSupabaseStore(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
  else store = env.NODE_ENV === "production" ? null : createMemoryStore();
  if (env === process.env) g.__reportStore = store;
  return store;
}

/**
 * Salt for hashing client IPs, or null when none may be used. A salt that
 * everybody knows makes the hash of an IPv4 address trivially reversible (only
 * 2^32 candidates), so in production a missing or short `REPORTS_IP_SALT` means
 * "no salt" and reports stay off. Development keeps a default salt.
 */
export function ipSalt(env: Env = process.env): string | null {
  const salt = env.REPORTS_IP_SALT;
  if (env.NODE_ENV !== "production") return salt || DEV_SALT;
  if (salt && salt.length >= MIN_SALT_LENGTH) return salt;
  warnOnce(
    "reports-ip-salt",
    `[reports] REPORTS_IP_SALT is missing or shorter than ${MIN_SALT_LENGTH} characters: community reports are disabled.`,
  );
  return null;
}

/**
 * The store the public endpoints may use: `reportStore()`, but only while a
 * valid salt exists. Admin routes use `reportStore()` directly, so moderation
 * and retention keep working over data that was already collected.
 */
export function publicReportStore(env: Env = process.env): ReportStore | null {
  const salt = ipSalt(env);
  const store = reportStore(env);
  return salt && store ? store : null;
}

/** Salted hash of a client address. Throws without a valid salt, so it can never be made with a public constant. */
export function hashIp(ip: string, env: Env = process.env): string {
  const salt = ipSalt(env);
  if (!salt) throw new Error("REPORTS_IP_SALT is not usable");
  return createHash("sha256").update(`${salt}:${ip}`).digest("hex");
}

export function clientIpHash(req: Request, env: Env = process.env): string {
  return hashIp(clientIp(req), env);
}

const HOUR_MS = 60 * 60 * 1000;

// Shared through globalThis, like the store: routes may be bundled separately (always in
// dev), and compiling another route must not hand every client a fresh budget. With
// Redis configured the counts live there and every instance shares them.
const sharedLimiters = globalThis as {
  __reportLimiters?: { perClient: SharedRateLimiter; unknown: SharedRateLimiter };
};
const limiters = (sharedLimiters.__reportLimiters ??= {
  perClient: createSharedRateLimiter(5, HOUR_MS, { name: "reports", redis: () => sharedRedis() }),
  unknown: createSharedRateLimiter(30, HOUR_MS, { name: "reports-unknown", redis: () => sharedRedis() }),
});

/** 5 reports per hour per client. */
export const reportLimiter = limiters.perClient;

/**
 * Requests with no client address (see `clientIp`) all share one bucket, so it
 * gets more room than the per-client limit; it is still bounded.
 */
export const unknownIpLimiter = limiters.unknown;

export function reportLimiterFor(ip: string): SharedRateLimiter {
  return ip === UNKNOWN_IP ? unknownIpLimiter : reportLimiter;
}

/** Reports waiting for moderation beyond which new ones are refused. */
export const DEFAULT_MAX_PENDING = 500;

/** `REPORTS_MAX_PENDING`, or the default when it is unset or not a positive integer. */
export function maxPending(env: Env = process.env): number {
  const raw = env.REPORTS_MAX_PENDING?.trim();
  if (!raw) return DEFAULT_MAX_PENDING;
  const n = Number(raw);
  if (Number.isInteger(n) && n >= 1) return n;
  warnOnce(
    "reports-max-pending",
    `[reports] REPORTS_MAX_PENDING="${raw}" is not a positive integer: using ${DEFAULT_MAX_PENDING}.`,
  );
  return DEFAULT_MAX_PENDING;
}

/** `ADMIN_TOKEN` when it is long enough to resist guessing; null keeps the admin closed. */
export function adminToken(env: Env = process.env): string | null {
  const token = env.ADMIN_TOKEN;
  if (!token) return null;
  if (token.length < MIN_ADMIN_TOKEN_LENGTH) {
    warnOnce(
      "admin-token-short",
      `[reports] ADMIN_TOKEN is shorter than ${MIN_ADMIN_TOKEN_LENGTH} characters: the admin area stays closed.`,
    );
    return null;
  }
  return token;
}

/** Admin access is a single shared token in `ADMIN_TOKEN`; unset or too short means closed. */
export function isAdmin(req: Request, env: Env = process.env): boolean {
  const expected = adminToken(env);
  if (!expected) return false;
  return bearerMatches(req, expected);
}

/** Whether the request carries `Authorization: Bearer <expected>`, compared in constant time. */
export function bearerMatches(req: Request, expected: string): boolean {
  const given = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}
