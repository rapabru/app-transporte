import type { NextConfig } from "next";

const isProd = process.env.NODE_ENV === "production";

// Keep in sync with the fallback in src/components/TransitMap.tsx.
const DEFAULT_MAP_STYLE = "https://tiles.openfreemap.org/styles/positron";

/**
 * Origin that serves the basemap (style, tiles, glyphs and sprites). A relative
 * style URL is served by this app, so it needs no extra origin.
 */
function mapOrigin(): string | null {
  try {
    const url = new URL(process.env.NEXT_PUBLIC_MAP_STYLE ?? DEFAULT_MAP_STYLE);
    return url.protocol === "https:" || url.protocol === "http:" ? url.origin : null;
  } catch {
    return null;
  }
}

function contentSecurityPolicy(): string {
  const map = mapOrigin();
  const withMap = (...sources: string[]) => (map ? [...sources, map] : sources).join(" ");
  const directives = [
    "default-src 'self'",
    // Next.js inlines its bootstrap scripts and, without nonces, that needs 'unsafe-inline'.
    // Development also needs eval (React Refresh and source maps).
    `script-src 'self' 'unsafe-inline'${isProd ? "" : " 'unsafe-eval'"}`,
    "style-src 'self' 'unsafe-inline'",
    `img-src ${withMap("'self'", "data:", "blob:")}`,
    `font-src ${withMap("'self'", "data:")}`,
    `connect-src ${withMap("'self'")}`,
    "worker-src 'self' blob:",
    "child-src blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "manifest-src 'self'",
  ];
  if (isProd) directives.push("upgrade-insecure-requests");
  return directives.join("; ");
}

const securityHeaders = [
  { key: "Content-Security-Policy", value: contentSecurityPolicy() },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(self)" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  ...(isProd ? [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" }] : []),
];

const noIndex = [{ key: "X-Robots-Tag", value: "noindex, nofollow" }];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      { source: "/admin/:path*", headers: noIndex },
      { source: "/api/admin/:path*", headers: noIndex },
      {
        // The service worker script must never be served from a stale cache.
        source: "/sw.js",
        headers: [
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
          { key: "Service-Worker-Allowed", value: "/" },
        ],
      },
      {
        source: "/manifest.webmanifest",
        headers: [{ key: "Content-Type", value: "application/manifest+json" }],
      },
    ];
  },
};

export default nextConfig;
