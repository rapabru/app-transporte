import { warnOnce } from "./warn-once";

/** Bucket for requests that carry no usable client address. */
export const UNKNOWN_IP = "unknown";

/** The longest textual IPv6 address is 45 characters; anything past this is garbage. */
const MAX_IP_LENGTH = 64;

/** Trims, lowercases and drops a port ("1.2.3.4:5678", "[::1]:443"), or null when unusable. */
function normalize(raw: string | null | undefined): string | null {
  let v = raw?.trim().toLowerCase();
  if (!v) return null;
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(v);
  if (bracketed) v = bracketed[1];
  // Some proxies append the source port; without this every connection would be its own bucket.
  else if (/^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(v)) v = v.slice(0, v.lastIndexOf(":"));
  return v.length <= MAX_IP_LENGTH ? v : null;
}

/**
 * Address of the client as seen by the proxy in front of this app.
 *
 * Why this order:
 * - `x-real-ip` is one value that the platform or reverse proxy sets itself
 *   (Vercel, nginx with `proxy_set_header X-Real-IP $remote_addr`), so it wins.
 * - `x-forwarded-for` is a list: every proxy appends the address it received
 *   the request from. Whatever the client sent comes FIRST, so the first entry
 *   is attacker-controlled on hosts that append instead of overwrite (and
 *   rotating it would hand out a fresh rate-limit bucket per request). The LAST
 *   entry was appended by the proxy closest to this app, the only hop we trust.
 * - With neither header there is nothing trustworthy to key on. Every such
 *   request falls into one shared "unknown" bucket; callers give it a looser
 *   limit of its own, so it neither locks everybody out at the strict
 *   per-client limit nor goes unbounded, and we warn once so the deployment
 *   gets fixed.
 *
 * Limits: Next itself only fills `x-forwarded-for` from the socket address
 * when the header is absent (`??=`); it never appends to one the client sent.
 * So with no trusted proxy in front, a client-supplied `x-real-ip` or
 * `x-forwarded-for` wins and nothing here can tell; the pending-queue cap and
 * moderation are the backstop. That fill-in is also why "unknown" is rare under
 * Next: it needs a request with no proxy header and no socket address. Behind
 * several proxies the last entry is the previous hop, not the client: have the
 * edge set `x-real-ip`.
 */
export function clientIp(req: Request): string {
  const real = normalize(req.headers.get("x-real-ip"));
  if (real) return real;

  // Only the last non-empty entry counts; never fall back to an earlier one, which the client wrote.
  const raw = (req.headers.get("x-forwarded-for") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const last = normalize(raw[raw.length - 1]);
  if (last) return last;

  warnOnce(
    "client-ip-unknown",
    '[security] Request without x-real-ip or x-forwarded-for: such clients share the "unknown" rate-limit bucket. Check the proxy configuration.',
  );
  return UNKNOWN_IP;
}
