import type { MetadataRoute } from "next";

/** Crawlers get the map; the admin area and the API are not for them. */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: { userAgent: "*", allow: "/", disallow: ["/admin/", "/api/"] },
  };
}
