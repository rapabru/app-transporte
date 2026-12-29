import { afterEach, describe, expect, it, vi } from "vitest";
import { getJsonFromAny, PATIENCE_MS } from "./json";

const [FIRST, SECOND] = ["https://bucket.test/x.json", "https://files.test/x.json"];

/** Answers each URL with its response; an Error is a connection that fails. Returns the URLs asked for. */
function serve(answers: Record<string, Response | Error>): string[] {
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    asked.push(url);
    const answer = answers[url];
    if (answer instanceof Error) throw answer;
    return answer;
  });
  return asked;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("getJsonFromAny", () => {
  it("does not ask the second when the first answers", async () => {
    const asked = serve({ [FIRST]: Response.json(["a"]), [SECOND]: Response.json(["b"]) });
    expect(await getJsonFromAny([FIRST, SECOND])).toEqual(["a"]);
    expect(asked).toEqual([FIRST]);
  });

  it.each([
    ["there is no connection to it", new TypeError("Failed to fetch")],
    ["it is over its quota", new Response("", { status: 429 })],
    ["it is broken", new Response("", { status: 503 })],
    ["its answer is cut short", new Response('["a"')],
  ])("asks the second when %s", async (_, failure) => {
    serve({ [FIRST]: failure, [SECOND]: Response.json(["b"]) });
    expect(await getJsonFromAny([FIRST, SECOND])).toEqual(["b"]);
  });

  it.each([
    ["a 404", () => new Response("", { status: 404 })],
    ["a 400 that says 404, as Supabase does", () => Response.json({ statusCode: "404" }, { status: 400 })],
  ])("takes %s from the first as a file that does not exist", async (_, missing) => {
    const asked = serve({ [FIRST]: missing(), [SECOND]: Response.json(["b"]) });
    expect(await getJsonFromAny([FIRST, SECOND])).toBeNull();
    expect(asked).toEqual([FIRST]);
  });

  it("fails with the first failure when the second fails too, or does not have the file", async () => {
    serve({ [FIRST]: new Response("", { status: 429 }), [SECOND]: new Response("", { status: 503 }) });
    await expect(getJsonFromAny([FIRST, SECOND])).rejects.toThrow(`${FIRST}: 429`);
    serve({ [FIRST]: new Response("", { status: 429 }), [SECOND]: new Response("", { status: 404 }) });
    await expect(getJsonFromAny([FIRST, SECOND])).rejects.toThrow(`${FIRST}: 429`);
  });

  it("gives up on one that never answers, but not on the last one", async () => {
    const patience: number[] = [];
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      patience.push(ms);
      return AbortSignal.abort(new DOMException("", "TimeoutError"));
    });
    vi.stubGlobal("fetch", async (url: string, { signal }: RequestInit) => {
      signal?.throwIfAborted();
      return Response.json([url]);
    });
    expect(await getJsonFromAny([FIRST, SECOND])).toEqual([SECOND]);
    expect(patience).toEqual([PATIENCE_MS]);
    expect(await getJsonFromAny([FIRST])).toEqual([FIRST]);
    expect(patience).toHaveLength(1);
  });

  it("with only one, fails when it fails", async () => {
    const asked = serve({ [FIRST]: new Response("", { status: 429 }) });
    await expect(getJsonFromAny([FIRST])).rejects.toThrow("429");
    expect(asked).toEqual([FIRST]);
  });
});
