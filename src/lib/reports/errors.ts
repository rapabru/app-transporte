// Client-safe: no server imports. Turns failed API answers into messages for
// people. The UI only ever shows text it chose itself, or the API's own
// validation text for a 400 / 503; never an exception message, a status line
// or a body it does not recognize, so nothing internal reaches the screen.

export interface ApiFailure {
  status: number;
  /** The API's own message (Spanish, written for people), when the body carried one. */
  message?: string;
  /** Seconds to wait, from the body or the Retry-After header. */
  retryAfterSec?: number;
}

/** Shown when the request never got an answer. */
export const OFFLINE_MESSAGE = "No hay conexión. Revisá tu internet y probá de nuevo.";
const UNAVAILABLE_MESSAGE = "El servicio no está disponible por el momento. Probá de nuevo más tarde.";
const MAX_MESSAGE_LENGTH = 200;

const positive = (n: unknown): number | undefined =>
  typeof n === "number" && Number.isFinite(n) && n > 0 ? Math.ceil(n) : undefined;

/** Reads what a failed response says, tolerating bodies that are not ours (a proxy's error page, say). */
export async function readApiFailure(res: Response): Promise<ApiFailure> {
  let message: string | undefined;
  let retryAfterSec: number | undefined;
  try {
    const body = (await res.json()) as { error?: unknown; retryAfterSec?: unknown } | null;
    if (typeof body?.error === "string" && body.error.length > 0 && body.error.length <= MAX_MESSAGE_LENGTH) {
      message = body.error;
    }
    retryAfterSec = positive(body?.retryAfterSec);
  } catch {
    // Not JSON: the status alone decides what to say.
  }
  retryAfterSec ??= positive(Number(res.headers.get("retry-after")));
  return { status: res.status, message, retryAfterSec };
}

/** "menos de un minuto", "12 minutos", "2 horas": a wait, rounded up. */
export function formatWait(seconds: number): string {
  if (seconds < 60) return "menos de un minuto";
  const minutes = Math.ceil(seconds / 60);
  if (minutes === 1) return "1 minuto";
  if (minutes < 60) return `${minutes} minutos`;
  const hours = Math.ceil(minutes / 60);
  return hours === 1 ? "1 hora" : `${hours} horas`;
}

export interface FailureTexts {
  /** Anything unexpected: no details, only what to do next. */
  fallback: string;
  /** What a 429 is about; the wait is appended. */
  limited: string;
  /** What a 401 means, where it can happen. */
  unauthorized?: string;
}

export function describeFailure(failure: ApiFailure, texts: FailureTexts): string {
  switch (failure.status) {
    case 400:
      // Validation messages are written for the person who typed the data.
      return failure.message ?? texts.fallback;
    case 401:
      return texts.unauthorized ?? texts.fallback;
    case 429:
      return `${texts.limited}. ${failure.retryAfterSec ? `Probá de nuevo en ${formatWait(failure.retryAfterSec)}` : "Probá de nuevo más tarde"}.`;
    case 503:
      // "Reports are off", "too many pending": the API words these for people.
      return failure.message ?? UNAVAILABLE_MESSAGE;
    default:
      return texts.fallback;
  }
}
