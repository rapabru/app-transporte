import { createHash, timingSafeEqual } from "node:crypto";
import { createRateLimiter } from "./ratelimit";
import { createMemoryStore, createSupabaseStore } from "./store";
import type { ReportStore } from "./types";

type Env = Record<string, string | undefined>;

// Routes may be bundled separately (always in dev), each with its own module
// copy; a global keeps the in-memory store shared between them.
const g = globalThis as { __reportStore?: ReportStore | null };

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

/** 5 reports per hour per client. */
export const reportLimiter = createRateLimiter(5, 60 * 60 * 1000);

export function clientIpHash(req: Request, env: Env = process.env): string {
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  return createHash("sha256").update(`${env.REPORTS_IP_SALT ?? "dev-salt"}:${ip}`).digest("hex");
}

/** Admin access is a single shared token in `ADMIN_TOKEN`; unset means closed. */
export function isAdmin(req: Request, env: Env = process.env): boolean {
  const expected = env.ADMIN_TOKEN;
  if (!expected) return false;
  const given = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}
