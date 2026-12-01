import type { MetadataRoute } from "next";
import { absoluteUrl } from "@/lib/seo";

/** Indexable pages in both languages, with hreflang alternates. Legal pages are excluded until approved. */
const PATHS = ["/", "/features", "/pricing", "/how-it-works", "/contact", "/credits"] as const;

export default function sitemap(): MetadataRoute.Sitemap {
  return PATHS.flatMap((path) =>
    (["ja", "en"] as const).map((locale) => ({
      url: absoluteUrl(locale, path),
      changeFrequency: "monthly" as const,
      priority: path === "/" ? (locale === "ja" ? 1 : 0.8) : 0.6,
      alternates: { languages: { ja: absoluteUrl("ja", path), en: absoluteUrl("en", path) } },
    })),
  );
}
