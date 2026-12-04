import { createHash } from "node:crypto";
import { clientIp } from "@/lib/server/client-ip";
import { sharedRedis } from "@/lib/server/redis";
import { hashIp, ipSalt, isAdmin } from "./index";
import { createSharedFailureLimiter, type SharedFailureLimiter } from "./ratelimit";

/** Failed admin attempts allowed per client address within the window. */
export const ADMIN_MAX_FAILURES = 10;
export const ADMIN_FAILURE_WINDOW_MS = 15 * 60 * 1000;

// Shared through globalThis: the admin routes may be bundled separately (always
// in dev), and guessing must not get a fresh budget per endpoint. With Redis
// configured the counts live there, so every instance shares them too.
const g = globalThis as { __adminFailures?: SharedFailureLimiter };

export function adminFailures(): SharedFailureLimiter {
  return (g.__adminFailures ??= createSharedFailureLimiter(ADMIN_MAX_FAILURES, ADMIN_FAILURE_WINDOW_MS, {
    name: "admin",
    redis: () => sharedRedis(),
  }));
}

/**
 * The limiter key of a client: never the address in the clear, since with Redis it is stored
 * outside the app. Salted like the reports when the salt is set; otherwise a plain hash, which
 * only lives for the 15-minute window.
 */
export function adminFailureKey(ip: string, env: Record<string, string | undefined> = process.env): string {
  if (ipSalt(env)) return hashIp(ip, env);
  return createHash("sha256").update(`admin:${ip}`).digest("hex");
}

/** Admin answers are private and must never be cached nor indexed. */
const ADMIN_HEADERS = { "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow" };

export function adminJson(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return Response.json(body, { status, headers: { ...ADMIN_HEADERS, ...headers } });
}

/**
 * Gate for every admin endpoint. Returns the response to send when access is
 * denied, or null when the caller may go on.
 *
 * - A client that already made `ADMIN_MAX_FAILURES` wrong attempts is refused
 *   with 429 + Retry-After WITHOUT looking at its token: otherwise it could
 *   keep guessing and learn the answer from the first 200.
 * - A wrong or missing token is one failed attempt. A correct one is never
 *   counted, nor does it reset the count, so a shared address cannot wipe a
 *   guesser's failures by logging in legitimately.
 * - Clients without an address share one bucket (see `clientIp`): a guesser
 *   there can lock out the admin, which is the safe side of that trade.
 */
export async function guardAdmin(
  req: Request,
  env: Record<string, string | undefined> = process.env,
): Promise<Response | null> {
  const key = adminFailureKey(clientIp(req), env);
  const limiter = adminFailures();
  const wait = await limiter.retryAfterSec(key);
  if (wait > 0) {
    return adminJson({ error: "Demasiados intentos fallidos", retryAfterSec: wait }, 429, { "Retry-After": String(wait) });
  }
  if (isAdmin(req, env)) return null;
  await limiter.fail(key);
  return adminJson({ error: "No autorizado" }, 401);
}
