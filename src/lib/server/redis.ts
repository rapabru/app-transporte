// Minimal Redis client over the Upstash REST API, using fetch only. It is
// optional: without its environment variables nothing calls it and every
// caller keeps its in-memory behaviour.
//
// Upstash REST: POST <url> with a JSON array holding one command, e.g.
// ["SET","k","v","PX","15000"], and `Authorization: Bearer <token>`. The answer
// is {"result": ...} or {"error": "..."}.

import { warnOnce } from "./warn-once";

type Env = Record<string, string | undefined>;

export type RedisArg = string | number;

export interface RedisClient {
  /** Runs one command and resolves with its `result`. Rejects with a `RedisError` on any failure. */
  command(args: RedisArg[]): Promise<unknown>;
}

/** A client, or a getter for one, resolved on every use; null or undefined means "memory only". */
export type RedisSource = RedisClient | null | undefined | (() => RedisClient | null | undefined);

export function resolveRedis(source: RedisSource): RedisClient | null {
  return (typeof source === "function" ? source() : source) ?? null;
}

/** Every key this app writes starts with this, so a shared database stays tidy. */
export const KEY_PREFIX = "transito:";

export function redisKey(...parts: string[]): string {
  return KEY_PREFIX + parts.join(":");
}

/**
 * A request slower than this is abandoned: Redis is a shortcut, and waiting on
 * it must never cost more than going without it.
 */
export const DEFAULT_TIMEOUT_MS = 300;

/**
 * After a failure, Redis is left alone for this long and callers go straight
 * to their fallback, so an outage does not add a timeout to every request.
 */
export const DEFAULT_COOLDOWN_MS = 30_000;

/** Errors from this client. Their messages never carry the token. */
export class RedisError extends Error {
  override name = "RedisError";
}

export interface RedisConfig {
  url: string;
  token: string;
}

/** Variable pairs that may configure Redis, in order of preference. The second is what Vercel's integration sets. */
const ENV_PAIRS = [
  ["UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN"],
  ["KV_REST_API_URL", "KV_REST_API_TOKEN"],
] as const;

/**
 * Connection settings from the environment, or null to stay in memory. A pair
 * counts only when both halves are set; half a pair is reported once and
 * ignored. Messages name variables, never their values.
 */
export function redisConfig(env: Env = process.env): RedisConfig | null {
  let found: RedisConfig | null = null;
  for (const [urlVar, tokenVar] of ENV_PAIRS) {
    const url = env[urlVar]?.trim();
    const token = env[tokenVar]?.trim();
    if (url && token) {
      if (found) continue;
      if (!isHttpUrl(url)) {
        warnOnce(`redis-bad-url-${urlVar}`, `[redis] ${urlVar} is not an http(s) URL: ignored.`);
        continue;
      }
      found = { url: url.replace(/\/+$/, ""), token };
    } else if (url || token) {
      const missing = url ? tokenVar : urlVar;
      warnOnce(
        `redis-partial-${urlVar}`,
        `[redis] ${url ? urlVar : tokenVar} is set but ${missing} is not: that pair is ignored` +
          " (with no complete pair, the cache and rate limits stay in memory).",
      );
    }
  }
  return found;
}

function isHttpUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value);
    return protocol === "https:" || protocol === "http:";
  } catch {
    return false;
  }
}

export interface RedisClientOptions extends RedisConfig {
  timeoutMs?: number;
  cooldownMs?: number;
  /** Defaults to the global fetch, looked up on every call so tests can stub it. */
  fetch?: typeof fetch;
  clock?: () => number;
  /** Where outage notices go. Defaults to console.warn. */
  warn?: (message: string) => void;
}

export function createRedisClient(options: RedisClientOptions): RedisClient {
  const { url, token } = options;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const cooldownMs = options.cooldownMs ?? DEFAULT_COOLDOWN_MS;
  const doFetch: typeof fetch = options.fetch ?? ((input, init) => fetch(input, init));
  const clock = options.clock ?? (() => Date.now());
  const warn = options.warn ?? ((message: string) => console.warn(message));

  let pausedUntil = 0;
  // One notice per outage, not one per request: set on the first failure,
  // cleared by the next success.
  let failing = false;

  /** Removes the token from any text that is about to leave this module. */
  const scrub = (text: string) => (token ? text.split(token).join("[redacted]") : text);

  function fail(reason: string): never {
    pausedUntil = clock() + cooldownMs;
    const safe = scrub(reason);
    if (!failing) {
      failing = true;
      warn(
        `[redis] request failed (${safe}). Until Redis answers again the arrivals cache stays in memory` +
          ` and report rate limits let requests through; retrying in ${Math.round(cooldownMs / 1000)} s.`,
      );
    }
    throw new RedisError(safe);
  }

  async function command(args: RedisArg[]): Promise<unknown> {
    if (clock() < pausedUntil) throw new RedisError("paused after a recent failure");

    let res: Response;
    try {
      res = await doFetch(url, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(args.map(String)),
        signal: AbortSignal.timeout(timeoutMs),
        cache: "no-store",
      });
    } catch (err) {
      const name = err instanceof Error ? err.name : "";
      if (name === "TimeoutError" || name === "AbortError") fail(`no answer within ${timeoutMs} ms`);
      fail(`network error: ${err instanceof Error ? err.message : String(err)}`);
    }

    let body: unknown;
    try {
      body = await res.json();
    } catch {
      body = undefined;
    }
    const error = body && typeof body === "object" && "error" in body ? String((body as { error: unknown }).error) : null;
    if (!res.ok) fail(`HTTP ${res.status}${error ? `: ${error}` : ""}`);
    if (error !== null) fail(`Redis error: ${error}`);
    if (!body || typeof body !== "object" || !("result" in body)) fail("unexpected answer");

    failing = false;
    return (body as { result: unknown }).result;
  }

  return { command };
}

// One client per process, so the outage notice and the cooldown are shared by
// every caller (and by routes bundled with their own copy of this module).
const g = globalThis as { __redisClient?: { key: string; client: RedisClient } };

/** The process-wide client when Redis is configured; null otherwise (memory only). */
export function sharedRedis(env: Env = process.env): RedisClient | null {
  const config = redisConfig(env);
  if (!config) return null;
  const key = `${config.url}\n${config.token}`;
  if (g.__redisClient?.key !== key) g.__redisClient = { key, client: createRedisClient(config) };
  return g.__redisClient.client;
}
