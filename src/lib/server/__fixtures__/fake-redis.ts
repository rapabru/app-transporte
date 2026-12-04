// A stand-in for the Upstash REST endpoint, for tests: a fetch that answers the
// few commands this app sends, against an in-memory map. No network involved.
import { HIT_SCRIPT, PEEK_SCRIPT } from "@/lib/reports/ratelimit";

export type FakeRedisMode = "up" | "down" | "slow" | "error" | "error-200" | "unauthorized";

export const FAKE_URL = "https://fake-redis.example";

export function createFakeRedis(token: string, clock: () => number = () => Date.now()) {
  const data = new Map<string, { value: string; expiresAt: number | null }>();
  const calls: string[][] = [];
  let mode: FakeRedisMode = "up";

  function live(key: string) {
    const entry = data.get(key);
    if (entry && entry.expiresAt !== null && entry.expiresAt <= clock()) {
      data.delete(key);
      return undefined;
    }
    return entry;
  }

  function run(cmd: string[]): unknown {
    const [name, ...args] = cmd;
    switch (name.toUpperCase()) {
      case "GET":
        return live(args[0])?.value ?? null;
      case "SET": {
        const px = args.indexOf("PX");
        data.set(args[0], { value: args[1], expiresAt: px >= 0 ? clock() + Number(args[px + 1]) : null });
        return "OK";
      }
      case "EVAL": {
        // Only the rate limiters' scripts, run in TypeScript with the same steps.
        if (args[0] === PEEK_SCRIPT) {
          const entry = live(args[2]);
          if (Number(entry?.value ?? 0) < Number(args[3])) return 0;
          if (entry!.expiresAt === null) entry!.expiresAt = clock() + Number(args[4]);
          return entry!.expiresAt - clock();
        }
        if (args[0] !== HIT_SCRIPT) throw new Error("ERR unknown script");
        const key = args[2];
        const ms = Number(args[3]);
        const entry = live(key);
        const count = Number(entry?.value ?? 0) + 1;
        const expiresAt = entry?.expiresAt ?? clock() + ms;
        data.set(key, { value: String(count), expiresAt });
        return [count, expiresAt - clock()];
      }
      default:
        throw new Error(`ERR unknown command '${name}'`);
    }
  }

  const fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    if (mode === "down") throw new TypeError("fetch failed");
    if (mode === "slow") {
      return new Promise((_, reject) => {
        const signal = init?.signal;
        signal?.addEventListener("abort", () => reject(signal.reason));
      });
    }
    if (String(input) !== FAKE_URL) return Response.json({ error: "not found" }, { status: 404 });
    const auth = new Headers(init?.headers).get("authorization");
    // Echoes what it got, like a careless server could: the client must scrub it.
    if (mode === "unauthorized" || auth !== `Bearer ${token}`) {
      return Response.json({ error: `WRONGPASS invalid token ${auth}` }, { status: 401 });
    }
    const cmd = JSON.parse(String(init?.body)) as string[];
    calls.push(cmd);
    if (mode === "error") return Response.json({ error: `ERR something broke near ${token}` }, { status: 400 });
    if (mode === "error-200") return Response.json({ error: "ERR something broke" });
    try {
      return Response.json({ result: run(cmd) });
    } catch (err) {
      return Response.json({ error: (err as Error).message }, { status: 400 });
    }
  };

  return {
    fetch,
    data,
    calls,
    setMode: (next: FakeRedisMode) => {
      mode = next;
    },
  };
}
