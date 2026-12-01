import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/site";

// Read SITE_ENV at request time, not build time: one image serves staging and production.
export const dynamic = "force-dynamic";

/**
 * Production allows crawling; any other deployment (staging, previews) blocks it so drafts are never indexed.
 * Set SITE_ENV=production only on the live insyokuten.jp deployment.
 */
export default function robots(): MetadataRoute.Robots {
  if (process.env["SITE_ENV"] !== "production") {
    return { rules: [{ userAgent: "*", disallow: "/" }] };
  }
  return {
    rules: [{ userAgent: "*", allow: "/", disallow: ["/api/"] }],
    sitemap: `${SITE_URL}/sitemap.xml`,
    host: SITE_URL,
  };
}
