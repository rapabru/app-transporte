export async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  return res.json() as Promise<T>;
}

/** Supabase Storage answers 400 for a missing object, and says 404 only in the body. */
async function isMissing(res: Response): Promise<boolean> {
  if (res.status === 404) return true;
  if (res.status !== 400) return false;
  const body = (await res.json().catch(() => null)) as { statusCode?: unknown } | null;
  return String(body?.statusCode) === "404";
}

/** Null when there is no such file, which is not a failure: nothing departs from the last stop of a line. */
export async function getJsonIfAny<T>(url: string): Promise<T | null> {
  const res = await fetch(url);
  if (res.ok) return res.json() as Promise<T>;
  if (await isMissing(res)) return null;
  throw new Error(`${url}: ${res.status}`);
}

/** The same file from the first of `urls` that answers: the others are there for when it is down or over its quota. */
export async function getJsonFromAny<T>(urls: string[]): Promise<T | null> {
  let failure: unknown;
  for (const url of urls) {
    try {
      const file = await getJsonIfAny<T>(url);
      // Only the first one is known to have every file: that another lacks it does not mean that there is none.
      if (file !== null || failure === undefined) return file;
    } catch (error) {
      failure ??= error;
    }
  }
  throw failure;
}
