import type { Metadata } from "next";
import { getDictionary } from "@/content";
import { SITE_URL, localePath, type Locale } from "./site";

type PageKey =
  "home" | "features" | "pricing" | "how" | "contact" | "privacy" | "terms" | "credits";

const PATHS: Record<PageKey, string> = {
  home: "/",
  features: "/features",
  pricing: "/pricing",
  how: "/how-it-works",
  contact: "/contact",
  privacy: "/privacy",
  terms: "/terms",
  credits: "/credits",
};

/** Absolute URL of a page in one language ("https://insyokuten.jp", "https://insyokuten.jp/en/pricing"). */
export function absoluteUrl(locale: Locale, path: string): string {
  const p = localePath(locale, path);
  return `${SITE_URL}${p === "/" ? "" : p}`;
}

export const PAGE_PATHS = PATHS;

/** Pages whose content is not approved yet stay out of search results. */
const NOINDEX: PageKey[] = ["privacy", "terms"];

export function pageMetadata(locale: Locale, key: PageKey): Metadata {
  const t = getDictionary(locale);
  const path = PATHS[key];
  const isHome = key === "home";
  const page = isHome ? null : t.meta[key];
  const title = isHome ? t.meta.defaultTitle : `${page?.title ?? ""} | ${t.meta.siteName}`;
  const description = page?.description ?? t.meta.description;
  const url = absoluteUrl(locale, path);

  return {
    title: { absolute: title },
    description,
    alternates: {
      canonical: url,
      languages: {
        ja: absoluteUrl("ja", path),
        en: absoluteUrl("en", path),
        "x-default": absoluteUrl("ja", path),
      },
    },
    openGraph: {
      type: "website",
      url,
      siteName: t.meta.siteName,
      title,
      description,
      locale: locale === "ja" ? "ja_JP" : "en_US",
      images: [{ url: `${SITE_URL}/og.png`, width: 1200, height: 630, alt: t.meta.defaultTitle }],
    },
    twitter: { card: "summary_large_image", title, description, images: [`${SITE_URL}/og.png`] },
    robots: NOINDEX.includes(key) ? { index: false, follow: true } : { index: true, follow: true },
  };
}

/**
 * Structured data: only facts the site itself states. No ratings, reviews, prices or organisation details
 * (none are approved for publication).
 */
export function jsonLd(locale: Locale): string {
  const t = getDictionary(locale);
  const home = `${SITE_URL}${locale === "ja" ? "/" : "/en"}`;
  const data = [
    {
      "@context": "https://schema.org",
      "@type": "WebSite",
      name: t.meta.siteName,
      url: home,
      inLanguage: locale,
    },
    {
      "@context": "https://schema.org",
      "@type": "SoftwareApplication",
      name: t.meta.siteName,
      applicationCategory: "BusinessApplication",
      applicationSubCategory:
        locale === "ja" ? "飲食店向けPOS・モバイルオーダー" : "Restaurant POS and mobile ordering",
      operatingSystem: "Web browser",
      description: t.meta.description,
      url: home,
      inLanguage: ["ja", "en"],
      featureList: [
        t.features.qr.tag,
        t.features.pos.tag,
        t.features.kitchen.tag,
        t.features.floor.tag,
        t.features.menu.tag,
        t.features.schedule.tag,
        t.features.online.tag,
        t.features.admin.tag,
      ],
    },
  ];
  // Escape "<" so content can never close the script element.
  return JSON.stringify(data).replace(/</g, "\\u003c");
}
