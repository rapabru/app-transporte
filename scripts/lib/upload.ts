// What the upload scripts share: retries and a bounded number of requests at a time.

const ATTEMPTS = 4;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** fetch with retries on network errors, 429 and 5xx. `init` is called once per try, so each can be signed anew. */
export async function fetchWithRetries(url: string, init: () => RequestInit): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, init());
      if ((res.status !== 429 && res.status < 500) || attempt >= ATTEMPTS) return res;
      await res.body?.cancel();
    } catch (error) {
      if (attempt >= ATTEMPTS) throw error;
    }
    await sleep(500 * 2 ** attempt);
  }
}

export async function failure(res: Response, what: string): Promise<Error> {
  return new Error(`${what}: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`);
}

/** Runs `work` over `items` with at most `limit` at a time, reporting progress. */
export async function pool<T>(items: T[], limit: number, label: string, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  let done = 0;
  let lastReport = 0;
  const worker = async () => {
    while (next < items.length) {
      const item = items[next++];
      await work(item);
      done++;
      if (Date.now() - lastReport > 5000) {
        lastReport = Date.now();
        console.log(`  ${label}: ${done.toLocaleString("es-AR")} de ${items.length.toLocaleString("es-AR")}`);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}
