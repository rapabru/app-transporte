import { warnOnce } from "@/lib/server/warn-once";
import { bearerMatches } from "./index";

type Env = Record<string, string | undefined>;

/** Shortest `CRON_SECRET` that counts as configured, in any environment (same bar as `ADMIN_TOKEN`). */
export const MIN_CRON_SECRET_LENGTH = 24;

/** `CRON_SECRET` when it is long enough to resist guessing; null keeps the scheduled routes closed. */
export function cronSecret(env: Env = process.env): string | null {
  const secret = env.CRON_SECRET;
  if (!secret) return null;
  if (secret.length < MIN_CRON_SECRET_LENGTH) {
    warnOnce(
      "cron-secret-short",
      `[reports] CRON_SECRET is shorter than ${MIN_CRON_SECRET_LENGTH} characters: scheduled jobs stay closed.`,
    );
    return null;
  }
  return secret;
}

/** Vercel Cron sends `Authorization: Bearer <CRON_SECRET>` when the variable is set in the project. */
export function isCronRequest(req: Request, env: Env = process.env): boolean {
  const expected = cronSecret(env);
  if (!expected) return false;
  return bearerMatches(req, expected);
}
