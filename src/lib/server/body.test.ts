import { describe, expect, it } from "vitest";
import { readJsonLimited } from "./body";

const post = (body: BodyInit | null, headers: Record<string, string> = {}) =>
  new Request("http://localhost/x", { method: "POST", body, headers });

describe("readJsonLimited", () => {
  it("parses a small JSON body", async () => {
    expect(await readJsonLimited(post(JSON.stringify({ a: 1 })), 100)).toEqual({ ok: true, value: { a: 1 } });
  });

  it("rejects an oversized declared length without reading the body", async () => {
    const req = post("{}", { "content-length": "999999" });
    expect(await readJsonLimited(req, 100)).toEqual({ ok: false, status: 413 });
  });

  it("stops a body that lies about its length", async () => {
    const big = JSON.stringify({ note: "x".repeat(5000) });
    const req = post(big, { "content-length": "10" });
    expect(await readJsonLimited(req, 1000)).toEqual({ ok: false, status: 413 });
  });

  it("answers 400 for invalid JSON, invalid UTF-8 and an empty body", async () => {
    expect(await readJsonLimited(post("{nope"), 100)).toEqual({ ok: false, status: 400 });
    expect(await readJsonLimited(post(new Uint8Array([0x22, 0xff, 0x22])), 100)).toEqual({ ok: false, status: 400 });
    expect(await readJsonLimited(new Request("http://localhost/x", { method: "POST" }), 100)).toEqual({
      ok: false,
      status: 400,
    });
  });
});
