import { describe, expect, it } from "vitest";
import { describeFailure, formatWait, readApiFailure, type FailureTexts } from "./errors";

const texts: FailureTexts = {
  fallback: "No se pudo enviar el reporte. Probá de nuevo más tarde.",
  limited: "Llegaste al límite de reportes por hora",
  unauthorized: "Token incorrecto",
};

const json = (body: unknown, status: number, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers });

describe("formatWait", () => {
  it("rounds a wait up to minutes or hours", () => {
    expect(formatWait(1)).toBe("menos de un minuto");
    expect(formatWait(59)).toBe("menos de un minuto");
    expect(formatWait(60)).toBe("1 minuto");
    expect(formatWait(61)).toBe("2 minutos");
    expect(formatWait(900)).toBe("15 minutos");
    expect(formatWait(3000)).toBe("50 minutos");
    expect(formatWait(3599)).toBe("1 hora");
    expect(formatWait(3600)).toBe("1 hora");
    expect(formatWait(3601)).toBe("2 horas");
  });
});

describe("readApiFailure", () => {
  it("reads the message and the wait from the body", async () => {
    const f = await readApiFailure(json({ error: "Parada inexistente", retryAfterSec: 90.2 }, 400));
    expect(f).toEqual({ status: 400, message: "Parada inexistente", retryAfterSec: 91 });
  });

  it("falls back to the Retry-After header", async () => {
    const f = await readApiFailure(json({ error: "x" }, 429, { "Retry-After": "120" }));
    expect(f.retryAfterSec).toBe(120);
  });

  it("copes with bodies that are not ours", async () => {
    expect(await readApiFailure(new Response("<html>Bad gateway</html>", { status: 502 }))).toEqual({
      status: 502,
      message: undefined,
      retryAfterSec: undefined,
    });
    expect((await readApiFailure(json({ error: { code: 1 } }, 500))).message).toBeUndefined();
    expect((await readApiFailure(json({ error: "x".repeat(500) }, 400))).message).toBeUndefined();
    expect((await readApiFailure(json({ error: "" }, 400))).message).toBeUndefined();
    expect((await readApiFailure(json(null, 400))).message).toBeUndefined();
  });

  it("ignores a Retry-After that is not a number of seconds", async () => {
    const f = await readApiFailure(json({}, 429, { "Retry-After": "Wed, 21 Oct 2026 07:28:00 GMT" }));
    expect(f.retryAfterSec).toBeUndefined();
  });
});

describe("describeFailure", () => {
  it("shows the API's validation message for a 400", () => {
    expect(describeFailure({ status: 400, message: "Parada inexistente" }, texts)).toBe("Parada inexistente");
    expect(describeFailure({ status: 400 }, texts)).toBe(texts.fallback);
  });

  it("explains a 429 with the wait", () => {
    expect(describeFailure({ status: 429, retryAfterSec: 1800 }, texts)).toBe(
      "Llegaste al límite de reportes por hora. Probá de nuevo en 30 minutos.",
    );
    expect(describeFailure({ status: 429, retryAfterSec: 3600 }, texts)).toContain("en 1 hora");
    expect(describeFailure({ status: 429 }, texts)).toBe("Llegaste al límite de reportes por hora. Probá de nuevo más tarde.");
  });

  it("does not echo the server's own words for a 429", () => {
    expect(describeFailure({ status: 429, message: "Too Many Requests", retryAfterSec: 60 }, texts)).not.toContain("Too Many");
  });

  it("shows the API's message for a 503, or a generic one", () => {
    const full = "Hay demasiados reportes pendientes de revisión; probá de nuevo más tarde";
    expect(describeFailure({ status: 503, message: full }, texts)).toBe(full);
    expect(describeFailure({ status: 503 }, texts)).toBe("El servicio no está disponible por el momento. Probá de nuevo más tarde.");
  });

  it("says who is unauthorized only where that applies", () => {
    expect(describeFailure({ status: 401 }, texts)).toBe("Token incorrecto");
    expect(describeFailure({ status: 401 }, { ...texts, unauthorized: undefined })).toBe(texts.fallback);
  });

  it("keeps internal details off the screen for anything else", () => {
    for (const status of [404, 500, 502, 504]) {
      const text = describeFailure({ status, message: "supabase 500 internal-detail" }, texts);
      expect(text).toBe(texts.fallback);
      expect(text).not.toContain("supabase");
    }
  });
});
